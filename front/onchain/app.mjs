import './style.css';
import './cockpit.css';
import './game.css';
import './stakes.css';
import './expansion.css';
import './competition.css';
import './guidance.css';
import './race-experience.css';
import './interface.css';
import './scene.css';
import './deck-polish.css';
import { shipSrtImpact } from './swaps.mjs';
import { createExchange } from './exchange.mjs';
import { checkoutIssue, smallerMayWork, smallerTarget } from './checkout-check.mjs';
import { pilotGuide } from './pilot-guide.mjs';
import { setupInterface, interfaceIcon, showSceneAction } from './interface.mjs';
import { repairLock, boostInfo, formatStat } from './boost-info.mjs';
import { createRaceExperience } from './race-experience.mjs';
import { createReinvestment } from './reinvestment.mjs';
import { healingQuote } from '../../src/onchain/healing.mjs';
import { launchWait } from '../../src/onchain/race-schedule.mjs';
import { cycleLength } from '../../src/onchain/cycle-estimate.mjs';
import { rocketPrice } from './rocket-price.mjs';
import { Wallet, keeperAddress } from './wallet.mjs';
import { nativeTaxBps } from './mainnet-routes.mjs';
import { LUNC, supportsLunc } from './native-lunc.mjs';
import { renderReturns } from './return-metrics.mjs';
import { upgradeStats } from './upgrade-stats.mjs';
import { appPath, routePath, referralLink } from './paths.mjs';
import { createAlphaOnboarding } from './alpha.mjs';
import * as tx from './transactions.mjs';
import { distanceProjection, movementSpeed } from './telemetry.mjs';
import { createRecruitment } from './recruitment.mjs';
import { createSocial } from './social.mjs';
import { createCompetition } from './competition.mjs';
import { fleetHealth, protectedRace } from '../../src/onchain/leaderboards.mjs';
import { healthBar, raceNumber } from './battle-ui.mjs';

