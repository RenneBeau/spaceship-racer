import test from 'node:test';
import assert from 'node:assert/strict';
import { launchSteps, needsRewardStart, planRace, planRewardFunding, raceStops, sealBatchLimit, skinCanFulfill, staleWork } from './keeper-plan.mjs';

test('only closed block windows are sealed', () => {
  const state = { phase: 'waiting', start_height: 100, tick: 1, sealed: 0 };
  assert.equal(planRace(state, 100), 'wait');
  assert.equal(planRace(state, 101), 'seal');
});
test('seal gas work cannot expand when another block closes before inclusion', () => {
  const state = { start_height: 100, sealed: 0 };
  const limit = sealBatchLimit(state, 101, 242);
  assert.equal(limit, 1);
  assert.equal(Math.min(2, state.sealed + limit), 1);
  assert.equal(sealBatchLimit(state, 10000, 242), 20);
  assert.equal(sealBatchLimit({ start_height: 100, sealed: 242 }, 10000, 242), 0);
});
test('small-fleet launch batching includes equipment work and stops before an unsealed tick', () => {
  assert.equal(launchSteps('boundary', 3, 0), 3);
  assert.equal(launchSteps('boundary', 3, 2), 4);
  assert.equal(launchSteps('drain_equipment', 3, 0), 2);
  assert.equal(launchSteps('boundary', 20, 0), 0);
  assert.equal(launchSteps('boundary', 3, 20), 0);
  assert.equal(launchSteps('boundary', 0, 0), 0);
});

test('an already sealed current tick takes priority over a growing backlog', () => {
  assert.equal(planRace({ phase: 'waiting', start_height: 100, tick: 3, sealed: 20 }, 10000), 'randomness');
  assert.equal(planRace({ phase: 'combat' }, 10000), 'advance');
  assert.throws(() => planRace({ phase: 'unknown-version' }, 10000), /Unknown race phase/);
});

test('blocked or completed skin jobs are never scheduled for paid fulfillment', () => {
  assert.equal(skinCanFulfill('waiting_for_randomness'), false);
  assert.equal(skinCanFulfill({ duplicate_owned: { code: 'racer1' } }), false);
  assert.equal(skinCanFulfill({ fulfilled: { token_id: 'skin:1' } }), false);
  assert.equal(skinCanFulfill({ ready: { code: 'racer1' } }), true);
});

test('treasury funding keeps the configured reserve and needs a reward pool', () => {
  assert.deepEqual(planRewardFunding({ SRT: '1500000', SpaceUSD: '2500000' }, 'rewards', '500000'),
    [{ token: 'SRT', amount: '1000000' }, { token: 'SpaceUSD', amount: '2000000' }]);
  assert.deepEqual(planRewardFunding({ SRT: '100' }, 'rewards', '500'), []);
  assert.deepEqual(planRewardFunding({ SRT: '100' }, null), []);
  assert.throws(() => planRewardFunding({ SRT: '-1' }, 'rewards'), /Invalid treasury balance/);
  assert.throws(() => planRewardFunding({ SRT: '1' }, 'rewards', '-1'), /negative/);
});

test('normal permissionless races retry but authorization and invalid proofs fail', () => {
  assert.equal(staleWork('Generic error: job already fulfilled: execute wasm contract failed'), true);
  assert.equal(staleWork('Generic error: selected skin currently owned; same claim must wait'), true);
  assert.equal(staleWork('Generic error: unauthorized'), false);
  assert.equal(staleWork('Generic error: invalid beacon proof'), false);
  assert.equal(staleWork('already fulfilled appears in unrelated text'), false);
});
test('catch-up stops only at the revealed tick CDF boundary', () => {
  const seed = Buffer.alloc(32, 7).toString('base64');
  assert.equal(raceStops('local', 'race', 1, 1, seed, [0, 1000000000]), false);
  assert.equal(raceStops('local', 'race', 1, 2, seed, [0, 1000000000]), true);
});

test('keeper starts a gated reserve only once the first race block is committed', () => {
  const pending = { checkpoint_time: 0 }, race = { race: 1, start_height: 101 };
  assert.equal(needsRewardStart({ race: 0, start_height: 0 }, 100, pending), false);
  assert.equal(needsRewardStart({ race: 1, start_height: 0 }, 100, pending), false);
  assert.equal(needsRewardStart(race, 100, pending), false);
  assert.equal(needsRewardStart(race, 101, pending), true);
  assert.equal(needsRewardStart(race, 102, { checkpoint_time: 12345 }), false);
});

