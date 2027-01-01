import { upgradeStats } from './upgrade-stats.mjs';

// Include presale ships and queued upgrades even when there is no active race.
export function fleetSpeed(players) {
  const ships = ['racer', 'tank', 'fighter'];
  return players.reduce((total, { fleet }) => total + ships.reduce((sum, ship, i) =>
    sum + upgradeStats(ship, fleet.next[i]).Speed, 0), 0);
}

// Same per-level rounding as fleet::price_at. Checkout uses the actual quote instead.
export function levelPrice(fleet, now) {
  const full = BigInt(fleet.price_per_tier);
  if (!fleet.presale) return full.toString();
  const { starts_at, duration_seconds } = fleet.presale;
  if (starts_at == null || now < starts_at) return null;
  const elapsed = Math.min(now - starts_at, duration_seconds);
  return (full * BigInt(duration_seconds + elapsed) / (2n * BigInt(duration_seconds))).toString();
}

export function shipReturns(data, ship, owned, target, quotePrice) {
  if (!data || !Number.isInteger(target) || target <= owned || target > 1000) return null;
  const price = quotePrice != null ? BigInt(quotePrice) : BigInt(data.levelPrice ?? 0) * BigInt(target - owned);
  if (price <= 0n) return null;
  const added = BigInt(upgradeStats(ship, target).Speed - upgradeStats(ship, owned).Speed);
  const total = BigInt(data.totalSpeed) + added;
  if (total <= 0n) return null;
  const reserve = BigInt(data.reserve), pool = reserve + BigInt(data.available);
  const yearly = reserve * BigInt(data.annualBps) / 10000n;
  const basis = total * price;
  return {
    added, total, price, yearly, pool,
    annualShare: yearly * added / total,
    poolShare: pool * added / total,
    share: Number(added) / Number(total),
    apr: Number(yearly * added) / Number(basis),
    roi: Number(pool * added - basis) / Number(basis),
  };
}
