import { node, raceNumber } from './battle-ui.mjs';
import { display } from './transactions.mjs';

const labels = { speed: 'Overdrive', acceleration: 'Afterburner', temporary: 'Warp', rocket: 'Rockets', heal: 'Repairs' };
const exact = n => Number(n).toLocaleString('en-US');
const rate = data => `${Number((100 * data.boosted / data.starts).toFixed(1))}%`;
const price = data => `${display(data.spent, 6)} SRT`;
const total = data => `${raceNumber(data.total)} boost${data.total === 1 ? '' : 's'}`;

function breakdown(data) {
  const list = node('dl', undefined, 'boost-mix');
  for (const [kind, label] of Object.entries(labels)) {
    const item = node('div'); item.dataset.kind = kind;
    item.append(node('dt', label), node('dd', exact(data[kind]))); list.append(item);
  }
  return list;
}

// Keep the popover outside rows: standings refresh even while a pilot is reading it.
let popup;
export function boostBadge(data, name, period, team = false) {
  const badge = node('button', total(data), 'boost-badge'); badge.type = 'button';
  if (data.pending) badge.append(node('span', ` +${raceNumber(data.pending)} pending`));
  badge.setAttribute('aria-label', `${name}: ${exact(data.total)} boosts, ${price(data)}. Show breakdown`);
  badge.addEventListener('click', () => {
    if (!popup) {
      popup = node('aside', undefined, 'info-card boost-popup'); popup.popover = 'auto';
      document.body.append(popup);
    }
    const close = node('button', 'Close', 'secondary'); close.type = 'button'; close.onclick = () => popup.hidePopover();
    popup.replaceChildren(node('small', period, 'eyebrow'), node('h3', name), node('strong', `${exact(data.total)} boosts · ${price(data)}`), breakdown(data));
    if (data.starts) popup.append(node('p', frequency(data, team), 'muted'));
    if (data.pending) popup.append(node('p', `${exact(data.pending)} pending`, 'muted'));
    popup.append(close); popup.showPopover();
  });
  return badge;
}
function frequency(data, team) {
  return `Boosted ${exact(data.boosted)} of ${exact(data.starts)} ${team ? 'member starts' : 'races'} · ${rate(data)}`;
}
export function lifetimeCard(data, team = false) {
  const panel = node('article', undefined, 'panel boost-lifetime');
  const head = node('div', undefined, 'section-head'); head.append(node('h2', 'Lifetime boosts'));
  panel.append(head);
  if (!data?.starts) {
    head.append(node('small', data ? 'No completed races' : 'Loading…', 'muted'));
    return panel;
  }
  head.append(node('strong', `${total(data)} · ${price(data)}`));
  const line = node('div', undefined, 'boost-frequency');
  const meter = node('progress'); meter.max = data.starts; meter.value = data.boosted;
  meter.setAttribute('aria-label', 'Share of starts with boosts');
  line.append(node('span', frequency(data, team)), meter);
  panel.append(line, breakdown(data));
  return panel;
}
export function clanActivity(data) {
  return data?.starts ? `${rate(data)} of member starts boosted · ${total(data)}` : 'No completed races';
}