test('liquidity observer retains intervening highs, retries a missing height and refuses a redirected keeper', async () => {
  const { liquidityPlanner } = await import('./liquidity-plan.mjs');
  const { tokens, srtPair, srtLp, terraportRouter } = await import('../../front/onchain/mainnet-routes.mjs');
  const deployment = { owner: 'owner', keeper_address: 'keeper', pause: 'pause', liquidity_engine: 'engine' };
  const config = { owner: 'owner', keeper: 'keeper', pause: 'pause', srt: tokens.SRT, pair: srtPair, lp: srtLp, router: terraportRouter };
  const pool = { srt: '1000000', lunc: '10000000', shares: '100' };
  const state = { checkpoint_height: 10, checkpoint: { ...pool, lunc: '11000000' }, history: { last: 100, reference: '11000000' } };
  let missing = true;
  const planner = liquidityPlanner({ smart: async (target, msg, height) => {
    if (target === 'engine') return { state, config, pool, top_up_due: '0' };
    if (height === 12 && missing) throw new Error('missing history');
    return { assets: [{ info: { token: { contract_addr: tokens.SRT } }, amount: pool.srt },
      { info: { native_token: { denom: 'uluna' } }, amount: height === 10 ? '11000000' : height === 11 ? '25000000' : pool.lunc }], total_share: pool.shares };
  }, rpc: async (_, { height }) => ({ height, txs_results: [{ code: 0, events: [{ type: 'transfer', attributes: [
    { key: height === '11' ? 'recipient' : 'sender', value: srtPair }, { key: 'amount', value: height === '11' ? '14000000uluna' : '15000000uluna' },
  ] }] }] }) }, deployment);
  await assert.rejects(planner({ height: 13, time: 600 }), /missing history/);
  missing = false;
  assert.deepEqual(await planner({ height: 14, time: 650 }), { observe: { previous_height: 10, through_height: 14, pool, peak: '25000000' } });
  config.keeper = 'wrong';
  await assert.rejects(planner({ height: 70, time: 1100 }), /wiring/);
});

test('observer catches an intra-transaction peak and rejects missing transfers or the wrong block', async () => {
  const { intrablockPeak } = await import('./liquidity-plan.mjs');
  const { tokens, srtPair } = await import('../../front/onchain/mainnet-routes.mjs');
  const event = (type, attrs) => ({ type, attributes: Object.entries(attrs).map(([key, value]) => ({ key, value })) });
  const events = [event('transfer', { recipient: srtPair, amount: '198034396294uluna' }),
    event('wasm', { _contract_address: tokens.SRT, from: srtPair, amount: '700000000' }),
    event('wasm', { _contract_address: tokens.SRT, to: srtPair, amount: '1000000000' }),
    event('transfer', { sender: srtPair, amount: '256186861088uluna' })];
  const start = { lunc: '677388216900', srt: '3143255997' }, end = { lunc: '619235752106', srt: '3443255997' };
  const results = { height: '398', txs_results: [{ code: 5, events }, { code: 0, events }] };
  assert.equal(intrablockPeak(start, end, results, 398), 358301632n);
  assert.throws(() => intrablockPeak(start, end, results, 399), /Missing/);
  events.pop();
  assert.throws(() => intrablockPeak(start, end, results, 398), /reconcile/);
});

test('funding can proceed while market history is offline, without bypassing the engine minimum', async () => {
  const { liquidityPlanner } = await import('./liquidity-plan.mjs');
  const { tokens, srtPair, srtLp, terraportRouter } = await import('../../front/onchain/mainnet-routes.mjs');
  const deployment = { owner: 'owner', keeper_address: 'keeper', pause: 'pause', liquidity_engine: 'engine' };
  const config = { owner: 'owner', keeper: 'keeper', pause: 'pause', srt: tokens.SRT, pair: srtPair, lp: srtLp, router: terraportRouter };
  const status = { config, state: { checkpoint_height: 10, paused: true }, top_up_due: '1000000000' };
  const planner = liquidityPlanner({ smart: async target => {
    if (target === 'engine') return status;
    throw new Error('history unavailable');
  } }, deployment);
  assert.equal(await planner({ height: 20, time: 600 }), undefined);
  status.state.paused = false;
  assert.deepEqual(await planner({ height: 26, time: 636 }), { top_up: {} });
  status.top_up_due = '0';
  await assert.rejects(planner({ height: 32, time: 672 }), /history unavailable/);
});
