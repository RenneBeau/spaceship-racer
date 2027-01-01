import { node, healthBar } from './battle-ui.mjs';
import { fleetHealth } from '../../src/onchain/leaderboards.mjs';
import { display } from './transactions.mjs';
import { appPath } from './paths.mjs';
const $ = id => document.getElementById(id), ships = ['racer', 'tank', 'fighter'];
const name = ship => ship[0].toUpperCase() + ship.slice(1);
export function shipAppearance(equipment, ship) {
  const code = equipment?.[`${ship}_skin`]?.active?.attributes?.code;
  return code && /^[a-z0-9_-]+$/.test(code) ? code : `${ship}1`;
}
export function fleetCards({ fleet, equipment, player }, race, artwork) {
  // Before the first race the owned levels are in `next`; no race snapshot exists yet.
  const prelaunch = race === 0;
  const current = !prelaunch && player?.race === race ? player : null, health = current ? fleetHealth(current) : null;
  return ships.map((ship, i) => {
    const level = prelaunch ? fleet?.next[i] : current?.tiers[i] ?? fleet?.active[i];
    const vital = health?.ships[i];
    const card = node('div', undefined, `race-ship ${ship}${vital && BigInt(vital.hp) === 0n && level ? ' destroyed' : ''}${level ? '' : ' absent'}`);
    const img = node('img'), skin = shipAppearance(equipment, ship);
    img.src = artwork ? artwork(ship) : appPath(skin === `${ship}1` ? `/assets/ui/practice-${skin}.webp` : `/assets/ship-skins/${skin}.png`);
    img.alt = name(ship);
    const label = level ? `LVL ${level}` : fleet?.next?.[i] ? 'Queued' : 'Not owned';
    card.append(node('strong', fleet ? `${name(ship)} · ${label}` : name(ship)), img);
    if (prelaunch && level) {
      card.classList.add('ready');
      card.append(node('small', 'Ready for race #1'));
    } else if (!fleet) card.append(node('small', ['Speed', 'Defense', 'Attack'][i]));
    else if (!level && fleet.next?.[i]) card.append(node('small', `Owned · LVL ${fleet.next[i]} next race`));
    else if (vital && level) card.append(healthBar('HP', vital.hp, vital.maxHp), healthBar(i === 1 ? 'Shield' : 'Shield stat', vital.shield, vital.maxShield, true));
    else card.append(node('small', level ? 'Race snapshot' : 'Buy in the hangar'));
    return card;
  });
}
function updateFleetScene(container, profile, race) {
  const next = fleetCards(profile, race);
  if (container.children.length !== next.length) { container.replaceChildren(...next); return; }
  next.forEach((ship, i) => {
    const previous = container.children[i];
    previous.className = ship.className;
    previous.querySelector('strong').textContent = ship.querySelector('strong').textContent;
    const src = ship.querySelector('img').getAttribute('src');
    if (previous.querySelector('img').getAttribute('src') !== src) previous.querySelector('img').src = src;
    previous.querySelectorAll(':scope > .vital-bar, :scope > small').forEach(element => element.remove());
    previous.append(...ship.querySelectorAll(':scope > .vital-bar, :scope > small'));
  });
}
export function createRaceExperience({ api, config, pilot, isBusy = () => false }) {
  let observedRace = null, pendingRace = null, checking = false, shownRace = null, busy = false;
  $('close-race-end').addEventListener('click', () => $('race-end-dialog').close());
  async function results() {
    if (pendingRace === null || checking) return;
    // Do not interrupt a wallet confirmation, draw or other modal.
    if (busy || isBusy() || document.querySelector('dialog[open]')) return;
    checking = true;
    try {
      const data = await api(`races/${pendingRace}`), result = data.result;
      $('race-end-title').textContent = `Race #${result.race} finished`;
      const winner = data.winner;
      const summary = [node('h3', result.winner ? pilot(result.winner, winner?.nickname) : 'No winner')];
      summary.push(node('p', winner?.clan ? `Clan: ${winner.clan.name}` : 'Clan: Solo'));
      summary.push(node('p', `${result.multiplier} base cycle points · ${result.ticks * (lastTickSeconds ?? 6)} seconds of race time`));
      $('race-end-summary').replaceChildren(...summary);
      $('winner-fleet').replaceChildren(...(winner?.fleet ? fleetCards(winner, result.race) : [node('p', 'Fleet image unavailable.', 'muted')]));
      if (busy || isBusy() || document.querySelector('dialog[open]')) return;
      $('race-end-dialog').showModal(); shownRace = result.race; pendingRace = null;
    } catch { /* Result/indexed appearance may arrive one block later. */ }
    finally { checking = false; }
  }
  let lastTickSeconds = 6;
  return { update(state, profile, transacting = false) {
    busy = transacting;
    lastTickSeconds = state.configuration.parameters.tick_seconds;
    const phase = $('scene-state');
    const intermission = state.game.phase === 'boundary' && state.schedule?.nextLaunchAt != null;
    const status = state.chainHealth?.healthy === false ? 'Waiting for chain' : state.pause.paused ? 'Paused'
      : state.schedule?.awaitingFinish ? 'Confirming finish'
      : intermission && state.schedule.nextLaunchAt <= Date.parse(state.time) / 1000 + (state.chainHealth?.blockAgeSeconds ?? 0) ? 'Preparing next race'
      : state.game.race === 0 ? 'Pre-launch fleet' : intermission ? 'Intermission'
      : state.game.replay_until ? 'Resolving actions' : ['waiting', 'movement', 'combat'].includes(state.game.phase) ? 'Race in progress' : 'Preparing next race';
    if (phase.textContent !== status) phase.textContent = status;
    phase.dataset.mode = state.chainHealth?.healthy === false || state.pause.paused ? 'paused' : 'active';
    $('scene-pilot-name').textContent = profile ? pilot(profile.wallet, profile.nickname) : 'Fleet preview';
    const commander = profile?.player?.race === state.game.race ? profile.player.commander?.code : profile?.equipment?.commander?.active?.attributes?.code;
    const portrait = $('scene-commander');
    portrait.hidden = !commander || !/^[a-z0-9_-]+$/.test(commander);
    const src = appPath(`/assets/commander-skins/${commander}.png`);
    if (!portrait.hidden && portrait.getAttribute('src') !== src) portrait.src = src;
    const estimate = state.rewardEstimate;
    if (estimate) {
      const amount = (value, address) => `${display(value, config.tokens.find(t => t.address === address)?.decimals ?? 6)}`;
      const pools = [['SpaceUSD cycle pool', estimate.available.spaceusd, config.spaceusd], ['SRT cycle pool', estimate.available.srt, config.srt]];
      $('cycle-pools').replaceChildren(...pools.map(([label, value, address]) => {
        const card = node('div'); card.append(node('small', label), node('strong', amount(value, address))); return card;
      }));
      const usd = estimate.perPoint.spaceusd, srt = estimate.perPoint.srt;
      const minutes = Math.ceil(estimate.remainingSeconds / 60);
      const left = minutes >= 1440 ? `${Math.floor(minutes / 1440)}d ${Math.floor(minutes % 1440 / 60)}h` : `${minutes} min`;
      $('cycle-estimate').textContent = estimate.pending ? estimate.note : usd === null ? 'Waiting for cycle points.' : `≈ ${amount(srt, config.srt)} SRT per point · ~${left} left`;
      const score = BigInt(profile?.score?.score ?? '0'), total = BigInt(estimate.currentScore ?? state.game.total_score);
      const allocation = profile?.rewardAllocation?.cycle === state.game.cycle ? profile.rewardAllocation : null;
      const brief = [];
      if (profile && total) {
        for (const [label, value, address] of [
          ['SRT share', allocation?.srt ?? (BigInt(estimate.available.srt) * score / total).toString(), config.srt],
          ['SpaceUSD net', allocation?.spaceusd ?? null, config.spaceusd],
        ]) { const item = node('div'); item.append(node('small', label), node('strong', value === null ? 'Updating…' : amount(value, address))); brief.push(item); }
        brief.push(node('small', `${display(score.toString(), 4)} / ${display(total.toString(), 4)} points · estimated`, 'share-context'));
      } else brief.push(node('small', estimate.pending ? estimate.note : profile ? 'Waiting for cycle points.' : 'Select a pilot to see estimates.', 'share-context'));
      $('cycle-your-rewards').replaceChildren(...brief);
      $('pilot-reward-estimate').textContent = profile && total ? `Your ${display(score.toString(), 4)} / ${display(total.toString(), 4)} points (${Number(score * 10000n / total) / 100}%): ${amount(allocation?.srt ?? (BigInt(estimate.available.srt) * score / total).toString(), config.srt)} SRT at the current pool balance.${allocation ? ` Estimated SpaceUSD payout: ${amount(allocation.spaceusd, config.spaceusd)} after maintenance and clan allocation.` : ' SpaceUSD allocation is updating.'} This is not yet claimable.` : 'Connect or watch a wallet to estimate its rewards.';
      $('reward-breakdown').replaceChildren(...(allocation ? [
        ['SpaceUSD member share', allocation.grossSpaceusd], ['Maintenance', allocation.maintenance], ['Leader premium', allocation.leaderPremium], ['Referral income', allocation.referral],
      ].map(([label, value]) => { const row = node('div'); row.append(node('span', label), node('strong', amount(value, config.spaceusd))); return row; }) : []));
      if (allocation?.clanId !== null && allocation) $('reward-breakdown').append(node('small', `Clan #${allocation.clanId}: ${allocation.participatingLevels} / ${allocation.clanParticipatingLevels} participating level-races. Each race uses the levels active in that race.`));
    }
    updateFleetScene($('race-fleet'), profile ?? {}, state.game.race);
    if (observedRace !== null && state.game.race > 1 && state.game.race > observedRace) pendingRace = state.game.race - 1;
    else if (state.game.race > 0 && observedRace !== null && ['boundary', 'checkpoint', 'accrue', 'budget', 'clan_premiums', 'settlement'].includes(state.game.phase) && observedRace === state.game.race && pendingRace !== state.game.race) {
      // Race ID may stay unchanged throughout settlement; deduplicate below.
      if (shownRace !== state.game.race) pendingRace = state.game.race;
    }
    observedRace = state.game.race;
    if (pendingRace === shownRace) pendingRace = null;
    if (pendingRace !== null) void results();
  } };
}