const $ = id => document.getElementById(id);
const selected = new Set();
let config, wallet, state, profile, treasury = null, referral = null, watched = '', busy = false, refreshing = false, tab = 'game';
let nftPages = { commanders: { items: [], next: null }, skins: { items: [], next: null } };
let marketPage = { items: [], next: null }, clanPage = { items: [], next: null }, activityPage = { items: [], next: null };
let inventoryKey = '', marketRequest = 0;
let exchange, recruitment, social, competition, raceExperience, reinvestment, alpha, guidePage;
let recruitmentLoaded = false;
let raceClock = null, distanceReading = null, distanceFrame = null;
let boostHistory = [], boostHistoryKey = '', lastBoostHistory = 0;
const localBoostReceipts = new Map();
let rocketQuote = null;
function renderGuidance() {
  const own = connectedProfile;
  $('guide-wallet').textContent = wallet.address ? `Connected · ${short(wallet.address)}` : 'Connect Keplr to buy ships and use boosts.';
  $('guide-connect').hidden = !!wallet.address;
  $('guide-fleet').textContent = own?.fleet.purchased ? 'Pay only for the levels you add.' : 'Choose your first ship in the Hangar.';
  const participating = own?.player?.race === state.game.race && state.game.phase !== 'boundary';
  $('guide-race').textContent = participating ? `Racing in #${state.game.race}` : own?.fleet.purchased ? `Ready for race #${Math.max(own.fleet.effective_race, state.game.race + 1)}` : 'Your fleet joins the next race automatically.';
  [...$('flight-guide').querySelectorAll('li')].forEach((item, i) => item.classList.toggle('complete', [!!wallet.address, !!own?.fleet.purchased, participating][i]));
}
function renderBoostGuide() {
  if (!state) return;
  const form = $('boost-form');
  const lock = repairLock(state, profile);
  const kind = form.elements.kind.value, countText = form.elements.count.value;
  form.dataset.kind = kind;
  const valid = /^\d+$/.test(countText) && BigInt(countText) > 0n && BigInt(countText) <= 0xffffffffn;
  const params = state.configuration.parameters;
  const protectedClans = protectedRace(state.configuration, state.game.race || 1);
  const effects = {
    speed: 'Adds speed for the rest of this race. Damage can reduce effective speed.',
    acceleration: 'Builds speed over time. Earlier activation gives it more time to contribute.',
    temporary: `Adds temporary winner-selection distance for up to ${params.temporary_ticks * params.tick_seconds} seconds, or until this race ends.`,
    rocket: protectedClans ? 'Targets rival fleets by distance. Clanmates are protected.' : 'Targets other fleets by distance, including clanmates.',
    heal: 'Restores HP and shields and revives destroyed ships.',
  };
  $('boost-effect').textContent = effects[kind];
  const fee = Number(params.boost_fee_bps) / 100;
  $('boost-rules').textContent = `${100 - fee}% prize allocation · ${fee}% service fee · Gas in LUNC`;
  const player = profile?.player;
  const participating = player?.race === state.game.race;
  const effectPlayer = participating ? profile.livePlayer ?? player : null;
  const preview = boostInfo(kind, valid ? countText : '1', params, effectPlayer, state.configuration.healing, navigator.language);
  const names = { speed: 'Overdrive', acceleration: 'Afterburner', temporary: 'Warp surge', rocket: 'Rocket strike', heal: 'Repair' };
  $('boost-selection').textContent = `${names[kind]} · ${kind === 'heal' ? 'one repair request' : valid ? `${formatStat(BigInt(countText), 0, navigator.language)} selected` : 'per-boost preview'}`;
  for (const id of ['boost-stat-grid', 'boost-calculation-stats']) clear(id, preview.stats.map(({ label, value }) => { const item = node('div'); item.append(node('dt', label), node('dd', value)); return item; }));
  $('boost-stat-note').textContent = preview.note;
  for (const card of document.querySelectorAll('[data-boost]')) {
    let summary = card.querySelector('.boost-card-stat');
    if (!summary) { summary = node('span', undefined, 'boost-card-stat'); card.append(summary); }
    const text = card.dataset.boost === 'heal' && lock ? lock : boostInfo(card.dataset.boost, 1, params, effectPlayer, state.configuration.healing, navigator.language).summary;
    if (summary.textContent !== text) summary.textContent = text;
  }
  const fighter = participating && player.ships?.[2]?.hp !== undefined && BigInt(player.ships[2].hp) > 0n;
  const key = `${state.height}:${watched}`;
  if (kind === 'rocket' && fighter && rocketQuote?.key !== key) {
    rocketQuote = { key, price: null, error: false };
    void rocketPrice((address, message) => wallet.query(address, message), config.contracts.game, watched).then(price => {
      if (rocketQuote?.key !== key) return;
      rocketQuote.price = price; updateButtons();
    }).catch(() => { if (rocketQuote?.key === key) { rocketQuote.error = true; updateButtons(); } });
  }
  const isHeal = kind === 'heal';
  const repairCard = document.querySelector('[data-boost="heal"]');
  form.elements.kind.querySelector('option[value="heal"]').disabled = !!lock;
  repairCard.disabled = !!lock;
  repairCard.title = lock || effects.heal;
  let healMaximum = null;
  if (isHeal) { try { healMaximum = tx.amount(tx.units(form.elements.heal_max.value, token(config.srt)?.decimals ?? 6)); } catch {} }
  const unit = isHeal ? healMaximum : kind === 'rocket' ? (rocketQuote?.key === key ? rocketQuote.price : null) : params.boost_price;
  const total = valid && unit !== null ? BigInt(unit) * BigInt(countText) : null;
  $('boost-cost').textContent = !valid ? 'Enter a whole quantity from 1 to 4,294,967,295.' : total !== null ? `Total: ${money(total.toString(), config.srt)}${BigInt(countText) > 1n ? ` · ${money(unit, config.srt)} each` : ''}` : !fighter ? 'Rocket price needs an active fighter.' : rocketQuote?.error ? 'Rocket quote unavailable. Retrying with fresh chain data.' : 'Checking on-chain rocket price…';
  if (isHeal) {
    const quote = participating && state.configuration.healing?.enabled ? healingQuote(player, state.configuration.healing) : null;
    $('boost-cost').textContent = quote ? `Repair estimate: ${money(quote.price, config.srt)} · spend limit: ${healMaximum ? money(healMaximum, config.srt) : 'enter an amount'}` : 'Repair estimate needs a participating fleet.';
    $('boost-effect').textContent += ' Repairs above your limit are skipped. Unused SRT is refundable.';
  }
  $('boost-calculation-effect').textContent = $('boost-effect').textContent;
  let reason = '', shortfall = 0n;
  if (!wallet.address) reason = 'Connect your wallet to activate a boost.';
  else if (watched !== wallet.address) reason = 'Switch to your wallet to boost.';
  else if (state.chainHealth?.healthy === false) reason = 'Waiting for fresh chain data.';
  else if (state.pause.paused) reason = 'The game is paused.';
  else if (state.schedule?.nextLaunchAt != null) reason = 'Boosts unlock when the race starts.';
  else if (!participating) reason = 'Boosts unlock when your fleet races.';
  else if (!player.alive && !isHeal) reason = 'Fleet destroyed. Repair or wait for the next race.';
  else if (state.game.replay_until || !['waiting', 'movement', 'combat'].includes(state.game.phase) || state.height < state.game.start_height || state.height - state.game.start_height >= params.duration_cdf.length) reason = 'Race closing · Boosts paused.';
  else if (kind === 'rocket' && !fighter) reason = 'Active fighter required.';
  else if (isHeal && lock) reason = lock;
  else if (!valid) reason = 'Choose a valid whole quantity.';
  else if (total === null) reason = 'Wait for the on-chain price before activating.';
  else {
    const balance = profile.balances.find(asset => asset.address === config.srt)?.balance;
    if (balance == null) reason = 'Waiting for your SRT balance.';
    else if (BigInt(balance) < total) {
      shortfall = total - BigInt(balance);
      reason = `You need ${money(shortfall, config.srt)} more for this boost.`;
    }
  }
  $('boost-availability').textContent = reason || 'Ready for this race.';
  $('boost-availability').classList.toggle('ready', !reason);
  if (reason && !(shortfall && exchange)) { form.querySelector('button').disabled = true; return; }
  return { name: names[kind], shortfall };
}
function renderRaceTimer() {
  const target = $('race-elapsed');
  if (!target || !raceClock) return;
  const delta = (performance.now() - raceClock.received) / 1000;
  const seconds = raceClock.countdown != null
    ? Math.max(0, Math.ceil(raceClock.countdown - delta))
    : Math.max(0, Math.floor(raceClock.elapsed + (raceClock.started ? delta : 0)));
  if (raceClock.countdown != null && !seconds) {
    target.previousElementSibling.textContent = 'Launch';
    target.textContent = 'Due';
    target.removeAttribute('title');
    $('race-stats').classList.remove('countdown');
    $('scene-state').textContent = 'Preparing next race';
    return;
  }
  const hours = Math.floor(seconds / 3600);
  target.textContent = `${hours ? `${hours}:` : ''}${String(Math.floor(seconds / 60) % 60).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
}
function renderDistance(player) {
  cancelAnimationFrame(distanceFrame);
  const target = $('pilot-distance'); if (!target) return;
  if (!player || player.race !== state.game.race) { target.removeAttribute('title'); target.removeAttribute('role'); target.removeAttribute('tabindex'); delete target.dataset.distance; target.textContent = state.game.race === 0 ? '—' : 'Joining next race'; distanceReading = null; return; }
  target.tabIndex = 0; target.setAttribute('role', 'button');
  const tickSeconds = state.configuration.parameters.tick_seconds;
  const processedTick = profile.playerTick ?? Math.max(0, state.game.tick - 1);
  const snapshotTime = Date.parse(profile.time ?? state.time);
  const raceElapsed = state.raceClockMode === 'height' ? Math.max(0, Math.min(state.configuration.parameters.duration_cdf.length, profile.height - state.game.start_height)) * tickSeconds
    : state.raceStartedAt ? Math.max(0, (snapshotTime - Date.parse(state.raceStartedAt)) / 1000) : processedTick * tickSeconds;
  const value = Number(player.distance) / 1000;
  const key = `${watched}:${player.race}`;
  const previous = distanceReading?.key === key ? distanceReading : null;
  const now = performance.now();
  const live = { pending: profile.livePending ?? [], parameters: state.configuration.parameters };
  const initial = distanceProjection({ player, processedTick, tickSeconds, raceElapsed, active: !state.game.replay_until && state.chainHealth?.healthy !== false && ['waiting', 'movement', 'combat'].includes(state.game.phase), ...live });
  distanceReading = { key, value, height: profile.height, received: previous?.height === profile.height ? previous.received : now, shown: previous?.shown ?? initial.projected, lastFrame: now };
  target.title = `${profile.preview ? 'Preview · pending final validation' : 'Live estimate · confirmed distance including warp'}: ${initial.confirmed.toLocaleString()}`;
  const animate = now => {
    const reading = distanceReading;
    if (!reading || reading.key !== key) return;
    const active = !state.game.replay_until && state.chainHealth?.healthy !== false && ['waiting', 'movement', 'combat'].includes(state.game.phase) && !state.pause.paused;
    const seconds = Math.max(0, (now - reading.received) / 1000);
    target.dataset.stale = String(seconds > 15);
    if (seconds > 15) target.title = 'Waiting for fresh chain data · visual estimate paused';
    const { projected } = distanceProjection({ player, processedTick, tickSeconds, raceElapsed, sinceSnapshot: seconds, active, ...live });
    reading.shown += (projected - reading.shown) * Math.min(1, (now - reading.lastFrame) / 180);
    reading.lastFrame = now;
    target.dataset.distance = reading.shown.toFixed(3);
    target.textContent = raceNumber(reading.shown);
    distanceFrame = requestAnimationFrame(animate);
  };
  // Text telemetry continues in reduced-motion mode too; it is not decorative
  // animation. Limit visual projection if chain snapshots stop arriving.
  distanceFrame = requestAnimationFrame(animate);
}
function renderBoostHistory() {
  const labels = { speed: 'Overdrive', acceleration: 'Afterburner', temporary: 'Warp surge', rockets: 'Rocket strike', heal: 'Repair' };
  if (!watched) { clear('boost-feedback', [node('p', 'Connect your wallet to track your boosts.', 'muted')]); return; }
  clear('boost-feedback', boostHistory.length ? boostHistory.slice(0, 6).map(entry => {
    const row = node('div', undefined, `boost-receipt ${entry.status}`);
    const kinds = Object.entries(entry.counts ?? {}).map(([kind, count]) => `${labels[kind]} ×${count}`).join(' · ');
    row.append(node('strong', kinds || money(entry.paid, config.srt)));
    const status = entry.kind === 'heal' && entry.status === 'processed' ? 'Repair settled' : { queued: 'Queued', active: 'Active now', processed: 'Processed', refundable: 'Race ended earlier · recover this SRT', recovered: 'Recovered to wallet' }[entry.status];
    row.append(node('span', `${status} · Race ${entry.race}, tick ${entry.tick}`));
    return row;
  }) : [node('p', 'No boosts this race.', 'muted')]);
}
let connectedProfile = null, purchasePreview = null, quoteVersion = 0;
const confirmedUpgrades = new Map();
function applyConfirmedUpgrades(data) {
  if (!data) return;
  for (const [key, upgrade] of confirmedUpgrades) {
    if (upgrade.wallet !== data.wallet) continue;
    if (data.fleet.next[upgrade.index] >= upgrade.level) { confirmedUpgrades.delete(key); continue; }
    data.fleet.next[upgrade.index] = upgrade.level;
    data.fleet.purchased = true;
    data.fleet.effective_race = Math.max(data.fleet.effective_race, upgrade.effectiveRace);
  }
}
const ships = ['racer', 'tank', 'fighter'];
const shipRoles = { racer: ['Speed', 'Build distance faster.'], tank: ['Defense', 'Shield your fleet from rockets.'], fighter: ['Attack', 'Fire rockets at rival fleets.'] };
function pilotKey() { return `racer.pilot.${config.chainId}.${wallet.address}`; }
function pilotIdentity() { try { return JSON.parse(localStorage.getItem(pilotKey()) ?? 'null'); } catch { return null; } }
function restorePilotIdentity() {
  if (wallet.address && connectedProfile?.nickname && !pilotIdentity()) {
    localStorage.setItem(pilotKey(), JSON.stringify({ nickname: connectedProfile.nickname, sponsor: connectedProfile.fleet.sponsor ?? '' })); renderResources();
  }
}
function pilotName(address, nickname = null) {
  let saved; try { saved = JSON.parse(localStorage.getItem(`racer.pilot.${config.chainId}.${address}`) ?? 'null')?.nickname; } catch {}
  return address === wallet.address ? saved || nickname || short(address) : nickname || saved || short(address);
}
function purchaseSponsor() {
  if (profile?.fleet.purchased) return '';
  return profile?.fleet.sponsor ?? pilotIdentity()?.sponsor ?? '';
}
function renderResources() {
  document.querySelector('.resource-dock').classList.toggle('is-empty', !connectedProfile || !wallet.address);
  $('open-profile').disabled = !wallet.address;
  const identity = wallet.address ? pilotIdentity() : null;
  $('open-profile').textContent = `◎ ${identity?.nickname || 'Pilot profile'}`;
  $('open-profile').prepend(interfaceIcon('profile'));
  $('open-profile').setAttribute('aria-label', identity?.nickname ? `Profile: ${identity.nickname}` : 'Pilot profile');
  $('open-profile').title = identity?.nickname || 'Pilot profile';
  if (!connectedProfile || !wallet.address) {
    clear('resource-header', [node('span', 'Connect your wallet to load your resources', 'resource-empty')]); return;
  }
  const resources = [...connectedProfile.balances, { symbol: 'LUNC', balance: connectedProfile.native.amount, decimals: 6 }];
  clear('resource-header', resources.map((asset, index) => {
    const item = node('div', undefined, 'resource-token');
    const raw = tx.display(asset.balance, asset.decimals);
    item.title = `${raw} ${asset.symbol}${asset.symbol === 'LUNC' ? (supportsLunc(config) ? ' · ship payments and gas' : ' · network gas') : ''}`;
    const symbol = asset.symbol === 'UST' ? 'UST1' : asset.symbol;
    item.append(node('span', symbol === 'SpaceUSD' ? '$' : symbol.slice(0, 1), 'resource-icon'), node('strong', Number(raw).toLocaleString(undefined, { maximumFractionDigits: 2 })), node('small', symbol));
    return item;
  }));
}
function openPilot(first = false) {
  if (!wallet.address) return;
  const identity = pilotIdentity(); const fleet = connectedProfile?.fleet;
  $('pilot-dialog-title').textContent = first ? 'Create your profile' : 'Your profile';
  $('pilot-form').elements.nickname.value = identity?.nickname ?? '';
  const sponsor = fleet?.sponsor || identity?.sponsor || '';
  const input = $('pilot-form').elements.sponsor;
  input.value = sponsor || new URLSearchParams(location.search).get('sponsor') || '';
  input.disabled = !!fleet?.purchased || !!sponsor;
  $('sponsor-help').textContent = fleet?.purchased ? `Sponsor registration closed after your first purchase.${fleet.sponsor ? ` Sponsor: ${short(fleet.sponsor)}` : ' No sponsor registered.'}` : sponsor ? 'Sponsor saved. This choice cannot be changed.' : 'Add a sponsor before your first purchase for 5% off. You cannot edit it after saving.';
  $('save-pilot').textContent = first ? 'Save & continue' : 'Save profile';
  $('close-profile').hidden = first;
  $('pilot-error').textContent = '';
  if (!$('pilot-dialog').open) $('pilot-dialog').showModal();
}
let returnData = null, returnVersion = 0, quotedPrice = null;
function showReturns(container, ship, target, price) {
  const owned = profile?.fleet.next[ships.indexOf(ship)] ?? 0;
  renderReturns(container, returnData, ship, owned, target, token(config.spaceusd).decimals, price);
}
function updateWorkshopReturns() {
  const { ship, tier } = $('ship-form').elements;
  showReturns($('workshop-returns'), ship.value, tier.valueAsNumber, quotedPrice);
}
function updateReturns() {
  const label = $('returns-basis');
  if (returnData) {
    const rate = tx.display(returnData.annualBps, 2);
    $('level-price').textContent = returnData.levelPrice ? money(returnData.levelPrice, config.spaceusd) : '—';
    const pool = BigInt(returnData.reserve) + BigInt(returnData.available);
    const yearly = BigInt(returnData.reserve) * BigInt(returnData.annualBps) / 10000n;
    label.replaceChildren(node('strong', 'SpaceUSD estimates'),
      node('span', `${money(yearly, config.spaceusd)}/year at ${rate}% of reserve`),
      node('span', `${money(pool, config.spaceusd)} unallocated`),
      node('span', `${returnData.totalSpeed.toLocaleString()} total base speed`),
      node('small', 'Estimates for one extra level, before referral discounts.'));
  } else { $('level-price').textContent = '—'; label.textContent = 'SpaceUSD return estimates are temporarily unavailable.'; }
  for (const card of $('fleet-cards').querySelectorAll('.card-returns')) {
    const ship = card.dataset.ship;
    showReturns(card, ship, (profile?.fleet.next[ships.indexOf(ship)] ?? 0) + 1);
  }
  updateWorkshopReturns();
  if ($('purchase-dialog').open && purchasePreview) {
    const box = $('purchase-summary').querySelector('.ship-returns');
    if (box) showReturns(box, purchasePreview.ship, Number(purchasePreview.tier), purchasePreview.quote.price);
  }
}
async function loadReturns() {
  const version = ++returnVersion;
  const data = await api('ship-returns').catch(() => null);
  if (version !== returnVersion || tab !== 'hangar') return;
  returnData = data;
  updateReturns();
}
let fleetRenderKey = '';
function renderFleet() {
  const prelaunch = state.game.race === 0;
  const health = !prelaunch && profile?.player?.race === state.game.race ? fleetHealth(profile.player) : null;
  const key = JSON.stringify({ prelaunch, wallet: profile?.wallet, fleet: profile?.fleet, equipment: profile?.equipment, progress: profile?.reinvestment, health });
  if (key === fleetRenderKey) return;
  fleetRenderKey = key;
  syncWorkshop();
  const fleet = profile?.fleet;
  const slots = ships.map((ship, i) => ({ ship, i, level: fleet?.next[i] ?? 0 }));
  $('hangar-summary').textContent = prelaunch ? 'Automatic entry in race #1.' : 'Upgrades apply next race.';
  if (prelaunch) slots.sort((a, b) => Number(!a.level) - Number(!b.level));
  clear('fleet-cards', slots.map(({ ship, i, level }) => {
    const active = fleet?.active[i] ?? 0;
    const skin = profile?.equipment[`${ship}_skin`].active?.attributes;
    const card = node('article', undefined, `card fleet-ship ${ship}${level ? ' owned' : ' unowned'}`);
    const head = node('div', undefined, 'ship-card-head'); head.append(node('span', shipRoles[ship][0]), node('b', level ? `${prelaunch ? 'OWNED · ' : ''}LVL ${level}` : fleet ? 'NOT OWNED' : 'LVL 1 PREVIEW', 'owned-level'));
    const art = node('div', undefined, 'ship-art');
    const picture = skin ? image(skin) : node('img');
    if (!skin) { picture.src = appPath(`/assets/ui/practice-${ship}1.webp`); picture.alt = title(ship); }
    art.append(picture);
    const body = node('div', undefined, 'ship-card-body'); body.append(node('h2', title(ship)), node('p', shipRoles[ship][1]));
    const vital = health?.ships[i];
    if (vital && BigInt(vital.maxHp) > 0n) {
      const bars = node('div', undefined, 'fleet-vitals'); bars.append(healthBar('HP', vital.hp, vital.maxHp), healthBar(i === 1 ? 'Combat shield' : 'Shield stat', vital.shield, vital.maxShield, true));
      body.append(bars); if (BigInt(vital.hp) === 0n) { card.classList.add('ship-destroyed'); body.append(node('small', 'Destroyed this race', 'destroyed-label')); }
      if (i !== 1 && BigInt(vital.shield) > 0n) bars.title = 'Only the tank’s shield absorbs rockets.';
    }
    const stats = upgradeStats(ship, level || 1);
    const specs = node('dl', undefined, 'ship-specs');
    const specialty = ship === 'fighter' ? 'Attack' : ship === 'tank' ? 'Shield' : 'Speed';
    const fields = ship === 'racer' ? ['Speed', 'HP'] : [specialty, 'HP', 'Speed'];
    for (const field of fields) {
      const spec = node('div'); spec.append(node('dt', field), node('dd', stats[field].toLocaleString())); specs.append(spec);
    }
    body.append(specs);
    if (!prelaunch && level > active) {
      const levels = node('div', undefined, 'ship-level-summary');
      for (const [label, value, cls] of [['Active fleet', active, 'active-level'], [`Queued · race #${fleet.effective_race}`, level, 'queued-level ship-activation']]) {
        const box = node('div', undefined, cls); box.append(node('small', label), node('strong', value ? `Level ${value}` : level ? 'Next race' : 'Not owned')); levels.append(box);
      }
      body.append(levels);
    }
    const saved = profile?.reinvestment?.progress.spaceusd[i];
    if (saved && BigInt(saved) > 0n) {
      const percent = Number(BigInt(saved) * 10000n / BigInt(profile.reinvestment.pricePerLevel)) / 100;
      const bar = node('progress'); bar.max = 100; bar.value = Math.min(percent, 100); bar.setAttribute('aria-label', `${ship} next-level progress`);
      body.append(node('small', `${percent}% saved toward level ${level + 1}`, 'level-progress-note'), bar);
    }
    if (level && prelaunch) body.append(node('small', 'Ready for race #1', 'ship-activation'));
    const actions = node('div', undefined, 'ship-upgrade-actions');
    const targets = new Set((level ? [1, 10, 100] : [1]).map(n => Math.min(1000, level + n)));
    for (const target of targets) {
      const increment = target - level;
      const action = node('button', level ? `+${target - level} level${target - level === 1 ? '' : 's'}` : `Get ${title(ship)} ↗`, increment > 1 ? 'secondary' : '');
      action.type = 'button'; action.dataset.target = target; action.dataset.ship = ship;
      if (level >= 1000) { action.textContent = 'Max level'; action.dataset.blocked = ''; }
      action.addEventListener('click', () => { selectShip(ship, target); }); actions.append(action);
    }
    if (level < 1000) {
      const estimates = node('div', undefined, 'ship-returns card-returns');
      estimates.dataset.ship = ship;
      showReturns(estimates, ship, level + 1);
      body.append(estimates);
    }
    body.append(actions); card.append(head, art, body); return card;
  }));
}
function upgradeComparison(ship, target) {
  const healing = state?.configuration.healing;
  const decimals = config.tokens.find(token => token.address === config.srt)?.decimals ?? 6;
  const current = upgradeStats(ship, profile?.fleet.next[ships.indexOf(ship)] ?? 0, healing, decimals);
  const upgraded = upgradeStats(ship, target, healing, decimals);
  const box = node('div', undefined, 'upgrade-comparison');
  if (!current || !upgraded) { box.append(node('p', 'Choose a target level from 1 to 1000.')); return box; }
  const table = node('table'); table.setAttribute('aria-label', `${title(ship)} current and upgraded base stats`);
  const head = node('tr'); for (const label of ['Base stat', 'Current owned', 'After upgrade']) head.append(node('th', label));
  const thead = node('thead'); thead.append(head); const body = node('tbody');
  for (const [label, value] of Object.entries(current)) {
    const row = node('tr'); row.append(node('th', label), node('td', value.toLocaleString()), node('td', upgraded[label].toLocaleString())); body.append(row);
  }
  table.append(thead, body); box.append(table, node('p', 'Base stats at full health, before bonuses.', 'muted'));
  if (ship === 'tank' && healing?.enabled) box.append(node('p', 'Repair example: 1,000 missing HP, no destroyed ships.', 'muted'));
  return box;
}
function luncPaymentLabel({ gross, feeBps }) {
  return `${tx.display(gross)} LUNC + gas (includes ${tx.display(feeBps, 2)}% wrap fee and 2% swap buffer)`;
}
let workshopKey = '';
function resetShipQuote() {
  quoteVersion++;
  purchasePreview = null;
  quotedPrice = null;
  updateWorkshopReturns();
  $('purchase-dialog').close();
  $('ship-upgrade-preview')?.replaceChildren();
  $('ship-quote').textContent = wallet.address ? 'Preview price to continue.' : 'Connect your wallet for a live quote.';
}
function syncWorkshop(target) {
  const { ship, tier } = $('ship-form').elements;
  const owned = profile?.fleet.next[ships.indexOf(ship.value)] ?? 0;
  const key = `${profile?.wallet}:${ship.value}:${owned}`;
  if (key === workshopKey && target === undefined) return;
  workshopKey = key;
  resetShipQuote();
  const maxed = owned >= 1000;
  tier.min = String(Math.min(owned + 1, 1000));
  tier.value = target ?? tier.min;
  tier.disabled = maxed;
  updateWorkshopReturns();
  $('workshop-title').textContent = owned ? `${title(ship.value)} · Owned level ${owned}` : `Get ${title(ship.value)}`;
  if (maxed) $('ship-quote').textContent = 'Maximum level reached. Choose another ship.';
  updateShipButtons();
}
function updateShipButtons() {
  const form = $('ship-form');
  const own = wallet?.address && profile?.wallet === wallet.address && watched === wallet.address;
  const ready = own && !form.elements.tier.disabled;
  form.classList.toggle('view-only', !own);
  $('checkout-connect').hidden = !!own;
  $('checkout-connect').disabled = busy;
  $('checkout-connect').textContent = wallet.address ? 'Switch to my wallet' : 'Connect Keplr to buy';
  for (const action of document.querySelectorAll('.ship-upgrade-actions button')) {
    const { ship, target } = action.dataset;
    if (action.hasAttribute('data-blocked')) continue;
    const owned = profile?.fleet.next[ships.indexOf(ship)] ?? 0;
    const increment = Number(target) - owned;
    const label = owned ? `+${increment} level${increment === 1 ? '' : 's'}` : `${own ? 'Get' : 'View'} ${title(ship)} ↗`;
    if (action.textContent !== label) action.textContent = label;
    action.disabled = busy;
  }
  for (const button of form.querySelectorAll('button')) button.disabled = !ready || busy || state?.pause.paused || state?.chainHealth?.healthy === false;
}
async function previewShip() {
  resetShipQuote();
  const version = quoteVersion;
  const status = $('ship-quote');
  const buyer = wallet.address;
  if (buyer && watched === buyer && profile?.wallet !== buyer) { status.textContent = 'Loading your fleet. Preview again in a moment.'; return; }
  const values = Object.fromEntries(new FormData($('ship-form')));
  const owned = profile?.fleet.next[ships.indexOf(values.ship)] ?? 0;
  if (owned >= 1000) { status.textContent = 'Maximum level reached. Choose another ship.'; return; }
  const target = Number(values.tier);
  if (!Number.isInteger(target) || target <= owned || target > 1000) {
    status.textContent = `${owned ? `You already own ${title(values.ship)} level ${owned}. ` : ''}Choose a target level from ${owned + 1} to 1000.`;
    return;
  }
  let comparison = $('ship-upgrade-preview');
  if (!comparison) { comparison = node('div'); comparison.id = 'ship-upgrade-preview'; status.after(comparison); }
  comparison.replaceChildren(upgradeComparison(values.ship, target));
  if (!buyer || watched !== buyer) {
    status.textContent = buyer ? 'Switch to your wallet for a live quote.' : 'Connect your wallet for a live quote.';
    return;
  }
  const mode = owned ? 'upgrade' : 'buy';
  status.textContent = 'Calculating your price…';
  const sponsor = purchaseSponsor();
  const current = () => version === quoteVersion && wallet.address === buyer && watched === buyer;
  async function check(level) {
    if (!current()) throw new Error('Checkout changed');
    const quote = await wallet.quoteShip(mode, values.ship, level, values.token, sponsor);
    if (!current()) throw new Error('Checkout changed');
    if (config.chainId === 'columbus-5') {
      if (!quote.native) {
        const amount = values.token === config.spaceusd ? BigInt(quote.maximum_price ?? quote.price) : (BigInt(quote.estimated_offer) * 102n + 99n) / 100n;
        const balance = profile.balances.find(t => t.address === values.token)?.balance;
        if (balance != null && amount > BigInt(balance)) throw new Error(`Insufficient balance. You need ${money(amount, values.token)}.`);
      }
      if (values.token === config.srt) {
        quote.impact = await shipSrtImpact(wallet.query.bind(wallet), (BigInt(quote.estimated_offer) * 102n + 99n) / 100n);
        if (level !== target && quote.impact > 10) throw new Error('High price impact');
      }
      if (!current()) throw new Error('Checkout changed');
      quote.checked = await wallet.checkShip(mode, values.ship, level, values.token, sponsor, quote);
    }
    return quote;
  }
  try {
    const quote = await check(target);
    if (!current()) return;
    quotedPrice = quote.price;
    updateWorkshopReturns();
    const invoice = `Invoice: ${money(quote.price, config.spaceusd)}`;
    status.textContent = quote.native ? `${invoice} · ${luncPaymentLabel(quote.native)}`
      : values.token === config.spaceusd ? invoice : `${invoice} · estimated ${money(quote.estimated_offer, values.token)}`;
    if (quote.impact != null) status.textContent += ` · ${quote.impact.toFixed(2)}% price impact${quote.impact >= 2 ? ' — consider direct SpaceUSD instead' : ''}`;
    if (quote.checked) status.textContent += ` · Simulation passed · ${tx.display(quote.checked.fee.amount[0].amount)} LUNC estimated gas`;
    purchasePreview = { ...values, buyer, mode, sponsor, quote };
    return purchasePreview;
  } catch (error) {
    if (!current()) return;
    if (/invalid ship purchase/i.test(error.message)) {
      status.textContent = 'The selected level no longer matches your fleet. Check your owned level and preview again.';
      void refresh().catch(() => {}); return;
    }
    const message = checkoutIssue(error);
    status.textContent = message;
    if (!smallerMayWork(error) || config.chainId !== 'columbus-5') return;
    const suggest = (label, action) => {
      const button = node('button', label, 'secondary'); button.type = 'button';
      button.addEventListener('click', () => { if (current()) { action(); void previewShip(); } });
      status.append(' ', button);
    };
    if (target > owned + 1) {
      status.textContent += ' Checking smaller upgrades…';
      try {
        const level = await smallerTarget(owned, target, check);
        if (!current()) return;
        status.textContent = message;
        if (level) suggest(`Preview level ${level} · simulation passed`, () => { $('ship-form').elements.tier.value = level; });
      } catch { if (!current()) return; status.textContent = `${message} Smaller levels could not be verified.`; }
    }
    if (values.token !== config.spaceusd) suggest('Preview in SpaceUSD', () => { $('ship-form').elements.token.value = config.spaceusd; });
  }
}
function selectShip(ship, target) {
  $('ship-form').elements.ship.value = ship;
  syncWorkshop(target);
  $('ship-checkout').classList.add('selected-workshop'); $('ship-checkout').scrollIntoView({ behavior: 'smooth', block: 'center' });
  void previewShip();
}
function node(tag, text, className) { const e = document.createElement(tag); if (text !== undefined) e.textContent = text; if (className) e.className = className; return e; }
function clear(id, children = []) { $(id).replaceChildren(...children); }
function short(address) { return address ? `${address.slice(0, 12)}…${address.slice(-6)}` : '—'; }
function title(value) { return String(value).replaceAll('_', ' ').replace(/^./, c => c.toUpperCase()); }
function notice(text, error = false) {
  $('notice').textContent = text; $('notice').classList.toggle('error', error);
  $('notice').dataset.quiet = String(!error && text.startsWith('Flight deck ready'));
}
async function api(path) {
  let response, data;
  try {
    response = await fetch(appPath(`/api/${path}`), { signal: AbortSignal.timeout(15000) });
    data = await response.json();
  } catch {
    throw new Error('Connection interrupted. Live game data is temporarily unavailable.');
  }
  if (response.status >= 500 || response.status === 429) throw new Error('Live game data is temporarily unavailable.');
  if (!response.ok) throw new Error(data.error ?? 'Indexer request failed');
  return data;
}
function token(address) { return config.tokens.find(t => t.address === address); }
function money(value, address) { const asset = token(address); return `${tx.display(value, asset?.decimals ?? 6)} ${asset?.symbol ?? short(address)}`; }
function button(text, fn, secondary = false) {
  const b = node('button', text, secondary ? 'secondary' : ''); b.type = 'button'; b.dataset.walletAction = '';
  b.addEventListener('click', () => run(text, fn)); return b;
}
function image(attributes) {
  const img = document.createElement('img'); const code = attributes?.code ?? '';
  img.alt = title(code || 'Spaceship');
  if (/^[a-z0-9_-]{1,64}$/.test(code)) img.src = appPath(`/assets/${attributes.kind === 'commander' ? 'commander' : 'ship'}-skins/${code}.png`);
  else img.hidden = true;
  img.addEventListener('error', () => { img.hidden = true; }); return img;
}
function tokenSelect(select) { select.replaceChildren(...config.tokens.map(t => { const option = node('option', t.symbol); option.value = t.address; return option; })); select.value = config.spaceusd; }
function updateButtons() {
  const can = !!wallet?.address && watched === wallet.address && !state?.pause.paused && state?.chainHealth?.healthy !== false && !busy;
  document.querySelectorAll('[data-wallet-action]').forEach(b => { b.disabled = !can; });
  updateShipButtons();
  if ($('accept-ship-impact') && !$('accept-ship-impact').checked) $('confirm-purchase').disabled = true;
  exchange?.update();
  updateProvideForm();
  updateKeeperForm();
  $('fuse').disabled ||= selected.size !== 5;
  if (state?.game.replay_until) $('boost-form').querySelector('button').disabled = true;
  const rarity = nftPages.commanders.items.find(item => selected.has(item.tokenId))?.extension.rarity;
  const nextRarity = { common: 'Rare', rare: 'Epic', epic: 'Legendary' }[rarity];
  $('fuse').textContent = selected.size && nextRarity ? `Fuse ${title(rarity)} (${selected.size}/5) → 1 ${nextRarity}` : 'Fuse five selected commanders';
  document.querySelectorAll('[data-blocked]').forEach(b => { b.disabled = true; });
  if (state && (state.height < state.game.start_height || state.height - state.game.start_height >= state.configuration.parameters.duration_cdf.length || !['waiting', 'movement', 'combat'].includes(state.game.phase))) $('boost-form').querySelector('button').disabled = true;
  for (const id of ['claim-rewards', 'profile-claim']) {
    if (!connectedProfile || (BigInt(connectedProfile.credit.srt) === 0n && BigInt(connectedProfile.credit.spaceusd) === 0n)) $(id).disabled = true;
  }
  $('connect').disabled = busy;
  $('disconnect').hidden = !wallet?.address;
  $('connect').textContent = wallet?.address ? short(wallet.address) : 'Connect Keplr';
  $('signer-status').textContent = wallet?.address ? `Signing wallet ${short(wallet.address)}` : 'Spectator mode';
  const operator = wallet?.address && wallet.address === state?.pause.owner;
  $('admin').hidden = !operator;
  $('pause-game').disabled = busy || !operator || !!state?.pause.paused;
  $('resume-game').disabled = busy || !operator || !state?.pause.paused;
  renderBoostGuide();
}
async function run(label, fn) {
  if (busy) return;
  busy = true; updateButtons(); notice(`Preparing ${label.toLowerCase()} — review the transaction in your wallet.`);
  try {
    const result = await fn();
    notice(`Confirmed at block ${result.height}: ${result.transactionHash}`);
    inventoryKey = ''; await refresh(true).catch(() => {});
    return result;
  } catch (error) { notice(error.message.slice(0, 500), true); return null; }
  finally { busy = false; updateButtons(); }
}
function renderState() {
  const s = state.game; const pools = state.pools;
  $('spectator-prompt').hidden = !!profile;
  $('race-fleet').classList.toggle('fleet-preview', !profile);
  const ended = (state.configuration.accounting_version ?? 0) >= 2 && (s.replay_until || !['waiting', 'movement', 'combat'].includes(s.phase));
  const elapsed = ended ? (s.replay_until || s.tick) * state.configuration.parameters.tick_seconds : state.raceElapsedSeconds ?? (state.raceStartedAt ? Math.max(0, (Date.parse(state.time) - Date.parse(state.raceStartedAt)) / 1000) : 0);
  const boundary = s.phase === 'boundary';
  const received = performance.now();
  // Use block time, corrected for transport lag. A repeated snapshot must not
  // make the countdown jump back on each poll.
  const clockNow = Date.parse(state.time) / 1000 + (state.chainHealth?.blockAgeSeconds ?? 0);
  const left = boundary && !state.pause.paused && state.chainHealth?.healthy !== false
    ? launchWait(state.schedule, clockNow) : null;
  const countdown = left !== null;
  const timerLabel = countdown ? 'Starts in' : boundary ? 'Launch' : 'Race time';
  raceClock = { race: s.race, elapsed, received, countdown: left, started: !!state.raceStartedAt && !ended && state.chainHealth?.healthy !== false };
  const target = cycleLength(s, state.configuration.parameters);
  const racing = ['snapshot', 'waiting', 'movement', 'combat'].includes(s.phase);
  const progress = Math.min(s.completed + Number(racing), target);
  const raceLabel = boundary || s.race === 0 ? ['Next race', `#${s.race + 1}`] : ['Race', `#${s.race}`];
  $('race-stats').classList.toggle('countdown', countdown);
  clear('race-stats', [raceLabel, ['Cycle', `#${s.cycle}`], [timerLabel, '00:00'], ['Pilots', String(s.participants)]]
    .map(([label, value]) => {
      const box = node('div', undefined, 'stat');
      const strong = node('strong', value);
      if (label === timerLabel) {
        if (boundary && !countdown) strong.textContent = state.pause.paused || state.chainHealth?.healthy === false || state.schedule?.awaitingFinish ? '—' : 'Due';
        else strong.id = 'race-elapsed';
        if (countdown) strong.title = `${s.race ? 'Break ends' : 'Scheduled launch'}: ${new Date(state.schedule.nextLaunchAt * 1000).toUTCString()}`;
      }
      box.append(node('span', label), strong);
      if (label === 'Cycle') box.append(node('small', `${progress} / ${target} races`));
      return box;
    }));
  renderRaceTimer();
  $('pause-banner').hidden = !state.pause.paused && state.chainHealth?.healthy !== false;
  const preview = config.chainId === 'columbus-5' && state.game.race === 0 && state.pause.paused;
  $('pause-banner').textContent = preview ? 'Mainnet preview. Purchases are closed.' : state.chainHealth?.healthy === false ? 'Chain is not producing fresh blocks. Transactions and live projections are paused.' : 'Emergency pause active. Game transactions and NFT transfers are paused.';
  const indexed = state.index.indexed_height;
  $('chain-status').textContent = `Chain block ${state.height.toLocaleString()} · indexed ${indexed.toLocaleString()}${state.index.error ? ' · history retrying' : ''}`;
  $('footer-index').textContent = `${state.index.events.toLocaleString()} public events indexed`;
  const multiplier = boundary ? 0 : Number(s.multiplier);
  $('race-multiplier').textContent = multiplier ? `×${multiplier}` : '—';
  document.querySelector('.race-stakes').classList.toggle('high-stakes', multiplier >= 25);
  $('multiplier-title').textContent = multiplier ? `Winner earns ${multiplier} cycle points` : 'Waiting for the race multiplier';
  $('race-detail').textContent = `Reserve: ${money(pools.reserve, config.spaceusd)}${state.rewardEstimate?.pending ? ` · ${state.rewardEstimate.note}` : ''}`;
  clear('credits', [node('h2', profile ? money(profile.credit.spaceusd, config.spaceusd) : '—'), node('p', profile ? money(profile.credit.srt, config.srt) : 'Watch a wallet to see claimable rewards', 'muted')]);
}
function renderProfile() {
  if (!profile) {
    clear('balances', [node('p', 'Connect or watch a wallet.', 'muted')]); clear('pilot-stats'); clear('membership'); clear('skin-jobs'); renderFleet(); return;
  }
  clear('balances', [{ symbol: 'LUNC', balance: profile.native.amount, decimals: 6 }, ...profile.balances].map(t => {
    const row = node('div'); row.append(node('span', t.symbol), node('strong', tx.display(t.balance, t.decimals))); return row;
  }));
  const player = profile.player;
  if (!$('pilot-distance')) clear('pilot-stats', [['Pilot', 'pilot-name'], ['Distance', 'pilot-distance'], ['Points', 'pilot-score'], ['Speed', 'pilot-speed'], ['Warp', 'pilot-warp'], ['Accel', 'pilot-acceleration']]
    .map(([label, id]) => { const box = node('div'); const strong = node('strong', '—'); strong.id = id; box.append(node('span', label), strong); return box; }));
  $('pilot-name').textContent = watched === wallet.address ? pilotIdentity()?.nickname || short(watched) : short(watched);
  $('pilot-score').textContent = tx.display(profile.score.score, 4);
  const activePlayer = player?.race === state.game.race ? profile.livePlayer ?? player : null;
  const concise = value => value >= 1000 ? new Intl.NumberFormat(navigator.language, { notation: 'compact', maximumFractionDigits: 1 }).format(value) : value.toLocaleString(undefined, { maximumFractionDigits: 1 });
  const speed = activePlayer ? movementSpeed(activePlayer) : null;
  const warp = activePlayer ? (activePlayer.temporary ?? []).reduce((sum, item) => sum + Number(item.distance) / 1000, 0) : null;
  $('pilot-speed').textContent = speed === null ? '—' : `${concise(speed)}/s`;
  $('pilot-speed').title = speed === null ? 'Available during a race' : `${speed.toLocaleString(undefined, { maximumFractionDigits: 3 })} distance units per second`;
  $('pilot-warp').textContent = warp === null ? '—' : `+${concise(warp)}`;
  $('pilot-warp').title = warp === null ? 'Available during a race' : `${warp.toLocaleString()} temporary distance`;
  $('pilot-acceleration').textContent = activePlayer?.acceleration_count ?? '—';
  renderDistance(player);
  const activeSkin = profile.equipment.racer_skin.active?.attributes?.code;
  const heroSrc = appPath(`/assets/ship-skins/${activeSkin && /^[a-z0-9_-]+$/.test(activeSkin) ? activeSkin : 'racer1'}.png`);
  if ($('hero-ship').getAttribute('src') !== heroSrc) $('hero-ship').src = heroSrc;
  renderFleet();
  clear('equipment', Object.entries(profile.equipment).map(([slot, position]) => {
    const card = node('div', undefined, 'card'); card.append(node('h3', title(slot)));
    if (position.active) card.append(image(position.active.attributes), node('p', title(position.active.attributes.code)));
    else card.append(node('p', 'Empty', 'muted'));
    if (position.pending) card.append(node('p', 'Change queued for race boundary', 'badge'));
    if (position.active && !position.pending) card.append(button('Queue unbind', () => wallet.execute([tx.instruction(config.contracts.equipment, { unbind: { slot } })], 'unbind NFT'), true));
    return card;
  }));
  clear('skin-jobs', ['racer', 'tank', 'fighter'].map(ship => {
    const status = profile.skins[ship]; const box = node('div', undefined, 'job');
    box.append(node('strong', `${title(ship)} · ${status.available} available / ${status.earned} earned`));
    const actions = node('div', undefined, 'actions');
    const request = button('Request earned skin', () => wallet.execute([tx.instruction(config.contracts.skins, { request: { ship } })], 'request skin'));
    if (!status.available || !status.eligible_codes.length || status.progress.pending) request.dataset.blocked = '';
    actions.append(request);
    if (status.progress.pending) actions.append(node('span', 'Automatic delivery in progress…', 'badge'));
    box.append(actions); return box;
  }));
  const m = profile.membership;
  clear('membership', [node('h2', m.active ? `Clan #${m.active}` : 'Solo pilot')]);
  if (m.active !== m.next) $('membership').append(node('p', `Cycle ${m.effective_cycle}: ${m.next ? `Clan #${m.next}` : 'Solo'}${m.forced ? ' · forced change' : ''}`, 'muted'));
}
function renderReferrals() {
  if (!referral) { clear('referral', [node('p', 'Watch a wallet to see its referral link and earnings.', 'muted')]); return; }
  const link = referralLink(referral.sponsor);
  const boxes = [['Sponsor wallet', short(referral.sponsor)], ['Referred pilots', String(referral.referred.length)], ['Sponsor earnings', money(referral.earnings, config.spaceusd)]]
    .map(([label, value]) => { const box = node('div'); box.append(node('span', label), node('strong', value)); return box; });
  const row = node('div', undefined, 'watch'); const input = document.createElement('input'); input.value = link; input.readOnly = true; input.setAttribute('aria-label', 'Referral link');
  const copy = node('button', 'Copy link', 'secondary'); copy.type = 'button'; copy.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(link); copy.textContent = 'Copied'; } catch { input.select(); document.execCommand?.('copy'); }
  });
  row.append(input, copy); clear('referral', [...boxes, row]);
}
function addressRow([address, label]) {
  const row = node('div', undefined, 'address-row');
  const code = node('code', address);
  const copy = node('button', 'Copy', 'secondary');
  copy.type = 'button';
  copy.setAttribute('aria-label', `Copy ${label} address`);
  copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(address);
      copy.textContent = 'Copied';
      setTimeout(() => { copy.textContent = 'Copy'; }, 2000);
    } catch { window.prompt(`Copy ${label} address`, address); }
  });
  row.append(node('strong', label), code, copy);
  return row;
}
let addressKey = '';
function renderContractAddresses() {
  const c = config.contracts;
  const pool = treasury.config.reward_pool ?? treasury.backingRewardPool ?? treasury.rewardPool;
  const addresses = new Map();
  function add(address, label) {
    if (!address) return;
    const existing = addresses.get(address);
    addresses.set(address, existing ? `${existing} / ${label}` : label);
  }
  add(pool, 'Reward pool · funding address');
  add(treasury.treasury, 'Capital treasury');
  add(treasury.collapsar, 'Colapsar · capital wallet');
  if (treasury.rewardPool !== pool) add(treasury.rewardPool, 'Rewards gateway');
  if (c.payments !== pool) add(c.payments, 'Payments');
  if (c.reinvestment !== pool) add(c.reinvestment, 'Reinvestment');
  const primaryCount = addresses.size;
  for (const asset of config.tokens) add(asset.address, asset.symbol);
  const labels = { game: 'Race engine', fleet: 'Fleet', equipment: 'Equipment', clans: 'Clans', marketplace: 'Marketplace',
    recruitment: 'Recruitment and fusion', skins: 'Milestone skins', skinCollection: 'Ship skin collection',
    commanderCollection: 'Commander collection', randomness: 'Randomness adapter', pause: 'Pause controller' };
  for (const [role, label] of Object.entries(labels)) add(c[role], label);
  add(state.configuration.tick_verifier, 'Tick verifier');
  add(state.configuration.pending_tick_verifier, 'Tick verifier · pending');
  add(treasury.config.router, 'Swap router');
  add(c.liquidityEngine, 'SRT Liquidity Engine');
  const rows = [...addresses];
  // Keep selection, focus and clipboard feedback intact during background refreshes.
  const key = JSON.stringify(rows);
  if (addressKey === key) return;
  addressKey = key;
  clear('treasury-addresses', rows.slice(0, primaryCount).map(addressRow));
  clear('contract-directory', rows.slice(primaryCount).map(addressRow));
}
function provideFeedback(message, error = false) {
  $('provide-feedback').textContent = message;
  $('provide-feedback').classList.toggle('error', error);
}
function updateProvideForm() {
  const form = $('provide-form');
  if (form.dataset.wallet !== wallet.address) {
    form.dataset.wallet = wallet.address;
    form.reset();
    provideFeedback('');
  }
  const asset = connectedProfile?.balances.find(t => t.address === config.spaceusd);
  let reason = '';
  if (!wallet.address) reason = 'Connect Keplr to provide SpaceUSD.';
  else if (watched !== wallet.address) reason = 'Select My wallet in the pilot scanner to provide SpaceUSD.';
  else if (!treasury || !state || connectedProfile?.wallet !== wallet.address || !asset) reason = 'Loading wallet and reward pool…';
  else if (state.pause.paused || treasury.rewards.paused) reason = 'Reward funding is paused.';
  else if (!state.chainHealth?.healthy) reason = 'Waiting for fresh chain data.';
  else if (treasury.config.reward_pool !== (config.contracts.backingRewards ?? config.contracts.rewards)) reason = 'Reward pool address unavailable.';
  $('provide-balance').textContent = reason || `Wallet balance: ${money(asset.balance, config.spaceusd)}`;
  form.elements.amount.disabled = busy || !!reason;
  $('provide-spaceusd').disabled = busy || !!reason;
}
async function provideSpaceUSD(event) {
  event.preventDefault();
  if (busy || $('provide-spaceusd').disabled) return;
  const input = $('provide-form').elements.amount;
  const value = input.value.trim();
  const sender = wallet.address;
  const asset = connectedProfile.balances.find(t => t.address === config.spaceusd);
  let units;
  try { units = tx.units(value, asset.decimals); }
  catch (error) { provideFeedback(error.message, true); return; }
  if (units === '0') { provideFeedback('Enter an amount greater than zero.', true); return; }
  if (BigInt(units) > BigInt(asset.balance)) { provideFeedback('The amount exceeds your SpaceUSD balance.', true); return; }
  const amount = money(units, config.spaceusd);
  provideFeedback(`Review your ${amount} contribution in Keplr.`);
  const result = await run('reward pool funding', () => wallet.provideSpaceUSD(value));
  if (sender !== wallet.address) return;
  if (!result) { provideFeedback($('notice').textContent, true); return; }
  input.value = '';
  provideFeedback(`${amount} provided to the reward pool. Confirmed at block ${result.height}.`);
}
function luncText(amount) {
  const [whole, fraction] = tx.display(amount).split('.');
  return `${BigInt(whole).toLocaleString('en-US')}${fraction ? `.${fraction}` : ''} LUNC`;
}
function keeperFeedback(text, error = false) {
  $('keeper-feedback').textContent = text;
  $('keeper-feedback').classList.toggle('error', error);
}
function updateKeeperForm() {
  if (config.chainId !== 'columbus-5' || !config.contracts.liquidityEngine) return;
  const form = $('keeper-form'), input = form.elements.amount;
  if (form.dataset.wallet !== wallet.address) {
    form.dataset.wallet = wallet.address;
    form.reset(); keeperFeedback('');
  }
  let reason = '';
  if (treasury?.liquidity?.config.keeper !== keeperAddress) reason = 'Keeper status unavailable.';
  else if (!wallet.address) reason = 'Connect Keplr to send LUNC.';
  else if (watched !== wallet.address) reason = 'Select My wallet in the pilot scanner.';
  else if (connectedProfile?.wallet !== wallet.address || !connectedProfile.native) reason = 'Loading wallet…';
  else if (state?.pause.paused) reason = 'Game is paused.';
  else if (!state?.chainHealth?.healthy) reason = 'Waiting for fresh chain data.';
  input.disabled = busy || !!reason;
  $('keeper-wallet-balance').textContent = reason || `Your balance: ${luncText(connectedProfile.native.amount)}`;
  let valid = false, hint = '';
  if (!reason && input.value.trim()) {
    try {
      const gross = BigInt(tx.units(input.value, 6));
      const net = gross - gross * BigInt(nativeTaxBps) / 10000n;
      if (!gross) hint = 'Enter an amount greater than zero.';
      else if (gross >= BigInt(connectedProfile.native.amount)) hint = 'Leave enough LUNC for gas.';
      else {
        valid = true;
        hint = `Keeper receives ≈ ${luncText(net)} after ${nativeTaxBps / 100}% tax. Gas is separate.`;
      }
    } catch (error) { hint = error.message; }
  }
  $('keeper-net').textContent = hint;
  $('keeper-net').classList.toggle('error', !!hint && !valid);
  $('send-keeper').disabled = busy || !valid;
}
function renderKeeper() {
  if (config.chainId !== 'columbus-5' || !config.contracts.liquidityEngine) return;
  $('keeper-funding').hidden = false;
  if (!$('keeper-recipient').childElementCount) $('keeper-recipient').append(addressRow([keeperAddress, 'Recipient']));
  const engine = treasury.liquidity;
  const verified = engine?.config.keeper === keeperAddress;
  $('keeper-held').textContent = verified ? luncText(engine.keeper_balance) : '—';
  $('keeper-target').textContent = verified ? luncText(engine.config.keeper_target) : '—';
  $('keeper-pending').textContent = verified ? luncText(engine.state.keeper_lunc) : '—';
  updateKeeperForm();
}
async function fundKeeper(event) {
  event.preventDefault();
  updateKeeperForm();
  if ($('send-keeper').disabled) return;
  const input = $('keeper-form').elements.amount;
  const value = input.value.trim(), sender = wallet.address;
  const amount = luncText(tx.units(value, 6));
  keeperFeedback(`Review ${amount} to the keeper in Keplr.`);
  const result = await run('keeper funding', () => wallet.fundKeeper(value));
  if (sender !== wallet.address) return;
  if (!result) { keeperFeedback($('notice').textContent, true); return; }
  input.value = ''; updateKeeperForm();
  keeperFeedback(`${amount} sent · Confirmed at block ${result.height}.`);
}
function renderTreasury() {
  updateProvideForm();
  if (!treasury) { clear('treasury-summary', [node('p', 'Loading treasury…', 'muted')]); clear('treasury-balances'); return; }
  const spaceusd = treasury.balances.find(t => t.address === config.spaceusd);
  clear('treasury-summary', [
    ['Treasury balance', money(spaceusd.treasury, config.spaceusd)],
    ['Reward reserve', money(treasury.rewards.reserve, config.spaceusd)],
    ['Available SRT rewards', money(treasury.rewards.available.srt, config.srt)],
  ]
    .map(([label, value]) => { const box = node('div'); box.append(node('span', label), node('strong', value)); return box; }));
  renderContractAddresses();
  renderKeeper();
  if (config.contracts.liquidityEngine) {
    let panel = $('liquidity-summary');
    if (!panel) {
      panel = node('article', undefined, 'panel'); panel.id = 'liquidity-summary';
      $('treasury-balances').closest('article').after(panel);
    }
    const engine = treasury.liquidity;
    const heading = node('h2', 'SRT Liquidity Engine');
    if (!engine) panel.replaceChildren(heading, node('p', 'Liquidity status unavailable.'));
    else {
      const { state: s, available, shares, spot } = engine;
      const summary = node('div', undefined, 'balance-list');
      const row = (label, amount, unit) => {
        const line = node('div'); line.append(node('span', label), node('strong', `${tx.display(amount)} ${unit}`)); summary.append(line);
      };
      row('Available to match', available, 'SRT'); row('Total matched', s.matched, 'SRT');
      row('Pending liquidity', s.lp_srt, 'SRT'); row('Pending liquidity', s.lp_lunc, 'LUNC');
      row('Protocol shares', shares, 'LP');
      row('Pool price', spot, 'LUNC/SRT'); row('Recovery threshold', s.history.reference, 'LUNC/SRT');
      if (s.history.last_match) row('Last matched pool price', s.history.last_match, 'LUNC/SRT');
      panel.replaceChildren(heading, node('p', s.paused ? 'Matching paused' : '55–75% of eligible demand · subject to reserve and price checks'), summary);
    }
  }
  clear('treasury-balances', treasury.balances.map((asset, i) => {
    const row = node('div'); const route = treasury.routes[i]?.route;
    row.append(node('span', asset.symbol), node('strong', `${tx.display(asset.treasury, asset.decimals)} treasury · ${tx.display(asset.rewardPool, asset.decimals)} pool + gateway`));
    if (route) row.append(node('small', route.map(a => token(a)?.symbol ?? a).join(' → '), 'muted'));
    return row;
  }));
}
function renderInventory() {
  const key = JSON.stringify({ watched, commanders: nftPages.commanders.items, skins: nftPages.skins.items });
  if (key === inventoryKey) return;
  inventoryKey = key;
  for (const id of selected) if (!nftPages.commanders.items.some(item => item.tokenId === id)) selected.delete(id);
  const selectedRarity = nftPages.commanders.items.find(item => selected.has(item.tokenId))?.extension.rarity;
  for (const role of ['commanders', 'skins']) {
    clear(role, nftPages[role].items.map(item => {
      const a = item.extension; const card = node('article', undefined, 'card');
      card.append(image(a), node('span', a.rarity, 'rarity'), node('h3', title(a.code)), node('code', item.tokenId));
      if (role === 'commanders') {
        const label = node('label', 'Select for fusion'); const check = document.createElement('input'); check.type = 'checkbox'; check.checked = selected.has(item.tokenId);
        check.disabled = !check.checked && (a.rarity === 'legendary' || selected.size >= 5 || (selectedRarity && a.rarity !== selectedRarity));
        label.title = a.rarity === 'legendary' ? 'Legendary is the highest tier.' : selectedRarity && a.rarity !== selectedRarity ? `Select only ${selectedRarity} commanders, or clear your selection to switch tiers.` : 'Five commanders of this tier fuse into one commander of the next tier.';
        check.addEventListener('change', () => {
          if (check.checked) {
            const rarity = nftPages.commanders.items.find(entry => selected.has(entry.tokenId))?.extension.rarity;
            if (a.rarity === 'legendary' || selected.size >= 5 || (rarity && a.rarity !== rarity)) { check.checked = false; return; }
            selected.add(item.tokenId);
          } else selected.delete(item.tokenId);
          inventoryKey = ''; renderInventory();
        }); label.prepend(check); card.append(label);
      }
      const actions = node('div', undefined, 'actions'); actions.append(button('Bind next race', () => wallet.bind(item.collection, item.tokenId))); card.append(actions);
      const form = node('form', undefined, 'listing-form'); const select = document.createElement('select'); tokenSelect(select);
      const input = document.createElement('input'); input.placeholder = 'Sale price'; input.inputMode = 'decimal'; input.required = true; input.setAttribute('aria-label', 'Sale price');
      const submit = node('button', 'List NFT', 'secondary'); submit.dataset.walletAction = ''; form.append(select, input, submit);
      form.addEventListener('submit', event => { event.preventDefault(); void run('List NFT', () => wallet.list(item.collection, item.tokenId, select.value, input.value)); });
      card.append(form); return card;
    }));
    if (!nftPages[role].items.length) $(role).append(node('p', role === 'commanders' ? 'No commanders yet.' : 'No skins yet.', 'muted'));
    $(`more-${role}`).hidden = !nftPages[role].next;
  }
  updateButtons();
}
function renderMyListings() {
  const own = wallet.address && connectedProfile?.wallet === wallet.address ? connectedProfile.listings : [];
  if (wallet.address && watched !== wallet.address) {
    const back = node('button', 'Return to my wallet', 'secondary'); back.type = 'button';
    back.addEventListener('click', () => $('my-wallet').click());
    clear('my-listings', [node('p', 'You are watching another pilot. Return to your wallet to trade.', 'muted'), back]);
    return;
  }
  if (!own.length) {
    const message = wallet.address ? 'You have no active listings.' : 'Connect Keplr to see and manage your listings.';
    clear('my-listings', [node('p', message, 'muted')]);
    return;
  }
  clear('my-listings', own.map(listing => {
    const row = node('div', undefined, 'job');
    row.append(node('span', `${listing.token_id} · ${money(listing.price, listing.payment_token)}`),
      button('Cancel listing', () => wallet.execute([tx.instruction(config.contracts.marketplace, { cancel: { listing_id: listing.id } })], 'cancel listing'), true));
    return row;
  }));
}
function renderMarket() {
  const empty = marketPage.items.length === 0;
  $('market-status').hidden = !empty;
  $('retry-market').hidden = true;
  $('market-message').textContent = empty ? 'No NFTs listed for sale yet' : '';
  $('market-hint').textContent = empty ? 'List an unequipped commander or skin from NFT inventory.' : '';
  clear('market', marketPage.items.map(listing => {
    const card = node('article', undefined, 'card'); card.append(image(listing.nft.extension), node('span', listing.nft.extension.rarity, 'rarity'), node('h3', title(listing.nft.extension.code)),
      node('code', listing.token_id), node('p', money(listing.price, listing.payment_token)), node('code', `Seller ${listing.seller}`));
    if (listing.seller === wallet.address) card.append(node('span', 'Your listing', 'badge'));
    else card.append(button(`Buy listing #${listing.id}`, () => wallet.buyListing(listing.id)));
    return card;
  })); $('more-market').hidden = !marketPage.next; updateButtons();
}
function renderClans() {
  social.clans(clanPage);
  const own = clanPage.items.find(clan => clan.id === profile?.membership.active && clan.leader === wallet.address && !clan.disband_at);
  $('clan-admin').hidden = !own; $('leadership-form').dataset.clanId = own?.id ?? '';
  $('more-clans').hidden = !clanPage.next; updateButtons();
}
function renderActivity() {
  clear('activity', activityPage.items.map(event => {
    const row = node('tr'); const role = Object.entries(config.contracts).find(([, addr]) => addr === event.contract)?.[0] ?? token(event.contract)?.symbol ?? 'Contract';
    const contract = node('td', title(role));
    if (event.contract) contract.append(node('code', event.contract, 'activity-contract'));
    const details = event.attributes.filter(a => ['wallet', 'winner', 'race', 'tick', 'token_id', 'listing_id', 'claim_id', 'job_id', 'amount'].includes(a.key)).map(a => `${a.key}: ${a.value}`).join(' · ');
    const raceEnded = event.attributes.some(a => a.key === 'race_ended');
    row.append(node('td', event.height), contract, node('td', raceEnded ? 'Race finished' : title(event.action)), node('td', details), node('td', short(event.tx_hash), 'mono')); return row;
  })); $('more-activity').hidden = !activityPage.next;
}
async function loadNfts(role, more = false) {
  if (!watched) { nftPages[role] = { items: [], next: null }; renderInventory(); return; }
  const result = await api(`wallet/${encodeURIComponent(watched)}/nfts?collection=${role}${more && nftPages[role].next ? `&start_after=${encodeURIComponent(nftPages[role].next)}` : ''}`);
  nftPages[role] = { items: more ? [...nftPages[role].items, ...result.items] : result.items, next: result.next }; renderInventory();
}
async function loadMarket(more = false) {
  const request = ++marketRequest;
  const pages = (marketPage.pages ?? 1) + Number(more);
  $('more-market').disabled = true;
  $('retry-market').disabled = true;
  try {
    // Refresh all visible pages together so polling never drops older listings.
    let next = null, items = [], loaded = 0;
    do {
      const page = await api(`marketplace${next ? `?start_after=${next}` : ''}`);
      if (request !== marketRequest) return;
      items.push(...page.items); next = page.next; loaded++;
    } while (next && loaded < pages);
    marketPage = { items, next, pages: loaded };
    renderMarket();
  } catch (error) {
    if (request !== marketRequest) return;
    $('market-status').hidden = false;
    $('market-message').textContent = 'Could not load marketplace listings';
    $('market-hint').textContent = error.message;
    $('retry-market').hidden = false;
    clear('market'); $('more-market').hidden = true;
  } finally {
    if (request === marketRequest) {
      $('more-market').disabled = false;
      $('retry-market').disabled = false;
    }
  }
}
async function loadClans(more = false) { const data = await api(`clans${more && clanPage.next ? `?start_after=${clanPage.next}` : ''}`); clanPage = { ...data, items: more ? [...clanPage.items, ...data.items] : data.items }; renderClans(); }
async function loadActivity(more = false) {
  const params = new URLSearchParams(); if ($('only-mine').checked && watched) params.set('wallet', watched); if (more && activityPage.next) params.set('before', activityPage.next);
  if (!$('network-activity').checked) params.set('view', 'gameplay');
  const data = await api(`activity?${params}`); activityPage = { items: more ? [...activityPage.items, ...data.items] : data.items, next: data.next }; renderActivity();
}
async function refresh(extra = false) {
  if (refreshing) return refreshing;
  refreshing = refreshView(extra);
  try { await refreshing; } finally { refreshing = false; }
}
async function refreshView(extra) {
  const [nextState, nextProfile] = await Promise.all([api('state'), watched ? api(`wallet/${encodeURIComponent(watched)}`) : null]);
  state = nextState;
  if (state.deployment && state.deployment !== config.deployment) {
    notice('The game has been upgraded. Loading the new contract addresses…'); location.reload(); return;
  }
  profile = nextProfile;
  applyConfirmedUpgrades(profile);
  connectedProfile = wallet.address ? (watched === wallet.address ? profile : await api(`wallet/${encodeURIComponent(wallet.address)}`)) : null;
  if (connectedProfile !== profile) applyConfirmedUpgrades(connectedProfile);
  renderState(); renderProfile(); renderResources(); renderGuidance();
  if (tab === 'market') renderMyListings();
  updateButtons();
  if (tab === 'hangar') void loadReturns();
  raceExperience.update(state, profile, busy);
  reinvestment.update(profile);
  alpha.update();
  recruitment.update(profile, watched);
  const historyKey = `${watched}:${state.game.race}`;
  if (boostHistoryKey !== historyKey) { boostHistory = []; lastBoostHistory = 0; boostHistoryKey = historyKey; }
  if (tab === 'game' && watched && (extra || Date.now() - lastBoostHistory > 6000)) {
    try {
      const [result, refunds] = await Promise.all([api(`wallet/${encodeURIComponent(watched)}/boosts`), api(`wallet/${encodeURIComponent(watched)}/refunds`)]);
      for (const entry of result.items) localBoostReceipts.delete(entry.txhash);
      boostHistory = [...localBoostReceipts.values()].filter(entry => entry.wallet === watched).concat(result.items);
      lastBoostHistory = Date.now();
      $('refund-count').textContent = `${refunds.boostCount} unused boost${refunds.boostCount === 1 ? '' : 's'}${BigInt(refunds.refundCredits ?? '0') > 0n ? ' + other credits' : ''}`;
      $('refund-amount').textContent = money(refunds.amount, config.srt);
    } catch { /* Telemetry must continue if optional receipt discovery fails. */ }
  }
  renderBoostHistory();
  if (!watched) { $('refund-count').textContent = '— boosts'; $('refund-amount').textContent = '— SRT'; }
  // Load only the open panel. A treasury or marketplace outage must not block checkout.
  if (tab === 'hangar' || tab === 'profile') {
    referral = watched ? await api(`wallet/${encodeURIComponent(watched)}/referrals`).catch(() => null) : null;
    renderReferrals();
  }
  if (tab === 'treasury') { treasury = await api('treasury'); renderTreasury(); }
  if (tab === 'inventory') {
    if (!recruitmentLoaded) { await recruitment.load(); recruitmentLoaded = true; recruitment.update(profile, watched); }
    await Promise.all(['commanders', 'skins'].map(role => loadNfts(role)));
  }
  if (tab === 'market') await loadMarket();
  if (tab === 'clans' || tab === 'profile') await loadClans();
  if (tab === 'activity') await loadActivity();
  await social.update(profile, connectedProfile, referral, tab);
  await competition.update(state, watched, wallet.address, tab);
}
async function setWatched(value) {
  const nextWallet = value ? tx.terra(value.trim()) : '';
  resetShipQuote();
  // A poll may still be reading the previous pilot. Finish it before switching.
  if (refreshing) await refreshing.catch(() => {});
  watched = nextWallet; $('watch-wallet').value = watched; localStorage.setItem('racer.watch', watched);
  selected.clear(); inventoryKey = ''; nftPages = { commanders: { items: [], next: null }, skins: { items: [], next: null } };
  await refresh(true);
}
function form(id, fn) { $(id).addEventListener('submit', event => { event.preventDefault(); const values = Object.fromEntries(new FormData($(id))); void run(title(id.replace('-form', '')), () => fn(values)); }); }
const routes = { game: '/game', swap: '/swap', hangar: '/hangar', inventory: '/inventory', market: '/marketplace', clans: '/clans', profile: '/profile', treasury: '/treasury', activity: '/activity' };
function navigate(section, push = true, fetch = true) {
  tab = section;
  document.body.dataset.view = section;
  guidePage.page(section);
  document.querySelectorAll('[data-tab]').forEach(t => t.classList.toggle('selected', t.dataset.tab === tab));
  document.querySelectorAll('.mobile-game-nav [data-jump]').forEach(t => t.classList.toggle('active', t.dataset.jump === tab));
  document.querySelectorAll('.tabs [data-tab]').forEach(t => { if (t.dataset.tab === tab) t.setAttribute('aria-current', 'page'); else t.removeAttribute('aria-current'); });
  const strip = document.querySelector('.tabs'), activeTab = strip.querySelector(`[data-tab="${tab}"]`);
  const stripBox = strip.getBoundingClientRect(), activeBox = activeTab.getBoundingClientRect();
  if (activeBox.left < stripBox.left) strip.scrollLeft += activeBox.left - stripBox.left - 8;
  else if (activeBox.right > stripBox.right) strip.scrollLeft += activeBox.right - stripBox.right + 8;
  document.querySelectorAll('[data-panel]').forEach(panel => { panel.hidden = panel.dataset.panel !== tab; });
  if (push) { const url = new URL(location.href); url.pathname = appPath(routes[section]); if (watched) url.searchParams.set('wallet', watched); history.pushState({}, '', url); }
  if (push) document.querySelector('.view-tools').scrollIntoView({ block: 'start', behavior: 'instant' });
  if (fetch) {
    // A previous tab's in-flight read does not include this panel's data.
    const pending = refreshing ? refreshing.catch(() => {}) : Promise.resolve();
    void pending.then(() => { if (tab === section) return refresh(true); }).catch(e => notice(e.message, true));
  }
}
async function routeLocation(initial = false) {
  const path = routePath(), clan = path.match(/^\/clans\/(\d+)$/);
  const section = clan ? 'clans' : path === '/commander-recruitment' ? 'inventory' : Object.keys(routes).find(key => routes[key] === path && (key !== 'swap' || exchange)) ?? 'game';
  navigate(section, false, !initial);
  if (clan && !initial) await social.openClan(Number(clan[1]), false);
  return clan ? Number(clan[1]) : null;
}

