import { legacyParameters } from '../../contracts/local/parameters.mjs';
import { healingQuote } from '../../src/onchain/healing.mjs';
import { emptyBoosts } from '../../src/onchain/boost-stats.mjs';
import { fleetHealth } from '../../src/onchain/leaderboards.mjs';
import { upgradeStats } from './upgrade-stats.mjs';

// The same parameter builder used for columbus-5, bundled locally. Healing is
// the configuration queued for the first race boundary. No wallet or RPC.
export const parameters = legacyParameters();
export const healing = { enabled: true, price_unit: '1000000', hp_per_unit: '1000', fallen_ship_bps: 2500 };
export const tickSeconds = parameters.tick_seconds;
export const warpSeconds = parameters.temporary_ticks * tickSeconds;
export const maxCount = 0xffffffff;
export const boosts = [
  { kind: 'speed', name: 'Overdrive', tip: 'Adds speed for the rest of the race. Damage reduces effective speed.' },
  { kind: 'acceleration', name: 'Afterburner', tip: `Builds speed after movement every ${tickSeconds} seconds. Use it early for more distance.` },
  { kind: 'temporary', name: 'Warp surge', tip: `Adds temporary distance for ${warpSeconds} seconds (${parameters.temporary_ticks} windows) or until the race ends. It increases both win and rocket target odds.` },
  { kind: 'rocket', name: 'Rocket strike', tip: 'Each rocket targets a rival by distance. The tank shield absorbs damage first, then the tank, fighter and racer take hits in order.' },
  { kind: 'heal', name: 'Repair', tip: 'Restores missing HP and shields, including fallen ships. Higher tank levels reduce the price. One repair per window.' },
];
const scale = 1000n, bps = 10000n, seconds = BigInt(tickSeconds);
const speedGain = BigInt(parameters.speed_boost) * scale;
const accelerationGain = BigInt(parameters.acceleration) * scale * seconds;
const warpGain = BigInt(parameters.temporary_distance) * scale;
const millis = value => BigInt(value) * scale;
const windowSteps = 10 * tickSeconds;
// Same thresholds as race/src/math.rs::multiplier; practice draws locally.
const multipliers = [[318, 1], [508, 2], [628, 3], [713, 4], [783, 5], [838, 6], [883, 7], [923, 8], [978, 25], [990, 50], [996, 75], [1000, 100]];
function makePilot(name) {
  const ships = ['racer', 'tank', 'fighter'].map(kind => {
    const stats = upgradeStats(kind, 1);
    return { base_hp: millis(stats.HP), hp: millis(stats.HP), shield: millis(stats.Shield),
      speed: millis(stats.Speed), attack: millis(stats.Attack), regen: 0n };
  });
  return { name, ships, boosts: emptyBoosts(), tiers: [1, 1, 1], alive: true, points: 0, distance: 0n, temporary: [],
    safe_speed: ships.reduce((total, ship) => total + ship.speed, 0n), acceleration_count: 0,
    balance: 1_000_000_000n, rockets: 0, repair: 0n, lastAction: '', spent: 0n };
}
export function newRace(random = Math.random) {
  const pilots = ['Nova', 'Atlas', 'You', 'Vega', 'Orion'].map(makePilot);
  const roll = Math.floor(random() * 1000);
  const multiplier = multipliers.find(([limit]) => roll < limit)[1];
  return { pilots, player: pilots[2], ticks: 0, multiplier, winner: null, finished: false,
    uses: 0, pool: 0n, event: '', feedback: '', impacts: [], actions: [] };
}
export const elapsed = race => Math.floor(race.ticks / 10);
const currentWindow = race => Math.floor(race.ticks / windowSteps) + 1;
export const warp = pilot => pilot.temporary.reduce((total, effect) => total + effect.distance, 0n);
export function warpLeft(race, pilot) {
  if (!pilot.temporary.length || race.finished) return 0;
  return (pilot.temporary[0].expires - 1) * tickSeconds - elapsed(race);
}
// All ship values and distance use the contract's integer milli-units.
export function speed(pilot) {
  if (!pilot.alive) return 0n;
  let loss = 0n;
  for (const [i, factor] of [[0, 5n], [1, 1n], [2, 3n]]) {
    const ship = pilot.ships[i];
    loss += (ship.base_hp - ship.hp) * factor * 1_000_000n / ship.base_hp;
  }
  return pilot.safe_speed * (9_000_000n - loss) / 9_000_000n;
}
export function weight(race, pilot) {
  if (!pilot.alive) return 0n;
  // Interpolate the open window only for display. At resolution the full
  // window has already been booked, including boosts submitted in that window.
  return pilot.distance + warp(pilot) + speed(pilot) * BigInt(race.ticks % windowSteps) / 10n;
}
export function odds(race, pilot) {
  const total = race.pilots.reduce((sum, p) => sum + weight(race, p), 0n);
  return total ? Number(weight(race, pilot)) / Number(total) : 0;
}
function draw(race, pilots, random) {
  const total = pilots.reduce((sum, p) => sum + weight(race, p), 0n);
  if (!total) return null;
  let ticket = BigInt(Math.floor(random() * Number(total)));
  for (const pilot of pilots) {
    ticket -= weight(race, pilot);
    if (ticket < 0n) return pilot;
  }
}
export function cost(pilot, id, count = 1) {
  if (id === 4) return BigInt(healingQuote(pilot, healing).price);
  const unit = id === 3 ? pilot.ships[2].attack * BigInt(parameters.rocket_cost_bps) / bps : BigInt(parameters.boost_price);
  return unit * BigInt(count);
}
export function blocked(race, pilot, id, count = 1) {
  if (race.finished) return 'Race complete';
  if (!Number.isInteger(count) || count < 1 || count > maxCount) return 'Enter a whole count from 1 to 4,294,967,295.';
  if (!pilot.alive && id !== 4) return 'Repair first';
  if (id === 4 && (count !== 1 || pilot.repair)) return 'One repair per race window';
  if (id === 4 && !cost(pilot, id)) return 'Full HP and shields';
  if (id === 3 && !pilot.ships[2].hp) return 'Repair your fighter first';
  if (cost(pilot, id, count) > pilot.balance) return 'Not enough practice SRT. Lower the count.';
  return '';
}
export function boost(race, pilot, id, count = 1) {
  if (!boosts[id] || blocked(race, pilot, id, count)) return false;
  const paid = cost(pilot, id, count);
  pilot.balance -= paid;
  if (id < 3) {
    pilot.spent += paid;
    pilot.boosts[boosts[id].kind] += count; pilot.boosts.total += count;
    pilot.boosts.spent = String(BigInt(pilot.boosts.spent) + paid);
  } else pilot.boosts.pending += count;
  switch (id) {
    case 0: pilot.safe_speed += speedGain * BigInt(count); break;
    case 1: pilot.acceleration_count += count; break;
    case 2: {
      const expires = currentWindow(race) + parameters.temporary_ticks;
      const last = pilot.temporary.at(-1);
      if (last?.expires === expires) last.distance += warpGain * BigInt(count);
      else pilot.temporary.push({ expires, distance: warpGain * BigInt(count) });
      break;
    }
    case 3: pilot.rockets += count; break;
    case 4: pilot.repair = paid; break;
  }
  pilot.lastAction = boosts[id].name;
  const message = `${pilot.lastAction} ×${count} ${id >= 3 ? 'queued' : 'activated'}`;
  if (pilot === race.player) {
    race.uses += count;
    race.feedback = message;
    race.actions.unshift({ time: elapsed(race), message });
  } else race.event = `${pilot.name} · ${message}`;
  return true;
}
function repair(p, tick) {
  if (!p.repair) return;
  if (!p.alive) {
    p.distance = p.death.distance;
    p.temporary = p.death.temporary.filter(effect => effect.expires > tick);
    p.safe_speed += accelerationGain * BigInt(p.acceleration_count) * BigInt(tick - p.death.tick - 1);
  }
  const full = fleetHealth(p);
  p.ships.forEach((s, i) => { s.hp = s.base_hp; s.shield = BigInt(full.ships[i].maxShield); });
  p.alive = true;
  p.boosts.heal++; p.boosts.total++;
  p.boosts.spent = String(BigInt(p.boosts.spent) + p.repair);
  p.spent += p.repair;
  p.repair = 0n;
}
function fire(race, attacker, target, tick) {
  const damage = attacker.ships[2].attack * BigInt(parameters.rocket_damage_bps) / bps;
  const index = [1, 2, 0].find(i => target.ships[i].hp > 0n);
  const ship = target.ships[index];
  const absorbed = index === 1 ? (ship.shield < damage ? ship.shield : damage) : 0n;
  ship.shield -= absorbed;
  const lost = ship.hp < damage - absorbed ? ship.hp : damage - absorbed;
  ship.hp -= lost;
  if (!target.ships.some(s => s.hp)) {
    target.death = { tick, distance: target.distance, temporary: target.temporary };
    target.alive = false; target.distance = 0n; target.temporary = [];
  }
  race.impacts.unshift({ time: elapsed(race), attacker: attacker.name, target: target.name,
    hp: lost, shield: absorbed, destroyed: !target.alive });
}
function resolve(race, tick, random) {
  for (const p of race.pilots) {
    repair(p, tick);
    if (!p.alive) continue;
    p.distance += speed(p) * seconds;
    p.safe_speed += accelerationGain * BigInt(p.acceleration_count);
  }
  for (const p of race.pilots) {
    const rivals = race.pilots.filter(other => other !== p);
    while (p.rockets) {
      const target = draw(race, rivals, random);
      if (!target) break;
      fire(race, p, target, tick);
      p.rockets--;
      p.spent += cost(p, 3);
      p.boosts.rocket++; p.boosts.total++;
      p.boosts.spent = String(BigInt(p.boosts.spent) + cost(p, 3));
    }
    // Unused rockets are immediately returned to the local wallet.
    p.boosts.pending = 0;
    p.balance += cost(p, 3, p.rockets); p.rockets = 0;
    race.pool += p.spent - p.spent * BigInt(parameters.boost_fee_bps) / bps;
    p.spent = 0n;
  }
  const prior = parameters.duration_cdf[tick - 2] ?? 0;
  const current = parameters.duration_cdf[tick - 1];
  if (random() * (1e9 - prior) < current - prior) {
    race.finished = true;
    race.winner = draw(race, race.pilots, random);
    if (race.winner) race.winner.points = race.multiplier;
    return;
  }
  // Expiry is exclusive: an effect still counts in the draw on its 50th tick.
  for (const p of race.pilots) p.temporary = p.temporary.filter(t => t.expires > tick + 1);
}
// A tenth of a second of local game time. Only the six-second boundaries
// resolve movement, combat and the conditional race-ending draw.
export function step(race, random = Math.random, bots = true) {
  if (race.finished) return;
  race.ticks++;
  if (race.ticks % windowSteps === 0) resolve(race, race.ticks / windowSteps, random);
  if (bots && !race.finished && race.ticks % 120 === 30) {
    const bot = race.pilots[[0, 3, 1, 4][Math.floor(race.ticks / 120) % 4]];
    const id = !bot.ships[1].hp ? 4 : Math.floor(random() * 4);
    boost(race, bot, id, id === 3 ? 3 : 1);
  }
}
