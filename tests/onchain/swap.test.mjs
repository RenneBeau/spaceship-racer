import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tokens, terraportRouter, cl8yPools } from '../../front/onchain/mainnet-routes.mjs';
import { quoteSwap, swapMessages, assets, paths } from '../../front/onchain/swaps.mjs';
import { smallerTarget } from '../../front/onchain/checkout-check.mjs';
import { Wallet } from '../../front/onchain/wallet.mjs';

const config = { chainId: 'columbus-5', tokens: Object.entries(tokens).map(([symbol, address]) => ({ symbol, address, decimals: 6 })), contracts: { pause: 'pause' } };
const wallet = 'terra1hcm3sjdzelk35z322thy2qvr429v80v0ktunk7';
const base = { config, wallet, time: '2026-12-30T00:00:00Z', height: 12345 };
const decode = message => JSON.parse(new TextDecoder().decode(message.value.msg));
const hook = message => JSON.parse(Buffer.from(decode(message).send.msg, 'base64'));

test('all supported token pairs have non-cyclic paths and never use a user-provided address', () => {
  for (const from of Object.keys(assets)) for (const to of Object.keys(assets)) {
    const routes = paths(from, to);
    assert.equal(routes.length > 0, from !== to);
    for (const route of routes) {
      assert.equal(route.at(-1).to, to);
      assert.equal(new Set([from, ...route.map(e => e.to)]).size, route.length + 1);
    }
  }
  assert.deepEqual(paths('unknown', 'LUNC'), []);
});

test('refills send the entire input to the router, protect the requested amount and deliver only to the connected player', async () => {
  for (const [refill, input] of [[10, '1734457147'], [100, '17938164132'], [1000, '272714044716']]) {
    const expected = String(refill * 1000000);
    const query = async (target, msg) => {
      if (target === terraportRouter) {
        assert.equal(msg.reverse_simulate_swap_operations.ask_amount, expected);
        return { amount: input };
      }
      assert.equal(msg.simulation.offer_asset.amount, String(BigInt(input) + 1n));
      return { return_amount: expected, spread_amount: '36767' };
    };
    const quote = await quoteSwap({ ...base, from: 'LUNC', to: 'SRT', refill, query });
    const messages = swapMessages(quote);
    assert.equal(messages.length, 1);
    const [trade] = messages;
    assert.deepEqual(trade.value.funds, [{ denom: 'uluna', amount: String(BigInt(input) + 1n) }]);
    assert.equal(BigInt(trade.value.funds[0].amount), quote.gross);
    assert.equal(trade.value.contract, terraportRouter);
    const swap = decode(trade).execute_swap_operations;
    assert.equal(swap.minimum_receive, expected);
    assert.equal(swap.to, wallet);
    assert.equal(swap.deadline, Date.parse(base.time) / 1000 + 120);
  }
  await assert.rejects(quoteSwap({ ...base, from: 'LUNC', to: 'SRT', refill: 1 }), /Invalid refill/);
});

test('multi-hop CW20 quote deducts native tax, caps next spend at guaranteed output without a game fee', async () => {
  const query = async (_, msg) => {
    if (!msg.simulation) throw new Error('other route unavailable');
    return { return_amount: '1000000', spread_amount: '1000' };
  };
  const quote = await quoteSwap({ ...base, from: 'SRT', to: 'SpaceUSD', gross: '10000000', query });
  const messages = swapMessages(quote);
  assert.equal(messages.length, 2);
  const [first, last] = messages;
  assert.equal(decode(first).send.amount, '10000000');
  const floor = hook(first).execute_swap_operations.minimum_receive;
  assert.equal(floor, '982537');
  assert.equal(last.value.funds[0].amount, floor);
  assert.equal(decode(last).execute_swap_operations.minimum_receive, '990000');
});

test('direct CL8Y swap protects output and rejects unusable routes and changed assets', async () => {
  const request = { ...base, from: 'UST1', to: 'SpaceUSD', gross: '1000000', query: async pool => {
    if (pool !== cl8yPools[2]) throw new Error('pool unavailable');
    return { return_amount: '700000', spread_amount: '1000' };
  } };
  const [trade] = swapMessages(await quoteSwap(request));
  assert.equal(decode(trade).send.amount, request.gross);
  assert.equal(decode(trade).send.contract, cl8yPools[2]);
  assert.equal(hook(trade).swap.min_return, '693000');
  await assert.rejects(quoteSwap({ ...request, config: { ...config, tokens: [] } }), /supported/);
  await assert.rejects(quoteSwap({ ...request, query: async () => ({ return_amount: '0' }) }), /No route/);
  await assert.rejects(quoteSwap({ ...request, gross: '0' }), /range/);
});