async function start() {
  try { config = await api('config'); }
  catch {
    notice('Connecting to the game… Retrying automatically.');
    setTimeout(() => void start().catch(error => notice(error.message, true)), 4000);
    return;
  }
  wallet = new Wallet(config);
  alpha = createAlphaOnboarding({ config, wallet, watchWallet: setWatched });
  document.querySelector('.local-profile-note').textContent = 'Your callsign goes public with your next signed game action.';
  const guideKey = `racer.guide.${config.chainId}`;
  const previewGuide = config.chainId === 'columbus-5';
  try {
    const savedGuide = localStorage.getItem(guideKey);
    $('flight-guide').hidden = previewGuide ? savedGuide !== 'open' : savedGuide === 'closed';
  } catch { $('flight-guide').hidden = previewGuide; }
  function showGuide(show) { $('flight-guide').hidden = !show; try { localStorage.setItem(guideKey, show ? 'open' : 'closed'); } catch {} }
  $('hide-flight-guide').addEventListener('click', () => showGuide(false));
  $('show-flight-guide').addEventListener('click', () => showGuide(true));
  $('guide-connect').addEventListener('click', () => $('connect').click());
  social = createSocial({ config, wallet, api, transact: run, navigate, watchWallet: setWatched, updateButtons, editPilot: () => openPilot() });
  competition = createCompetition({ config, api, pilot: pilotName, openClan: id => social.openClan(id), openPilot: async address => { await setWatched(address); navigate('profile'); } });
  raceExperience = createRaceExperience({ config, api, pilot: pilotName, isBusy: () => busy });
  reinvestment = createReinvestment({ config, wallet, transact: run, updateButtons });
  recruitment = createRecruitment({ config, wallet, api, transact: run, updateButtons, delivered: async () => {
    inventoryKey = ''; await Promise.all(['commanders', 'skins'].map(role => loadNfts(role))); await refresh(true);
  } });
  document.querySelectorAll('[data-tab]').forEach(button => button.setAttribute('aria-label', button.textContent.trim()));
  document.querySelectorAll('[data-jump]').forEach(button => button.addEventListener('click', () => {
    navigate(button.dataset.jump);
  }));
  const boostNames = { speed: 'Overdrive', acceleration: 'Afterburner', temporary: 'Warp Surge', rocket: 'Rocket Strike', heal: 'Repair' };
  const repairLimit = node('label', 'Maximum SRT to spend'), limitInput = node('input'); repairLimit.id = 'repair-limit'; repairLimit.hidden = true;
  limitInput.type = 'number'; limitInput.name = 'heal_max'; limitInput.min = '0.000001'; limitInput.step = '0.000001'; limitInput.value = '10'; limitInput.disabled = true; repairLimit.append(limitInput); $('boost-form').insertBefore(repairLimit, $('boost-form').querySelector('button'));
  setupInterface();
  exchange = createExchange({ config, wallet, run, navigate, profile: () => connectedProfile, busy: () => busy });
  guidePage = pilotGuide(document.querySelector('.guide-toolbar'), navigate, false, () => {
    const p = connectedProfile;
    const rules = {
      swap: !!exchange,
      clanProtection: state && protectedRace(state.configuration, state.game.race || 1),
      cycleRaces: state?.game.cycle_races, weekly: !!state?.schedule,
    };
    if (!p || p.wallet !== wallet.address) return rules;
    const srt = p.balances.find(t => t.address === config.srt)?.balance ?? '0';
    const slot = p.equipment.commander;
    return { ...rules, fleet: p.fleet.next, fuel: tx.display(srt), gas: tx.display(p.native.amount),
      commander: slot?.pending ? '…' : slot?.active ? title(slot.active.attributes.code) : '—', empty: !slot?.active && !slot?.pending,
      low: BigInt(srt) < BigInt(state.configuration.parameters.boost_price), pending: p.jobs?.some(j => !j.completed),
      failed: tab === 'hangar' && !!$('ship-quote').querySelector('button') };
  });
  $('boost-form').elements.count.max = String(0xffffffff);
  function selectBoost(kind) {
    if (kind === 'heal' && repairLock(state, profile)) return;
    $('boost-form').elements.kind.value = kind;
    $('boost-form').elements.count.disabled = kind === 'heal';
    $('repair-limit').hidden = kind !== 'heal'; limitInput.disabled = kind !== 'heal';
    if (kind === 'heal') $('boost-form').elements.count.value = '1';
    document.querySelectorAll('[data-boost]').forEach(button => {
      const selected = button.dataset.boost === kind;
      button.classList.toggle('selected', selected); button.setAttribute('aria-pressed', String(selected));
    });
    $('boost-form').querySelector('button').textContent = `Activate ${boostNames[kind]}`;
    updateButtons();
  }
  document.querySelectorAll('[data-boost]').forEach(button => button.addEventListener('click', () => selectBoost(button.dataset.boost)));
  $('boost-form').elements.kind.addEventListener('change', event => selectBoost(event.target.value));
  $('boost-form').elements.count.addEventListener('input', updateButtons);
  limitInput.addEventListener('input', updateButtons);
  $('network').textContent = config.alpha ? 'Alpha · test assets' : config.chainId === 'spaceship-racer-local' ? 'LocalTerra · test assets' : config.chainName;
  $('presale-link').hidden = config.chainId !== 'columbus-5';
  document.querySelectorAll('[data-token-select]').forEach(tokenSelect);
  if (supportsLunc(config)) {
    $('ship-form').elements.token.add(new Option('LUNC (auto-wrap)', LUNC), 0);
    $('ship-form').elements.token.value = config.spaceusd;
  }
  $('connect').addEventListener('click', async () => {
    try { await wallet.connect(); await setWatched(wallet.address); restorePilotIdentity(); notice(`Connected ${wallet.address}`); if (!pilotIdentity() && tab !== 'treasury' && tab !== 'swap') openPilot(true); } catch (error) { notice(error.message, true); } updateButtons();
  });
  function disconnectPilot() { wallet.disconnect(); connectedProfile = null; resetShipQuote(); $('pilot-dialog').close(); renderResources(); if (tab === 'market') renderMyListings(); updateButtons(); }
  $('disconnect').addEventListener('click', () => { disconnectPilot(); notice('Wallet disconnected. Public chain views remain available.'); });
  async function changedAccount() {
    const remembered = wallet.session(); wallet.disconnect(false);
    if (!remembered) return;
    try { await wallet.connect(remembered.provider, true); await setWatched(wallet.address); restorePilotIdentity(); if (!pilotIdentity() && tab !== 'treasury' && tab !== 'swap') openPilot(true); notice(`Connected ${wallet.address}`); }
    catch { connectedProfile = null; renderResources(); updateButtons(); notice('Unlock your wallet and reconnect to switch accounts.'); }
  }
  window.addEventListener('keplr_keystorechange', () => void changedAccount());
  $('open-profile').addEventListener('click', async () => { if (wallet.address && watched !== wallet.address) await setWatched(wallet.address); navigate('profile'); });
  $('close-profile').addEventListener('click', () => $('pilot-dialog').close());
  $('pilot-dialog').addEventListener('cancel', event => { if (!pilotIdentity()) event.preventDefault(); });
  $('pilot-form').addEventListener('submit', event => {
    event.preventDefault();
    try {
      if (!wallet.address) throw new Error('Connect your wallet first.');
      const nickname = $('pilot-form').elements.nickname.value.trim();
      if (nickname.length < 2 || nickname.length > 24) throw new Error('Choose a callsign between 2 and 24 characters.');
      const previous = pilotIdentity(); const fleet = connectedProfile?.fleet;
      const input = $('pilot-form').elements.sponsor.value.trim();
      const sponsor = fleet?.sponsor || previous?.sponsor || (!fleet?.purchased && input ? tx.terra(input) : '');
      if (sponsor === wallet.address) throw new Error('Your sponsor must be another pilot.');
      localStorage.setItem(pilotKey(), JSON.stringify({ nickname, sponsor }));
      $('ship-form').elements.sponsor.value = sponsor;
      $('pilot-dialog').close(); renderResources(); renderProfile(); updateButtons();
      notice(`Profile saved, ${nickname}.`);
      if (!fleet?.purchased) document.querySelector('[data-tab="hangar"]').click();
    } catch (error) { $('pilot-error').textContent = error.message; }
  });
  $('watch-form').addEventListener('submit', event => { event.preventDefault(); void setWatched($('watch-wallet').value).catch(e => notice(e.message, true)); });
  $('my-wallet').addEventListener('click', () => { if (wallet.address) void setWatched(wallet.address).catch(e => notice(e.message, true)); });
  document.querySelectorAll('[data-tab]').forEach(b => b.addEventListener('click', () => navigate(b.dataset.tab)));
  window.addEventListener('popstate', () => void routeLocation());
  $('claim-rewards').addEventListener('click', () => run('Claim rewards', () => wallet.claimRewards()));
  $('boost-form').addEventListener('submit', event => {
    event.preventDefault();
    if (busy || tab !== 'game' || $('boost-form').querySelector('button').disabled) return;
    const boost = renderBoostGuide();
    if (!boost) return;
    if (boost.shortfall) { exchange.refuel(boost.name, boost.shortfall); return; }
    const values = Object.fromEntries(new FormData($('boost-form')));
    void run('Boost', () => activateBoost(values));
  });
  async function activateBoost(v) {
    const buyer = wallet.address;
    const lock = repairLock(state, profile);
    if (v.kind === 'heal' && lock) throw new Error(lock);
    const result = await wallet.boost(v.kind, v.kind === 'heal' ? 1 : v.count, v.heal_max);
    const event = result.events?.find(event => event.attributes.some(a => a.key === 'action' && a.value === 'queue_block_boost'));
    if (event) {
      const attrs = Object.fromEntries(event.attributes.map(a => [a.key, a.value]));
      const receipt = { wallet: buyer, race: Number(attrs.race), tick: Number(attrs.tick), paid: attrs.paid,
        txhash: result.transactionHash, status: attrs.live_activated === 'true' ? 'active' : 'queued', counts: { [v.kind === 'rocket' ? 'rockets' : v.kind]: v.kind === 'heal' ? 1 : Number(v.count) } };
      localBoostReceipts.set(receipt.txhash, receipt);
      if (watched === buyer) { boostHistory.unshift(receipt); renderBoostHistory(); }
      showSceneAction(v.kind, `${boostNames[v.kind]} ×${receipt.counts[v.kind === 'rocket' ? 'rockets' : v.kind]} · ${receipt.status === 'active' ? 'active' : 'queued'}`);
    }
    return result;
  }
  $('keeper-form').addEventListener('submit', fundKeeper);
  $('keeper-form').elements.amount.addEventListener('input', () => { keeperFeedback(''); updateKeeperForm(); });
  $('provide-form').addEventListener('submit', provideSpaceUSD);
  $('provide-form').elements.amount.addEventListener('input', () => provideFeedback(''));
  $('checkout-connect').addEventListener('click', () => $(wallet.address ? 'my-wallet' : 'connect').click());
  $('quote-ship').addEventListener('click', () => void previewShip());
  $('ship-form').elements.tier.addEventListener('input', resetShipQuote);
  $('ship-form').addEventListener('change', event => {
    if (event.target.name === 'ship') syncWorkshop();
    void previewShip();
  });
  $('ship-form').addEventListener('submit', async event => {
    event.preventDefault(); if (busy) return;
    if (!pilotIdentity()) { openPilot(true); return; }
    const p = await previewShip(); if (!p) return;
    $('purchase-title').textContent = `${p.mode === 'buy' ? 'Get your' : 'Upgrade your'} ${title(p.ship)}`;
    const summary = [node('strong', `Level ${p.tier}`, 'purchase-level'), node('h3', money(p.quote.price, config.spaceusd))];
    const estimates = node('div', undefined, 'ship-returns');
    showReturns(estimates, p.ship, Number(p.tier), p.quote.price);
    summary.push(estimates, upgradeComparison(p.ship, Number(p.tier)));
    const shipIndex = ships.indexOf(p.ship);
    if (state.game.race === 0) summary.push(node('p', `Automatic entry in race #1.`));
    else summary.push(node('p', `Active fleet: level ${profile?.fleet.active[shipIndex] ?? 0} · owned: level ${profile?.fleet.next[shipIndex] ?? 0} → ${p.tier}. Active next race.`));
    if (p.quote.native) {
      summary.push(node('strong', luncPaymentLabel(p.quote.native)),
        node('p', `Wraps to ${tx.display(p.quote.native.net)} cLUNC. Excess SpaceUSD is refunded. Quote valid for 5 minutes.`));
    } else if (p.token !== config.spaceusd) summary.push(node('p', `Estimated payment: ${money(p.quote.estimated_offer, p.token)} · automatic 2% swap protection`));
    if (p.quote.checked && !p.quote.native) summary.push(node('p', `Wallet payment: ${money(p.quote.checked.instructions[0].msg.send.amount, p.token)}. Excess SpaceUSD returns to your wallet.`));
    if (p.quote.impact >= 2) {
      const risk = node('label', undefined, 'ship-impact');
      const accept = node('input'); accept.type = 'checkbox'; accept.id = 'accept-ship-impact';
      accept.addEventListener('change', updateButtons);
      risk.append(accept, node('span', `High price impact: ${p.quote.impact.toFixed(2)}%. I accept this SRT rate. Direct SpaceUSD avoids the swap.`));
      summary.push(risk);
    }
    if (p.quote.checked) summary.push(node('p', `Simulation passed · Estimated gas: ${tx.display(p.quote.checked.fee.amount[0].amount)} LUNC`));
    if (p.sponsor) summary.push(node('p', `First-purchase sponsor: ${short(p.sponsor)}`));
    clear('purchase-summary', summary); updateButtons(); $('purchase-dialog').showModal();
  });
  $('close-purchase').addEventListener('click', () => $('purchase-dialog').close());
  $('confirm-purchase').addEventListener('click', () => {
    const p = purchasePreview; if (!p || (p.quote.impact >= 2 && !$('accept-ship-impact')?.checked) || busy || p.buyer !== wallet.address || p.buyer !== watched) return;
    $('purchase-dialog').close();
    const buyer = wallet.address;
    void run(`${p.mode} ${p.ship}`, async () => {
      const result = await wallet.buyShip(p.mode, p.ship, p.tier, p.token, p.sponsor, 200, p.quote).catch(error => {
        throw new Error(checkoutIssue(error));
      });
      const index = ships.indexOf(p.ship);
      confirmedUpgrades.set(`${buyer}:${p.ship}`, { wallet: buyer, index, level: Number(p.tier), effectiveRace: state.game.race + 1 });
      if (profile?.wallet === buyer) {
        applyConfirmedUpgrades(profile); renderFleet(); updateButtons();
        if (state.game.race === 0) {
          raceExperience.update(state, profile, busy);
          if (tab === 'hangar') $('fleet-cards').querySelector(`.${p.ship}`).scrollIntoView({ block: 'center' });
        }
      }
      return result;
    });
  });
  $('recover-boosts').addEventListener('click', () => run('Recover all unused boosts', () => wallet.recoverBoosts()));
  $('fuse').addEventListener('click', () => run('Fuse commanders', async () => {
    const result = await wallet.fuse([...selected]); selected.clear(); recruitment.follow(result); return result;
  }));
  $('clear-fusion').addEventListener('click', () => { selected.clear(); inventoryKey = ''; renderInventory(); });
  for (const role of ['commanders', 'skins']) $(`more-${role}`).addEventListener('click', () => { void loadNfts(role, true).catch(e => notice(e.message, true)); });
  $('more-market').addEventListener('click', () => { void loadMarket(true); });
  $('retry-market').addEventListener('click', () => { void loadMarket(); });
  $('more-clans').addEventListener('click', () => { void loadClans(true).catch(e => notice(e.message, true)); });
  $('more-activity').addEventListener('click', () => { void loadActivity(true).catch(e => notice(e.message, true)); });
  $('only-mine').addEventListener('change', () => { void loadActivity().catch(e => notice(e.message, true)); });
  $('network-activity').addEventListener('change', () => { void loadActivity().catch(e => notice(e.message, true)); });
  form('create-clan', async v => {
    const result = await wallet.execute([tx.clanAction(config, 'create', v)], 'create clan');
    const event = result.events?.find(event => event.attributes.some(a => a.key === 'action' && a.value === 'queue_create_clan'));
    const id = Number(event?.attributes.find(a => a.key === 'clan_id')?.value);
    if (id) await social.openClan(id);
    return result;
  });
  for (const [id, action] of [['leave-clan', 'leave'], ['cancel-clan', 'cancel_change']]) $(id).addEventListener('click', () => run(title(action), () => wallet.execute([tx.clanAction(config, action)], action)));
  form('leadership-form', v => wallet.execute([tx.clanAction(config, v.action, { ...v, id: $('leadership-form').dataset.clanId })], 'clan leadership'));
  $('pause-game').addEventListener('click', () => run('Pause game', () => wallet.execute([tx.instruction(config.contracts.pause, { set_paused: { paused: true } })], 'pause game', true)));
  $('resume-game').addEventListener('click', () => run('Resume game', () => wallet.execute([tx.instruction(config.contracts.pause, { set_paused: { paused: false } })], 'resume game', true)));
  const params = new URLSearchParams(location.search);
  try { const saved = params.get('wallet') ?? localStorage.getItem('racer.watch'); if (saved) watched = tx.terra(saved); } catch { watched = ''; }
  if (params.get('sponsor')) { try { $('ship-form').elements.sponsor.value = tx.terra(params.get('sponsor')); } catch { /* Invalid sponsor links are ignored. */ } }
  $('watch-wallet').value = watched;
  let restored = false;
  const remembered = wallet.session();
  if (remembered && window[remembered.provider]) {
    try {
      await wallet.connect(remembered.provider, true); restored = true;
      if (!params.has('wallet')) { watched = wallet.address; $('watch-wallet').value = watched; }
    } catch { wallet.disconnect(false); }
  }
  const initialClan = await routeLocation(true);
  setInterval(renderRaceTimer, 250);
  let first = true;
  const reconnecting = 'Reconnecting to Terra Classic… Retrying automatically.';
  async function poll() {
    try {
      await refresh(first);
      if (first || $('notice').textContent === reconnecting) {
        notice(wallet.address ? `Flight deck ready. Reconnected ${wallet.address}.` : 'Flight deck ready. Connect your wallet to sign transactions.');
      }
      if (first) {
        first = false;
        if (restored && wallet.address) {
          restorePilotIdentity();
          if (!pilotIdentity() && tab !== 'treasury' && tab !== 'swap') openPilot(true);
        }
        if (initialClan && tab === 'clans') await social.openClan(initialClan, false);
        guidePage.ready();
      }
    } catch (error) {
      if (first || $('notice').dataset.quiet === 'true') notice(reconnecting);
      console.warn('Flight deck refresh failed:', error.message);
    } finally {
      setTimeout(poll, document.hidden ? 15000 : first ? 3000 : 6000);
    }
  }
  await poll();
}
void start().catch(error => notice(error.message, true));
