import { amount, instruction, send, terra } from './transactions.mjs';
import { LUNC, mapper, treasury } from './native-lunc.mjs';
import { tokens, cl8yPath, cl8yPools, terraportRouter, nativeTaxBps, srtPair } from './mainnet-routes.mjs';

const pairs = {
  SRT: srtPair,
  SpaceUSD: 'terra1ts0r4whpr48cwsnd7elgpuqqaqu5phy0ywx5x09f5zrnj9wda54sreeumg',
};
export const assets = { LUNC, ...tokens };
export const supported = config => config.chainId === 'columbus-5' && Object.entries(tokens).every(([symbol, address]) =>
  config.tokens.some(t => t.symbol === symbol && t.address === address && t.decimals === 6));
const asset = key => key === 'LUNC' ? { native_token: { denom: LUNC } } : { token: { contract_addr: tokens[key] } };
const coin = value => ({ denom: LUNC, amount: amount(value) });
const deduct = (value, bps) => value - value * BigInt(bps) / 10000n;
const operation = (src, dst) => ({ terra_port: { offer_asset_info: asset(src), ask_asset_info: asset(dst) } });
const routes = [...cl8yPools.map((pool, i) => [cl8yPath[i], cl8yPath[i + 1], 'CL8Y', pool]),
  ...Object.entries(pairs).map(([key, pool]) => ['LUNC', key, 'Terraport', pool]), ['LUNC', 'cLUNC', 'USTR']];

// Only simple paths through verified pairs. Never accept contracts or operations from a quote provider.
export function paths(from, to, seen = []) {
  if (seen.includes(from)) return [];
  if (from === to) return seen.length ? [[]] : [];
  const result = [];
  for (const [a, b, venue, pool] of routes) {
    if (a !== from && b !== from) continue;
    const next = a === from ? b : a;
    for (const rest of paths(next, to, [...seen, from])) result.push([{ from, to: next, venue, pool }, ...rest]);
  }
  return result;
}

async function wrap(query, from, input) {
  const [settings, mapping, config, wrappers] = await Promise.all([
    query(mapper, { config: {} }), query(mapper, { denom_mapping: { denom: LUNC } }),
    query(treasury, { config: {} }), query(treasury, { denom_wrappers: {} }),
  ]);
  if (settings.paused !== false || settings.treasury !== treasury || mapping.cw20_addr !== tokens.cLUNC || mapping.denom !== LUNC ||
    !wrappers.wrappers.some(w => w.denom === LUNC && w.wrapper === mapper) ||
    (from === 'LUNC' ? config.wrapping_paused : config.cw20_instant_withdraw_paused) !== false) throw new Error('Wrapper unavailable');
  const fee = from === 'LUNC' ? settings.fee_wrap_bps : settings.fee_unwrap_bps;
  if (!Number.isInteger(fee) || fee < 0 || fee >= 10000) throw new Error('Invalid wrap fee');
  const net = deduct(input, fee);
  return from === 'LUNC' ? net : deduct(net, nativeTaxBps);
}

async function pricePath(query, wallet, path, input, deadline, target) {
  const steps = [];
  let retained = 1000000n;
  for (const [i, edge] of path.entries()) {
    const { from, to, venue, pool } = edge;
    const retainedBefore = retained;
    const offer_asset = { info: asset(from), amount: amount(input) };
    let output, spread = 0n;
    if (venue === 'USTR') output = await wrap(query, from, input);
    else {
      const quote = await query(pool, venue === 'CL8Y' ? { hybrid_simulation: { offer_asset,
        hybrid: { pool_input: amount(input), book_input: '0', max_maker_fills: 1 }, ...(wallet && { trader: wallet, sender: wallet }) } }
        : { simulation: { offer_asset } });
      output = BigInt(amount(quote.return_amount));
      spread = BigInt(quote.spread_amount);
      if (spread < 0n) throw new Error('Invalid pool spread');
      if (venue === 'CL8Y' && spread * 100n > 2n * (output + spread)) throw new Error('CL8Y spread exceeds 2%');
      retained = retained * output / (output + spread);
      if (to === 'LUNC') output = deduct(output, nativeTaxBps);
    }
    // Forward only guaranteed output. Unspent intermediate tokens stay in the user's wallet.
    const floor = target ?? (venue === 'USTR' ? output : output * (i === path.length - 1 ? 9900n : 9975n) / 10000n);
    if (floor <= 0n || floor > output) throw new Error('Insufficient output for this amount');
    const minimum_receive = amount(floor);
    let tx;
    if (venue === 'Terraport') {
      const hook = { execute_swap_operations: { operations: [operation(from, to)], max_spread: '0.02', minimum_receive, to: wallet, deadline } };
      tx = from === 'LUNC' ? { ...instruction(terraportRouter, hook), funds: [coin(input)] } : send(tokens[from], terraportRouter, input, hook);
    } else if (venue === 'CL8Y') {
      tx = send(tokens[from], pool, input, { swap: { max_spread: '0.02', min_return: minimum_receive, deadline } });
    } else if (from === 'LUNC') {
      tx = { ...instruction(treasury, { wrap_deposit_with_minimum: { minimum_receive } }), funds: [coin(input)] };
    } else tx = send(tokens.cLUNC, mapper, input, { unwrap_with_minimum: { recipient: wallet, minimum_receive } });
    steps.push({ ...edge, input, output, floor, tx, retainedBefore });
    input = floor;
  }
  return { steps, impact: Number(1000000n - retained) / 10000, minimum: input, output: steps.at(-1).output };
}

