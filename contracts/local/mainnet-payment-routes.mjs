// Read-only preflight and SetRouteVenue message source for columbus-5.
import { pathToFileURL } from 'node:url';
import { CosmWasmClient } from '@cosmjs/cosmwasm-stargate';

import { tokens, cl8yRouter, nativeTaxBps, routeMessages } from '../../front/onchain/mainnet-routes.mjs';
export { tokens, cl8yRouter, routeMessages };
const token = contract_addr => ({ token: { contract_addr } });

async function preflight(rpc, lcd, target) {
  if (!/^[1-9][0-9]{0,38}$/.test(target) || BigInt(target) >= 1n << 128n) throw new Error('Invalid SpaceUSD target in smallest units');
  const client = await CosmWasmClient.connect(rpc);
  try {
    if (await client.getChainId() !== 'columbus-5') throw new Error('Expected Terra Classic mainnet');
    await Promise.all(Object.entries(tokens).map(async ([name, address]) => {
      const info = await client.queryContractSmart(address, { token_info: {} });
      if (info.decimals !== 6 || info.symbol !== name) throw new Error(`Unexpected CW20 identity: ${name}`);
    }));
    const taxResponse = await fetch(`${lcd}/terra/tax/v1beta1/burn_tax_rate`, { signal: AbortSignal.timeout(8000) });
    const { tax_rate: taxRate } = await taxResponse.json();
    if (!taxResponse.ok || !/^0\.\d{18}$/.test(taxRate) || BigInt(taxRate.slice(2)) !== BigInt(nativeTaxBps) * 10n ** 14n) {
      throw new Error('Configured Terraport native transfer tax differs from the chain');
    }
    const offers = { SpaceUSD: target };
    for (const [symbol, message] of Object.entries(routeMessages)) {
      const { path, venue } = message.set_route_venue;
      if (venue.cl8y_pairs) {
        let amount = target;
        for (const [index, pair] of [...venue.cl8y_pairs.pairs.entries()].reverse()) {
          const info = await client.queryContractSmart(pair, { pair: {} });
          const assets = info.asset_infos.map(asset => asset.token?.contract_addr);
          if (!path.slice(index, index + 2).every(asset => assets.includes(asset))) throw new Error(`Unexpected pool assets: ${pair}`);
          const state = await client.queryContractSmart(pair, { is_paused: {} });
          if (state.paused) throw new Error(`Pool is paused: ${pair}`);
          const quote = await client.queryContractSmart(pair, { hybrid_reverse_simulation: {
            ask_asset: { info: token(path[index + 1]), amount },
            hybrid: { pool_input: '1', book_input: '0', max_maker_fills: 1 },
          } });
          amount = quote.offer_amount;
        }
        offers[symbol] = amount;
      } else {
        const lunc = { native_token: { denom: 'uluna' } };
        const swap = (offer_asset_info, ask_asset_info) => ({ terra_port: { offer_asset_info, ask_asset_info } });
        const reverse = (ask_amount, operation) => client.queryContractSmart(venue.terraport_via_lunc.router, {
          reverse_simulate_swap_operations: { ask_amount, operations: [operation] },
        });
        const native = await reverse(target, swap(lunc, token(path[1])));
        const retained = BigInt(10000 - nativeTaxBps);
        const gross = (BigInt(native.amount) * 10000n + retained - 1n) / retained;
        offers[symbol] = (await reverse(gross.toString(), swap(token(path[0]), lunc))).amount;
      }
      if (!/^[1-9][0-9]*$/.test(offers[symbol])) throw new Error(`No positive offer for ${symbol}`);
    }
    return { chainId: 'columbus-5', height: await client.getHeight(), target, offers, tokens, cl8yRouter, routeMessages };
  } finally { client.disconnect(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(JSON.stringify(await preflight(process.env.RACER_RPC ?? 'https://rpc.terra-classic.hexxagon.io',
    process.env.RACER_LCD ?? 'https://lcd.terra-classic.hexxagon.io', process.argv[2] ?? '500000'), null, 2));
}
