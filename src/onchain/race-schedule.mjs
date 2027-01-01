export const WEEK_SECONDS = 7 * 24 * 60 * 60;
const SCALE = 1_000_000_000;

// E[ticks] = sum P(race reaches tick i). Keep the contract's integer CDF
// scale until the final division, including the first guaranteed window.
function durationUnits({ duration_cdf: cdf, tick_seconds: tick }) {
  return cdf.reduce((sum, _, i) => sum + SCALE - (cdf[i - 1] ?? 0), 0) * tick;
}
export const meanRaceSeconds = parameters => durationUnits(parameters) / SCALE;

// The only fixed launch is the presale deadline. Subsequent breaks begin
// at the block that committed race_ended, including after a keeper restart.
export function raceSchedule(chainId, presale, game, parameters, finishedAt = null) {
  if (chainId !== 'columbus-5' || presale?.starts_at == null || !game.cycle_races) return null;
  const { race, completed, cycle_races: length, phase } = game;
  const duration = durationUnits(parameters);
  const spare = BigInt(WEEK_SECONDS * SCALE) - BigInt(length) * BigInt(duration);
  if (spare <= 0n && race !== 0) return null;
  const breakSeconds = Math.max(0, Number(spare) / (SCALE * length));
  const boundary = phase === 'boundary' && completed < length;
  // Empty snapshots increment the race ID but emit no finish and earn no break.
  const needsFinish = boundary && race > 0 && game.participants !== 0;
  const awaitingFinish = needsFinish && !(Number.isFinite(finishedAt) && finishedAt > 0);
  const nextLaunchAt = boundary && race === 0 ? presale.starts_at + presale.duration_seconds
    : needsFinish && !awaitingFinish ? finishedAt + breakSeconds : null;
  return { meanRaceSeconds: duration / SCALE, breakSeconds, awaitingFinish, nextLaunchAt };
}

// A confirmed deadline expires once, even if settlement or downtime spans it.
export function launchWait(schedule, chainSeconds) {
  const due = schedule?.nextLaunchAt;
  return due != null && due > chainSeconds ? due - chainSeconds : null;
}