test('expired swaps and changed accounts never reach signing', async () => {
  const w = new Wallet(config); w.address = wallet;
  w.signer = { getAccounts: async () => [{ address: wallet }] };
  w.signing = { signAndBroadcast: () => assert.fail('Unexpected signing') };
  w.reader = async () => ({ getBlock: async () => ({ header: { time: base.time, height: base.height + 20 } }) });
  w.query = async () => ({ paused: false });
  const quote = { wallet, height: base.height, deadline: Date.parse(base.time) / 1000 + 120 };
  await assert.rejects(w.confirmSwap({ quote }), /expired/);
  w.address = tokens.SRT;
  await assert.rejects(w.confirmSwap({ quote }), /Wallet changed/);
});

test('checkout suggests a tested level and aborts on unrelated RPC failures', async () => {
  const tested = [];
  assert.equal(await smallerTarget(11, 50, async n => {
    if (n > 29) throw new Error('Max spread assertion');
    tested.push(n);
  }), 29);
  assert.ok(tested.includes(29));
  await assert.rejects(smallerTarget(11, 50, async () => { throw new Error('Offline'); }), /Offline/);
  assert.equal(await smallerTarget(11, 12, () => assert.fail()), null);
});

test('optional reserve matching improves exact output and never changes the signed recipient or cost on fallback', async () => {
  const engine = tokens.UST1;
  const request = { ...base, config: { ...config, contracts: { liquidityEngine: engine } }, from: 'LUNC', to: 'SRT', refill: 10 };
  const dex = async (target, msg) => {
    if (target === engine) throw new Error('market recovery only');
    if (msg.reverse_simulate_swap_operations) return { amount: '1734457147' };
    return { return_amount: '10000000', spread_amount: '36767' };
  };
  const direct = await quoteSwap({ ...request, query: dex });
  assert.equal(swapMessages(direct)[0].value.contract, terraportRouter);
  const query = async (target, msg) => {
    if (target !== engine) return dex(target, msg);
    assert.deepEqual(msg, { quote: { amount: '10000000' } });
    return { total: '1730956756', market: '4500000', matched: '5500000', amount: '10000000', recovery: '0', impact_bps: 16 };
  };
  const q = await quoteSwap({ ...request, query });
  assert.ok(q.gross < direct.gross);
  const [msg] = swapMessages(q);
  assert.equal(msg.value.contract, engine);
  assert.deepEqual(msg.value.funds, [{ denom: 'uluna', amount: '1730956756' }]);
  assert.deepEqual(decode(msg), { buy: { amount: '10000000', deadline: q.deadline } });
  assert.equal(msg.value.sender, wallet);
});

test('fixed-input reserve matching spends only the protected LUNC intermediate, never matches sales', async () => {
  const engine = tokens.UST1;
  const request = { ...base, config: { ...config, contracts: { liquidityEngine: engine } }, gross: '1000000' };
  let calls = 0;
  const query = async (target, msg) => {
    if (target === engine) {
      calls++; assert.equal(msg.budget.lunc, '982537');
      return { total: '982500', amount: '1050000', market: '500000', matched: '550000', recovery: '50000', impact_bps: 50 };
    }
    if (!msg.simulation) throw new Error('No CL8Y quote');
    return { return_amount: '1000000', spread_amount: '500' };
  };
  const q = await quoteSwap({ ...request, from: 'SpaceUSD', to: 'SRT', query });
  assert.equal(q.gross, 1000000n);
  assert.equal(q.minimum, 1050000n);
  assert.equal(swapMessages(q)[1].value.funds[0].amount, '982500');
  const sale = await quoteSwap({ ...request, from: 'SRT', to: 'LUNC', query });
  assert.equal(calls, 1); assert.equal(sale.matched, undefined);
});

test('refill routing compares gas with savings and retains the actual selected wallet request', async () => {
  const w = new Wallet(config);
  const engine = tokens.UST1;
  const request = { ...base, config: { ...config, contracts: { liquidityEngine: engine } }, from: 'LUNC', to: 'SRT', refill: 10 };
  const query = async (target, msg) => {
    if (target === engine) return { total: '1730956756', market: '4500000', matched: '5500000', amount: '10000000', recovery: '0', impact_bps: 16 };
    if (msg.reverse_simulate_swap_operations) return { amount: '1734457147' };
    return { return_amount: '10000000', spread_amount: '36767' };
  };
  const quote = await quoteSwap({ ...request, query });
  let engineGas = '70525313';
  w.estimate = async (_, messages) => ({ amount: [{ denom: 'uluna', amount: messages[0].value.contract === engine ? engineGas : '34478493' }] });
  const direct = await w.prepareSwap(quote);
  assert.equal(direct.messages[0].value.contract, terraportRouter);
  assert.equal(direct.quote.gross, 1734457148n);
  engineGas = '35000000';
  assert.equal((await w.prepareSwap(quote)).messages[0].value.contract, engine);
});
