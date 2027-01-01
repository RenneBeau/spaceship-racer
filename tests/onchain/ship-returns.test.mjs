import test from 'node:test';
import assert from 'node:assert/strict';
import { fleetSpeed, levelPrice, shipReturns } from '../../front/onchain/ship-returns.mjs';

const data = { totalSpeed: 900, levelPrice: '1000000', reserve: '100000000', available: '20000000', annualBps: 2500 };
test('all purchased ships count before launch and contract rounding applies per ship', () => {
  const players = [[0, 0, 11], [3, 1, 1], [0, 0, 1]].map(next => ({ fleet: { next, active: [0, 0, 0] } }));
  assert.equal(fleetSpeed(players), 571);
  const racer = shipReturns(data, 'racer', 0, 1);
  assert.equal(racer.share, 0.1);
  assert.equal(racer.annualShare, 2500000n);
  assert.equal(racer.poolShare, 12000000n);
  assert.equal(racer.apr, 2.5);
  assert.equal(racer.roi, 11);
});
test('upgrade returns count only the speed gain, use the quoted invoice, and can be negative', () => {
  const result = shipReturns({ ...data, totalSpeed: 1000, reserve: '0', available: '1000000' }, 'racer', 10, 11, '950000');
  assert.equal(result.added, 101n);
  assert.equal(result.total, 1101n);
  assert.equal(result.price, 950000n);
  assert.equal(result.apr, 0);
  assert.ok(result.roi < 0 && result.roi > -1);
  assert.equal(shipReturns(data, 'racer', 1, 1), null);
  assert.equal(shipReturns(data, 'fighter', 1, 2, '0'), null);
  assert.equal(shipReturns(null, 'racer', 0, 1), null);
});
test('presale level prices match the fleet schedule and round before multiplying', () => {
  const fleet = { price_per_tier: '1000000', presale: { starts_at: 100, duration_seconds: 1296000 } };
  assert.equal(levelPrice(fleet, 99), null);
  assert.equal(levelPrice(fleet, 100), '500000');
  assert.equal(levelPrice(fleet, 450), '500135');
  assert.equal(levelPrice(fleet, 1296101), '1000000');
  assert.equal(shipReturns({ ...data, levelPrice: levelPrice(fleet, 450) }, 'tank', 0, 3).price, 1500405n);
  assert.equal(shipReturns({ ...data, totalSpeed: 0 }, 'fighter', 0, 1).share, 1);
});
