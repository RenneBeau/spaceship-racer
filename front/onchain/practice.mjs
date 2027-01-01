import './practice.css';
import { boostBadge } from './boost-activity.mjs';
import { pilotGuide } from './pilot-guide.mjs';
import { setupInterface, showSceneAction } from './interface.mjs';
import { fleetCards } from './race-experience.mjs';
import { node, healthBar, distanceLabel, raceNumber } from './battle-ui.mjs';
import { boostInfo, formatStat } from './boost-info.mjs';
import { display } from './transactions.mjs';
import { fleetHealth } from '../../src/onchain/leaderboards.mjs';
import { boosts, maxCount, newRace, speed, weight, odds, elapsed, warp, warpLeft, cost, blocked, boost, step, parameters, healing, tickSeconds, warpSeconds } from './practice-engine.mjs';

const $ = id => document.getElementById(id);
const kinds = boosts.map(item => item.kind);
const form = $('boost-form'), count = form.elements.count, activate = form.querySelector('button');
let race = newRace(), running = false, started = false, selected = 0, number = 1;
let frame, previous, remainder = 0, lastHP, lastImpact, previewKey;
const text = (id, value) => {
  const el = $(id);
  if (el.textContent !== String(value)) el.textContent = value;
};
const fmt = n => formatStat(n, 3);
const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumSignificantDigits: 3 });
const concise = value => compact.format(Number(value) / 1000);
const srt = amount => display(amount, 6);
const points = value => `${value} practice point${value === 1 ? '' : 's'}`;
const percent = pilot => `${(odds(race, pilot) * 100).toFixed(1)}%`;
const clock = seconds => [Math.floor(seconds / 60), seconds % 60].map(n => String(n).padStart(2, '0')).join(':');
// Illustrate the launch reserve and annual accrual without querying live funds.
const reserveRelease = () => display(1_000_000_000n * 2500n * BigInt(elapsed(race)) / (31557600n * 10000n), 6);

// Assemble the same race markup as the live game, with local-only actions.
// The local practice fleet always includes a level-one tank.
document.querySelector('[data-boost="heal"]').disabled = false;
form.elements.kind.querySelector('[value="heal"]').disabled = false;
count.max = maxCount;
activate.removeAttribute('data-wallet-action');
document.querySelector('.armory .info-button').setAttribute('popovertarget', 'practice-help');
setupInterface();
const routes = { hangar: '/hangar', inventory: '/inventory', market: '/marketplace', clans: '/clans', profile: '/profile', treasury: '/treasury', activity: '/activity' };
for (const button of document.querySelectorAll('[data-tab],[data-jump]')) {
  const tab = button.dataset.tab ?? button.dataset.jump;
  button.addEventListener('click', () => {
    if (tab === 'game') document.querySelector('.race-workspace').scrollIntoView();
    else location.assign(routes[tab]);
  });
}
const guide = node('div', undefined, 'practice-callout');
const launch = node('button', 'Start race ▸');
const advice = node('span'); advice.id = 'practice-advice';
const tip = node('span'); tip.id = 'tip'; tip.setAttribute('role', 'status');
const lesson = node('strong'); lesson.id = 'lesson';
const coach = node('img'); coach.src = '/assets/ui/guide-pilot.webp'; coach.alt = ''; coach.width = 54; coach.height = 46;
guide.append(coach, lesson, tip, launch);
document.querySelector('.practice-callout').replaceWith(guide);
document.querySelectorAll('#admin, .ship-stage, .arena-shortcuts, .standings-controls, .boost-preview > small').forEach(el => el.remove());

