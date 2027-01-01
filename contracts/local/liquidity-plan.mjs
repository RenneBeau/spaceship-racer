import { tokens, srtPair, srtLp, terraportRouter } from '../../front/onchain/mainnet-routes.mjs';

// A read failure must never be treated as an unchanged block. Keep a cursor in
// memory only; a restart replays from the contract's last accepted checkpoint.
const same = (a, b) => a.srt === b.srt && a.lunc === b.lunc && a.shares === b.shares;
// Reconstruct intermediate highs from successful, ordered bank/CW20 transfers.
// A buy followed by a sale can vanish from closing prices. Include the peak
// immediately after payout (conservative: commission may leave the pair later).
export function intrablockPeak(before, after, results, height) {
  if (Number(results?.height) !== height || !Array.isArray(results.txs_results)) throw new Error('Missing pool events');
  let x = BigInt(before.lunc), y = BigInt(before.srt), high = 0n;
  for (const tx of results.txs_results) {
    if (Number(tx.code) !== 0) continue;
    for (const event of tx.events) {
      if (!['transfer', 'wasm'].includes(event.type)) continue;
      const a = Object.fromEntries(event.attributes.map(({ key, value }) => [key, value]));
      if (event.type === 'transfer' && (a.sender === srtPair || a.recipient === srtPair)) {
        const coin = a.amount.split(',').find(c => /^\d+uluna$/.test(c));
        if (!coin) continue;
        const n = BigInt(coin.slice(0, -5));
        if (a.sender === srtPair) x -= n;
        if (a.recipient === srtPair) x += n;
      } else if (a._contract_address === tokens.SRT && (a.from === srtPair || a.to === srtPair)) {
        if (a.from === srtPair) y -= BigInt(a.amount);
        if (a.to === srtPair) y += BigInt(a.amount);
        if (y <= 0n || x <= 0n) throw new Error('Invalid interim pool');
        if (a.from === srtPair && a.to !== srtPair) {
          const price = x * 1000000n / y;
          if (price > high) high = price;
        }
      }
    }
  }
  if (x !== BigInt(after.lunc) || y !== BigInt(after.srt)) throw new Error('Pool transfers do not reconcile');
  return high;
}

export function liquidityPlanner(chain, deployment) {
  const engine = deployment.liquidity_engine;
  let cursor, previous, prior, peak = 0n, nextRead = 0, lastReport = 0;
  return async ({ height, time }) => {
    if (time < nextRead) return;
    nextRead = time + 30;
    const { state, config, pool, top_up_due } = await chain.smart(engine, { status: {} }, height);
    if (config.owner !== deployment.owner || config.keeper !== deployment.keeper_address || config.pause !== deployment.pause ||
        config.srt !== tokens.SRT || config.pair !== srtPair || config.lp !== srtLp || config.router !== terraportRouter) {
      throw new Error('Liquidity engine wiring mismatch');
    }
    if (state.paused) return;
    // Pay before optional market maintenance, even when historical RPC reads
    // are unavailable. The engine rechecks both balance and minimum on chain.
    if (BigInt(top_up_due) > 0n) return { top_up: {} };
    if (previous !== state.checkpoint_height) {
      // The checkpoint can be mid-block. Start with its block-end state;
      // replay that block too if another trade followed the checkpoint.
      previous = state.checkpoint_height; cursor = previous - 1; prior = state.checkpoint; peak = 0n;
    }
    // Bound background reads so optional liquidity jobs cannot starve racing.
    const heights = Array.from({ length: Math.min(12, height - cursor) }, (_, i) => cursor + i + 1);
    const snapshots = await Promise.all(heights.map(h => chain.smart(srtPair, { pool: {} }, h)));
    for (const { assets, total_share } of snapshots) {
      if (assets[0].info.token?.contract_addr !== tokens.SRT || assets[1].info.native_token?.denom !== 'uluna' || !BigInt(total_share)) throw new Error('Unexpected SRT pool');
      const end = { lunc: assets[1].amount, srt: assets[0].amount, shares: total_share };
      if (!same(prior, end)) {
        const h = cursor + 1;
        let start = prior;
        if (h === previous) {
          const data = await chain.smart(srtPair, { pool: {} }, h - 1);
          start = { lunc: data.assets[1].amount, srt: data.assets[0].amount };
        }
        const high = intrablockPeak(start, end, await chain.rpc('block_results', { height: String(h) }), h);
        if (high > peak) peak = high;
      }
      const spot = BigInt(end.lunc) * 1000000n / BigInt(end.srt);
      if (spot > peak) peak = spot;
      prior = end; cursor++;
    }
    if (cursor < height || cursor === previous) return;
    if (!same(pool, prior)) throw new Error('Mismatched pool snapshot');
    const changed = !same(pool, state.checkpoint);
    // Coalesce outside swaps. Do not spend a transaction on every small trade.
    const recovery = BigInt(pool.lunc) * 1000000n / BigInt(pool.srt) < BigInt(state.history.reference);
    // Unchanged pool at the last match needs no paid heartbeat. Continue to
    // check closed blocks off-chain; only a sustained dip needs hourly samples.
    if (time - lastReport >= 300 && ((recovery && time - state.history.last >= 3600) || (changed && time - state.history.last >= 300) || peak > BigInt(state.history.reference))) {
      lastReport = time;
      return { observe: { previous_height: previous, through_height: cursor, pool, peak: String(peak) } };
    }
    if (changed || BigInt(state.lp_lunc) < BigInt(config.batch_threshold) || !BigInt(state.lp_srt)) return;
    const price = BigInt(pool.lunc) * 1000000n / BigInt(pool.srt), ref = BigInt(state.history.reference);
    if (price * 100n < ref * 98n || price * 100n > ref * 102n || BigInt(state.lp_lunc) * BigInt(pool.srt) / BigInt(pool.lunc) < BigInt(state.replace_srt)) return;
    return { provide: {} };
  };
}