// Replace only the final LUNC → SRT leg, retaining the protected intermediate
// outputs. A failed or less favourable engine quote leaves the DEX route intact.
async function withMatch(route, query, engine, target, deadline) {
  const leg = route.steps.at(-1);
  if (!engine || leg.from !== 'LUNC' || leg.to !== 'SRT') return route;
  try {
    const q = await query(engine, target ? { quote: { amount: amount(target) } } : { budget: { lunc: amount(leg.input) } });
    const input = BigInt(amount(q.total)), output = BigInt(amount(q.amount));
    const matched = BigInt(amount(q.matched)), market = BigInt(amount(q.market)), recovery = BigInt(q.recovery);
    if (input > leg.input || matched + market !== output || recovery < 0n || recovery >= market ||
        !Number.isInteger(q.impact_bps) || q.impact_bps < 0 || q.impact_bps > 10000 ||
        (target ? output !== target || input >= leg.input : output <= leg.output)) return route;
    const tx = { ...instruction(engine, { buy: { amount: amount(output), deadline } }), funds: [coin(input)] };
    const steps = [...route.steps.slice(0, -1), { ...leg, input, output, floor: output, tx, venue: 'Terraport + SRT reserve' }];
    const retained = leg.retainedBefore * BigInt(10000 - q.impact_bps) / 10000n;
    return { steps, minimum: output, output, impact: Number(1000000n - retained) / 10000, matched, recovery, ordinary: route };
  } catch { return route; }
}

export async function quoteSwap({ config, query, wallet, from, to, gross, refill, time, height }) {
  if (!supported(config) || !Object.hasOwn(assets, from) || !Object.hasOwn(assets, to) || from === to) throw new Error('Select two supported assets');
  if (wallet) terra(wallet);
  const deadline = Math.floor(Date.parse(time) / 1000) + 120;
  if (!Number.isSafeInteger(deadline) || !Number.isSafeInteger(height)) throw new Error('No current block');
  let target;
  if (refill !== undefined) {
    if (from !== 'LUNC' || to !== 'SRT' || ![10, 100, 1000].includes(refill)) throw new Error('Invalid refill');
    target = BigInt(refill) * 1000000n;
    const reverse = await query(terraportRouter, { reverse_simulate_swap_operations: { operations: [operation(from, to)], ask_amount: amount(target) } });
    // Allow one micro-LUNC for reverse-quote rounding. Require the entire preset on chain.
    gross = BigInt(amount(reverse.amount)) + 1n;
  }
  gross = BigInt(amount(gross));
  const candidates = paths(from, to).filter(path => !target || path.length === 1);
  const results = await Promise.allSettled(candidates.map(path => pricePath(query, wallet, path, gross, deadline, target)));
  const options = results.filter(r => r.status === 'fulfilled').map(r => r.value);
  if (!options.length) throw new Error('No route could quote this amount. Try a smaller amount or refresh the quote.');
  const routes = await Promise.all(options.map(route => withMatch(route, query, config.contracts?.liquidityEngine, target, deadline)));
  const best = routes.reduce((a, b) => a.minimum >= b.minimum ? a : b);
  const metadata = { wallet, from, to, deadline, height, refill };
  const ordinary = best.ordinary && { ...best.ordinary, ...metadata, gross: best.ordinary.steps[0].input };
  return { ...best, ...metadata, gross: best.steps[0].input, ordinary };
}

export function swapMessages(quote) {
  const { wallet, steps } = quote;
  terra(wallet);
  const execute = ({ contractAddress, msg, funds }) => ({ typeUrl: '/cosmwasm.wasm.v1.MsgExecuteContract', value: {
    sender: wallet, contract: contractAddress, msg: new TextEncoder().encode(JSON.stringify(msg)), funds } });
  return steps.map(step => execute(step.tx));
}

// Ship checkout uses the existing gateway and pays no game swap fee. Its SRT
// route goes through native LUNC; the router floor alone doesn't limit impact.
export async function shipSrtImpact(query, input) {
  let retained = 1000000n;
  for (const [pool, from] of [[pairs.SRT, 'SRT'], [pairs.SpaceUSD, 'LUNC']]) {
    const result = await query(pool, { simulation: { offer_asset: { info: asset(from), amount: amount(input) } } });
    const output = BigInt(amount(result.return_amount));
    retained = retained * output / (output + BigInt(result.spread_amount));
    input = deduct(output, nativeTaxBps);
  }
  return Number(1000000n - retained) / 10000;
}