document.querySelector('[data-console-panel="combat"] .eyebrow').textContent = 'PRACTICE COMBAT';
const rewards = document.querySelector('[data-console-panel="rewards"]');
rewards.className = 'practice-rewards';
rewards.replaceChildren(node('h2', 'Practice rewards'), node('strong'));
const result = $('race-end-dialog');
const resultLink = node('button', 'View result', 'secondary');
resultLink.hidden = true;
resultLink.addEventListener('click', () => result.showModal());
const finalScore = node('div', undefined, 'practice-result');
finalScore.hidden = true;
const winnerLabel = node('strong');
finalScore.append(winnerLabel, resultLink);
$('leaderboard-rows').before(finalScore);
result.querySelector('.finish-animation span').replaceChildren(node('img'));
result.querySelector('.finish-animation img').src = '/assets/ui/practice-racer1.webp';
result.querySelector('p.muted').textContent = 'Practice result';
const replay = node('button', 'Play again ▸'); replay.id = 'replay'; result.append(replay);
const radio = node('span'); radio.id = 'practice-radio';
$('boost-rules').replaceChildren(advice, radio);
const cards = [...document.querySelectorAll('[data-boost]')];
for (const [id, card] of cards.entries()) {
  const summary = boostInfo(kinds[id], 1, parameters, race.player, healing).summary;
  card.append(node('span', id === 2 ? `+${Number(parameters.temporary_distance).toLocaleString('en-US')} · ${clock(warpSeconds)}` : summary, 'boost-card-stat'));
  card.addEventListener('click', () => select(id));
}
function stat(label, id, value, cls) {
  const box = node('div', undefined, cls), strong = node('strong', value); strong.id = id;
  box.append(node('span', label), strong);
  return box;
}
$('race-stats').append(stat('Race', 'race-id', '#1', 'stat'), stat('Cycle', 'cycle-id', '#1', 'stat'), stat('Race time', 'time', '00:00', 'stat'), stat('Pilots', 'pilots', 5, 'stat'));
for (const [label, id] of [['SpaceUSD cycle pool', 'pool-usd'], ['SRT cycle pool', 'pool-srt']]) {
  const box = node('div'), value = node('strong'); value.id = id; box.append(node('small', label), value); $('cycle-pools').append(box);
}
$('pilot-stats').append(...[['Pilot', 'pilot-name'], ['Distance', 'pilot-distance'], ['Win odds', 'pilot-score'], ['Speed', 'pilot-speed'], ['Warp', 'pilot-warp'], ['Accel', 'pilot-acceleration']].map(([label, id]) => stat(label, id, '—')));
$('pilot-distance').tabIndex = 0; $('pilot-distance').setAttribute('role', 'button');
$('pilot-warp').previousElementSibling.id = 'warp-clock';
text('scene-pilot-name', 'You'); text('pilot-name', 'You');
function formation(pilot) {
  const player = { ...pilot, race: number };
  return fleetCards({ player, fleet: { next: player.tiers } }, number, ship => `/assets/ui/practice-${ship}1.webp`);
}
function renderStandings() {
  const sorted = [...race.pilots].sort((a, b) => Number(weight(race, b) - weight(race, a)));
  const winner = race.winner;
  finalScore.hidden = !race.finished;
  resultLink.hidden = !race.finished || typeof result.showModal !== 'function';
  winnerLabel.textContent = winner ? `Winner: ${winner.name} · +${points(winner.points)}` : 'No surviving fleets · No points awarded';
  text('leaderboard-context', winner ? `Race #${number} · Final distance ranking` : `Practice race #${number}`);
  text('leaderboard-self', race.ticks ? `Your distance rank: #${sorted.indexOf(race.player) + 1}` : 'Ready to race');
  $('leaderboard-rows').replaceChildren(...sorted.map((pilot, i) => {
    const own = pilot === race.player;
    const row = node('div', undefined, `score-row${own ? ' own' : ''}${!pilot.alive ? ' eliminated' : ''}`);
    const identity = node('div', undefined, 'score-identity');
    identity.append(node('strong', pilot.name), boostBadge(pilot.boosts, pilot.name, 'Practice race'));
    if (pilot === winner) {
      row.classList.add('practice-winner');
      identity.append(node('b', `Winner · +${pilot.points} pts`, 'winner-badge'));
    }
    const metric = node('div', undefined, 'score-metric');
    metric.append(distanceLabel(weight(race, pilot)), node('small', 'DISTANCE'), node('small', `${percent(pilot)} win odds`));
    const vitals = node('div', undefined, 'score-vitals');
    const health = fleetHealth(pilot);
    vitals.append(healthBar('Fleet HP', health.hp, health.maxHp), healthBar('Tank shield', health.combatShield, health.maxCombatShield, true), node('small', pilot.lastAction || 'Ready'));
    row.append(node('b', String(i + 1).padStart(2, '0'), 'score-rank'), identity, metric, vitals);
    return row;
  }));
  rewards.querySelector('strong').textContent = winner
    ? `Winner: ${winner.name} · +${points(winner.points)} · Your points: ${race.player.points}`
    : race.finished ? 'No surviving fleets · No points awarded' : `${reserveRelease()} SpaceUSD · ${srt(race.pool)} SRT · Winner: ${points(race.multiplier)}`;
}
function renderCombat() {
  const hits = race.impacts.slice(0, 100).map(hit => node('p', `${clock(hit.time)} · ${hit.attacker} → ${hit.target} · −${fmt(hit.shield)} shield · −${fmt(hit.hp)} HP${hit.destroyed ? ' · Disabled' : ''}`));
  $('combat-history').replaceChildren(...(hits.length ? hits : [node('p', 'No rocket hits yet.', 'muted')]));
  $('boost-feedback').replaceChildren(...race.actions.slice(0, 50).map(action => node('p', `${clock(action.time)} · ${action.message}`, 'boost-receipt')));
  const hit = race.impacts[0];
  if (hit && hit !== lastImpact && hit.target === 'You') showSceneAction('rocket', `${hit.attacker} hit you · −${fmt(hit.shield + hit.hp)} ${hit.shield ? "shield" : "HP"}`);
  lastImpact = hit;
}
function guidance() {
  if (race.winner) return ['Race finished', `${race.winner.name === 'You' ? 'You won' : race.winner.name + ' won'} the distance-weighted draw. Your chance was ${percent(race.player)}.`];
  if (race.finished) return ['Race finished', 'All fleets were disabled. No points awarded.'];
  if (!started) return ['Practice race', 'Four rivals · 1,000 practice SRT'];
  if (!running) return ['Race paused', 'Select a boost to study its effect, then resume to activate it.'];
  if (!race.player.alive) return ['Fleet disabled', 'Select Repair to revive your fleet and recover its saved distance.'];
  if (race.player.repair) return ['Repair queued', 'Your ships will be restored before the next movement step.'];
  if (race.player.rockets) return ['Rocket strike', 'Rockets resolve after movement at the end of the current window. Check Combat for hits.'];
  if (elapsed(race) < 12 && !race.uses) return ['Overdrive', 'Activate Overdrive to add 10,000 speed for the rest of the race.'];
  if (race.player.ships[1].hp < race.player.ships[1].base_hp) return ['Repair', 'Damage slows your fleet. Select Repair to see the damage-based price.'];
  if (elapsed(race) < 24) return ['Afterburner', 'Each Afterburner adds 600 speed after every six-second movement step.'];
  if (elapsed(race) < 42) return ['Rocket strike', 'Try a rocket. Rivals with more distance are more likely to be hit.'];
  return ['Warp surge', 'Each Warp adds 2,000,000 temporary distance for up to five minutes. Multiple boosts stack.'];
}
function select(id) {
  selected = id;
  form.dataset.kind = form.elements.kind.value = kinds[id];
  count.disabled = id === 4;
  if (count.disabled) count.value = 1;
  cards.forEach((card, i) => { card.classList.toggle('selected', i === id); card.setAttribute('aria-pressed', String(i === id)); });
  text('boost-title', boosts[id].name); text('boost-tip', boosts[id].tip); text('boost-effect', boosts[id].tip);
  renderControls();
}
function renderControls() {
  const item = boosts[selected], qty = count.valueAsNumber, p = race.player;
  const valid = Number.isInteger(qty) && qty >= 1 && qty <= maxCount;
  const reason = !running ? (race.finished ? 'Race finished.' : started ? 'Resume to activate boosts.' : 'Start the practice race to activate boosts.') : blocked(race, p, selected, qty);
  const key = `${selected}:${qty}:${lastHP}:${p.safe_speed}:${p.acceleration_count}:${p.balance}`;
  if (previewKey !== key) {
    previewKey = key;
    const preview = boostInfo(item.kind, valid ? qty : 1, parameters, p, healing);
    text('boost-selection', `${item.name} · ${valid ? qty : 0} selected`);
    text('boost-cost', `${valid ? srt(cost(p, selected, qty)) : '—'} SRT · ${srt(p.balance)} SRT left`);
    for (const id of ['boost-stat-grid', 'boost-calculation-stats']) {
      $(id).replaceChildren(...preview.stats.map(({ label, value }) => {
        const row = node('div'); row.append(node('dt', label), node('dd', valid ? value : '—')); return row;
      }));
    }
    text('boost-stat-note', selected === 4 ? 'Each fallen ship adds 25% to the base repair price. Practice reserves the quoted amount for one repair.' : preview.note);
  }
  text('boost-availability', reason || (selected >= 3 ? `Resolves at the next ${tickSeconds}s boundary` : selected === 2 ? `+${Number(parameters.temporary_distance).toLocaleString('en-US')} each · ${parameters.temporary_ticks} windows (${warpSeconds / 60} min) or until finish` : 'Ready'));
  $('boost-availability').classList.toggle('ready', !reason);
  const action = `Activate ${item.name}`;
  if (activate.textContent !== action) activate.textContent = action;
  activate.disabled = !!reason;
  const [title, hint] = guidance(); text('lesson', title); text('tip', hint);
  text('practice-advice', started && !race.finished ? hint : '');
  text('practice-radio', race.winner ? `Winner: ${race.winner.name} · +${points(race.winner.points)}` : race.event || '');
  const label = race.finished ? 'Play again ▸' : running ? 'Pause' : started ? 'Resume ▸' : 'Start race ▸';
  text('toggle', label); launch.textContent = label; launch.hidden = running;
  document.body.classList.toggle('flying', running);
  $('restart').disabled = !started;
  text('scene-state', race.winner ? `Winner: ${race.winner.name} · +${race.winner.points} pts` : race.finished ? 'No survivors' : running ? 'Practice in progress' : started ? 'Practice paused' : 'Practice ready');
  $('scene-state').dataset.mode = running ? 'active' : 'paused';
}
function render(force = false) {
  const p = race.player;
  text('race-id', `#${number}`); text('time', clock(elapsed(race)));
  text('race-multiplier', `×${race.multiplier}`);
  const distance = weight(race, p);
  text('pilot-distance', raceNumber(Number(distance) / 1000));
  $('pilot-distance').title = fmt(distance);
  text('pilot-score', race.ticks ? percent(p) : '—');
  text('pilot-speed', `${concise(speed(p))}/s`); $('pilot-speed').title = `${fmt(speed(p))}/s`;
  text('pilot-acceleration', `+${compact.format(p.acceleration_count * Number(parameters.acceleration))}/s²`);
  const temporary = warp(p);
  text('pilot-warp', temporary ? `+${concise(temporary)}` : '—');
  $('pilot-warp').title = p.temporary.map(t => `+${fmt(t.distance)} until ${clock((t.expires - 1) * tickSeconds)}`).join(' · ');
  text('warp-clock', temporary && !race.finished ? `Warp ${clock(warpLeft(race, p))}` : 'Warp');
  text('pool-srt', srt(race.pool)); text('pool-usd', reserveRelease());
  const healthKey = p.ships.map(ship => `${ship.hp}:${ship.shield}`).join('/');
  if (lastHP !== healthKey) { $('race-fleet').replaceChildren(...formation(p)); lastHP = healthKey; }
  if (force || race.finished || race.ticks % 5 === 0) renderStandings();
  if (force || lastImpact !== race.impacts[0]) renderCombat();
  renderControls();
}
function finish() {
  const winner = race.winner;
  if (!winner) {
    text('race-end-title', 'No surviving fleets');
    text('race-end-summary', 'No points awarded.'); $('winner-fleet').replaceChildren();
  } else {
    text('race-end-title', winner === race.player ? 'You won the practice race!' : `${winner.name} won the practice race`);
    $('race-end-summary').replaceChildren(node('h3', `${winner.name} · +${points(winner.points)}`),
      node('p', `${fmt(weight(race, winner))} distance · ${percent(winner)} chance in the final draw.`),
      node('p', `Your win odds: ${percent(race.player)}.`));
    $('winner-fleet').replaceChildren(...formation(winner));
  }
  document.querySelector('[data-console-tab=standings]').click();
  if (typeof result.showModal === 'function') result.showModal();
  else finalScore.scrollIntoView({ block: 'center' });
}
function animate(now) {
  if (!running) return;
  remainder += Math.max(0, now - previous); previous = now;
  if (remainder >= 100) {
    while (remainder >= 100 && !race.finished) { step(race); remainder -= 100; }
    if (race.finished) running = false;
    render();
    if (race.finished) finish();
  }
  if (running) frame = requestAnimationFrame(animate);
}
function toggle(reset = false) {
  cancelAnimationFrame(frame);
  if (reset || race.finished) {
    result.close?.(); race = newRace(); number++; remainder = 0; lastHP = null;
    running = false; count.value = 1; select(0);
    document.querySelector('.arena').classList.remove('action-feedback');
    document.querySelector('[data-console-tab=standings]').click();
  }
  started = true;
  running = !running;
  render(true);
  if (running) {
    previous = performance.now(); frame = requestAnimationFrame(animate);
    const workspace = document.querySelector('.race-workspace').getBoundingClientRect();
    const header = document.querySelector('.topbar').getBoundingClientRect().bottom;
    if (workspace.bottom > innerHeight || workspace.top < header) {
      window.scrollBy({ top: workspace.top - header - 4, behavior: 'instant' });
    }
  }
}
form.addEventListener('submit', event => {
  event.preventDefault();
  if (!running || activate.disabled) return;
  if (!boost(race, race.player, selected, count.valueAsNumber)) return;
  showSceneAction(kinds[selected], race.feedback);
  render(true);
});
count.addEventListener('input', renderControls);
form.elements.kind.addEventListener('change', () => select(kinds.indexOf(form.elements.kind.value)));
$('toggle').addEventListener('click', () => toggle());
launch.addEventListener('click', () => toggle());
$('restart').addEventListener('click', () => toggle(true));
replay.addEventListener('click', () => toggle(true));
$('close-race-end').addEventListener('click', () => result.close());
document.addEventListener('visibilitychange', () => { if (running && document.hidden) toggle(); });
select(0); render(true);
const tour = pilotGuide(document.querySelector('.guide-toolbar'), null, true);
tour.page('practice');
document.querySelector('.tour-reopen').addEventListener('click', () => { if (running) toggle(); }, { capture: true });
tour.ready();
