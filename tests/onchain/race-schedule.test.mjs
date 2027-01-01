import { test } from 'node:test';
import assert from 'node:assert/strict';
import { finishClock } from '../../contracts/local/keeper-plan.mjs';
import { Store } from '../../src/onchain/store.mjs';
import { legacyParameters } from '../../contracts/local/parameters.mjs';
import { launchWait, meanRaceSeconds, raceSchedule, WEEK_SECONDS } from '../../src/onchain/race-schedule.mjs';
import { assessGameHealth } from '../../src/onchain/health.mjs';
import { cycleEstimate } from '../../src/onchain/cycle-estimate.mjs';

const sale = { starts_at: 1797609600, duration_seconds: 1296000 };
const start = Date.parse('2027-01-02T16:00:00Z') / 1000;
const game = { cycle: 1, race: 1, participants: 15, completed: 1, cycle_races: 100, phase: 'boundary', total_score: '10000', start_height: 1 };
const params = legacyParameters();
const finish = start + 600;
const schedule = (changes, settings = params, ended = finish) => raceSchedule('columbus-5', sale, { ...game, ...changes }, settings, ended);

test('only race one has a fixed launch; even an overlong race gets the full rest after its result', () => {
  assert.equal(schedule({ race: 0, participants: 0, completed: 0 }, params, null).nextLaunchAt, start);
  const rest = 6048 - meanRaceSeconds(params);
  for (const end of [start + 90, finish, start + 10800, start + WEEK_SECONDS]) {
    const planned = schedule({}, params, end);
    assert.equal(planned.nextLaunchAt, end + rest);
    assert.ok(Math.abs(launchWait(planned, end + 60) - (rest - 60)) < 1e-6);
    assert.equal(launchWait(planned, end + 6048), null);
  }
  assert.equal(schedule({ participants: 0 }, params, null).awaitingFinish, false);
  assert.equal(schedule({ participants: 0 }, params, null).nextLaunchAt, null);
  assert.equal(schedule({}, params, null).awaitingFinish, true);
  assert.equal(schedule({}, params, null).nextLaunchAt, null);
});

test('a cycle change uses the new target and counts settlement toward the break', () => {
  for (const length of [100, 101, 109, 900, 1072]) {
    const plan = schedule({ race: 100, cycle: length - 99, cycle_races: length, completed: 0 });
    assert.ok(Math.abs((plan.meanRaceSeconds + plan.breakSeconds) * length - WEEK_SECONDS) < 1e-6);
    assert.equal(plan.nextLaunchAt, finish + plan.breakSeconds);
  }
  const next = schedule({ race: 100, cycle: 2, cycle_races: 101, completed: 0 });
  assert.ok(next.breakSeconds < schedule({}).breakSeconds);
  assert.ok(Math.abs(launchWait(next, finish + 30) - (next.breakSeconds - 30)) < 1e-6);
});

test('keeper and index agree on the committed finish, including after index lag and keeper restart', async () => {
  const contract = 'game', time = new Date(finish * 1000 + 375).toISOString();
  const event = (address, id) => ({ type: 'wasm', attributes: [
    { key: '_contract_address', value: address }, { key: 'action', value: 'advance_race' },
    { key: 'race_ended', value: id }, { key: 'race_cycle', value: '1' }] });
  const valid = event(contract, '1');
  const tx = (height, events, code = 0) => ({ height, tx_result: { code, events } });
  const txs = [tx('89', [valid], 5), tx('90', [event('other', '1'), event(contract, '2')])];
  let requests = 0;
  const chain = { config: { chainId: 'columbus-5' }, async rpc(method, args) {
    requests++;
    if (method === 'tx_search') {
      assert.match(args.query, /wasm.race_ended='1'/);
      return { txs };
    }
    assert.equal(method, 'block');
    assert.equal(args.height, '99');
    return { block: { header: { chain_id: 'columbus-5', height: '99', time } } };
  } };
  const clock = finishClock(chain, contract);
  assert.equal(await clock(game), null);
  txs.push(tx('99', [valid]));
  const store = new Store(':memory:', 'clock');
  try {
    store.commit({ height: 99, hash: 'block', time }, [{ hash: 'tx', index: 0, participants: [],
      events: [{ ...valid, index: 0, contract, action: 'advance_race' }] }]);
    assert.equal(store.raceFinishTime(contract, 1, 98), null);
    const ended = store.raceFinishTime(contract, 1, 99);
    assert.equal(ended, finish + 0.375);
    assert.equal(await clock(game), ended);
    assert.equal(await clock(game), ended);
    assert.equal(requests, 3);
    assert.equal(await finishClock(chain, contract)(game), ended);
    store.rewind(98);
    assert.equal(store.raceFinishTime(contract, 1, 99), null);
  } finally { store.close(); }
});

