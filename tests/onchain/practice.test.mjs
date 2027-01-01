import test from 'node:test';
import assert from 'node:assert/strict';
import { newRace, speed, weight, odds, cost, boost, step, warp, warpLeft, parameters, healing } from '../../front/onchain/practice-engine.mjs';
import { replayRace } from '../../src/onchain/race-preview.mjs';

// Keep the race alive up to the final CDF threshold unless a test ends it earlier.
function advance(race, seconds, random = () => 0.999999) {
  for (let i = 0; i < seconds * 10; i++) step(race, random, false);
}

test('level-one movement, stacked utility boosts and acceleration agree with the live replay', () => {
  const race = newRace(), p = race.player;
  const snapshot = { ...structuredClone(p), wallet: 'pilot', race: 1, salvo: 0, utility_spent: '0' };
  assert.equal(speed(p), 130000n);
  assert.equal(cost(p, 0), 1000000n);
  boost(race, p, 0, 2);
  boost(race, p, 1, 3);
  boost(race, p, 2);
  assert.equal(speed(p), 20130000n);
  advance(race, 6);
  assert.equal(speed(p), 21930000n);
  assert.equal(p.distance, 120780000n);
  assert.equal(race.pool, 5700000n);
  assert.equal(p.balance, 994000000n);
  advance(race, 54);
  const actions = ['speed', 'acceleration', 'temporary'].map((kind, i) => ({ tick: 1, kind, count: [2, 3, 1][i], wallet: 'pilot' }));
  const replay = replayRace({ chainId: 'test', game: 'game', race: 1, snapshots: [[1, snapshot]], actions, seeds: new Map(), throughTick: 10, parameters, healing });
  const expected = replay.players.get('pilot');
  assert.equal(p.distance, BigInt(expected.distance));
  assert.equal(speed(p), BigInt(expected.safe_speed));
  assert.equal(weight(race, p), p.distance + BigInt(expected.temporary[0].distance));
  assert.equal(p.balance, 994000000n);
});

test('Warp stacks in independent 50-window batches without adding travelled distance', () => {
  const race = newRace(), p = race.player;
  boost(race, p, 2, 2);
  assert.equal(warpLeft(race, p), 300);
  advance(race, 6);
  boost(race, p, 2);
  advance(race, 293);
  assert.equal(warp(race.player), 6000000000n);
  assert.equal(warpLeft(race, p), 1);
  advance(race, 1);
  assert.equal(warp(p), 2000000000n);
  assert.equal(warpLeft(race, p), 6);
  advance(race, 6);
  assert.equal(warp(p), 0n);
  assert.equal(weight(race, p), 306n * 130000n);
});

test('the last eligible Warp window counts in the final distance draw', () => {
  const race = newRace(() => 0.999), p = race.player;
  boost(race, p, 2);
  advance(race, 294);
  let first = true;
  advance(race, 6, () => { if (first) { first = false; return 0; } return .5; });
  assert.equal(race.winner, p);
  assert.equal(p.points, 100);
  assert.equal(weight(race, p), 2039000000n);
  advance(race, 6);
  assert.equal(race.ticks, 3000);
});

test('rockets cost 0.2 SRT, drain the tank shield before HP, and repair charges exact missing health', () => {
  const race = newRace(), p = race.player, target = race.pilots[0];
  assert.equal(cost(p, 3), 200000n);
  boost(race, p, 3, 3);
  assert.equal(race.impacts.length, 0);
  let draws = 0;
  advance(race, 6, () => draws++ < 3 ? 0 : .99);
  assert.equal(target.ships[1].shield, 0n);
  assert.equal(target.ships[1].hp, 5000000n);
  assert.equal(race.pool, 570000n);
  assert.ok(speed(target) < speed(p));
  assert.equal(cost(target, 4), 866026n);
  assert.ok(boost(race, target, 4));
  assert.equal(boost(race, target, 4), false);
  advance(race, 6);
  assert.equal(target.ships[1].hp, 5500000n);
  assert.equal(target.ships[1].shield, 1000000n);
  assert.equal(target.balance, 999133974n);
  assert.equal(race.pool, 570000n + 866026n - 43301n);
});

test('a destroyed fleet has no draw weight, gets its distance back on revival, and cannot fire while down', () => {
  const race = newRace(), target = race.pilots[0];
  boost(race, target, 1); boost(race, target, 2);
  boost(race, race.player, 3, 16);
  let draws = 0;
  advance(race, 6, () => draws++ < 16 ? 0 : .99);
  assert.equal(target.alive, false);
  assert.equal(odds(race, target), 0);
  assert.equal(boost(race, target, 3), false);
  advance(race, 6);
  assert.ok(boost(race, target, 4));
  advance(race, 6);
  assert.equal(target.alive, true);
  assert.equal(target.distance, (130000n + 1330000n) * 6n);
  assert.equal(warp(target), 2000000000n);
});

test('real race duration range, winner multiplier, unused salvos and replay reset', () => {
  const race = newRace(() => 0), p = race.player;
  assert.equal(boost(race, p, 0, 1001), false);
  assert.ok(boost(race, p, 3, 100));
  let draws = 0;
  advance(race, 6, () => draws++ < 64 ? .5 : 0);
  assert.equal(race.impacts.length, 64);
  assert.equal(p.balance, 1000000000n - 64n * 200000n);
  assert.equal(race.winner, p);
  assert.equal(p.points, 1);
  assert.equal(boost(race, p, 0), false);
  const next = newRace(() => .8);
  advance(next, 1446);
  assert.equal(next.finished, false);
  advance(next, 6);
  assert.equal(next.winner.name, 'Orion');
  assert.equal(next.winner.points, 6);
  assert.equal(next.player.points, 0);
});