test('never defer a race in progress, reward processing, or a fixture deployment', () => {
  for (const phase of ['drain_equipment', 'snapshot', 'waiting', 'movement', 'combat', 'checkpoint', 'accrue', 'budget', 'clan_premiums', 'settlement']) {
    assert.equal(schedule({ phase }).nextLaunchAt, null);
  }
  assert.equal(raceSchedule('spaceship-racer-local', sale, game), null);
  assert.equal(raceSchedule('columbus-5', null, game), null);
  assert.equal(raceSchedule('columbus-5', { ...sale, starts_at: null }, game), null);
});

test('intermission is healthy, including after settlement; an overdue start or low gas still alerts', () => {
  const { nextLaunchAt } = schedule({});
  const assess = (seconds, keeperBalance = '5000000000') => assessGameHealth(game, { players: 15, keeperBalance, nextLaunchAt,
    launchTime: start, lastProgressTime: new Date((start + 600) * 1000).toISOString(), now: (nextLaunchAt + seconds) * 1000 });
  assert.equal(assess(-1).gameExpectedToAdvance, false);
  assert.deepEqual(assess(-1).gameReasons, []);
  assert.deepEqual(assess(-1, '500000000').gameReasons, ['keeper_low_gas']);
  assert.equal(assess(0).gameExpectedToAdvance, true);
  assert.deepEqual(assess(90).gameReasons, []);
  assert.deepEqual(assess(91).gameReasons, ['game_not_advancing']);
});

test('cycle estimate includes scheduled breaks but no wait after the last result or premature accrual', () => {
  const params = { tick_seconds: 6, duration_cdf: [1000000000] };
  const pools = { checkpoint_time: start, annual_bps: 10000, reserve: '31557600', available: { spaceusd: '0', srt: '0' } };
  const at = { time: new Date((start + 600) * 1000).toISOString(), height: 100 };
  const plan = schedule({}, params);
  const estimate = cycleEstimate(game, params, pools, at, plan);
  assert.equal(estimate.remainingSeconds, 99 * 6048);
  const later = { ...at, time: new Date((finish + 340) * 1000).toISOString() };
  assert.equal(cycleEstimate(game, params, pools, later, plan).remainingSeconds, 99 * 6048 - 340);
  const running = { ...game, phase: 'waiting', start_height: at.height };
  assert.equal(cycleEstimate(running, params, pools, at, schedule(running, params)).remainingSeconds, 98 * 6048 + 6);
  assert.equal(estimate.available.spaceusd, '600');
  assert.equal(estimate.projected.spaceusd, String(99 * 6048 + 600));
  assert.equal(cycleEstimate({ ...game, completed: 100, phase: 'checkpoint' }, params, pools, at, schedule({ phase: 'checkpoint' }, params)).remainingSeconds, 0);
  assert.equal(cycleEstimate(game, params, { ...pools, checkpoint_time: 0 }, at, plan).projected.spaceusd, '0');
});


test('continuous racing follows the live distribution and tick length, including exact fits and overruns', () => {
  // 50% end in 1 tick, 50% in 3 ticks. At 60s/tick the mean is 120s.
  const mixed = { tick_seconds: 60, duration_cdf: [500000000, 500000000, 1000000000] };
  assert.equal(meanRaceSeconds(mixed), 120);
  const exact = { cycle_races: 5040 };
  assert.equal(schedule(exact, mixed), null);
  assert.equal(schedule({ cycle_races: 5041 }, mixed), null);
  assert.ok(schedule({ cycle_races: 5039 }, mixed));
  assert.ok(schedule(exact, { ...mixed, tick_seconds: 30 }));
  assert.ok(schedule(exact, { ...mixed, duration_cdf: [1000000000] }));
  assert.equal(schedule(exact, { ...mixed, duration_cdf: [0, 0, 1000000000] }), null);
  const paced = schedule({});
  assert.equal(launchWait(paced, paced.nextLaunchAt - 1), 1);
  assert.equal(launchWait(paced, paced.nextLaunchAt), null);
  assert.equal(launchWait(paced, paced.nextLaunchAt + 3600), null);
  assert.equal(launchWait(null, start), null);
});

test('current production timing is paced at 1,072 races and continuous at 1,073; changing duration reverses the decision', () => {
  assert.equal(meanRaceSeconds(params), 563.968115472);
  assert.ok(schedule({ cycle_races: 1072 }));
  const gameSize = { cycle_races: 1073 };
  assert.equal(schedule(gameSize), null);
  assert.ok(schedule(gameSize, { ...params, tick_seconds: 3 }));
  assert.equal(schedule({ cycle_races: 900 }, { ...params, tick_seconds: 12 }), null);
  assert.ok(schedule({ cycle_races: 900 }));
  assert.equal(schedule({ cycle_races: 65536 }), null);
});
