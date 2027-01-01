import { display } from './transactions.mjs';
export const node = (tag, text, cls) => { const e = document.createElement(tag); if (text !== undefined) e.textContent = text; if (cls) e.className = cls; return e; };
export const units = value => Number(display(String(value ?? '0'), 3)).toLocaleString(undefined, { maximumFractionDigits: 1 });
export function ratio(value, maximum) { return BigInt(maximum ?? '0') > 0n ? Math.min(100, Number(BigInt(value ?? '0') * 10000n / BigInt(maximum)) / 100) : 0; }
export function healthBar(label, value, maximum, shield = false) {
  const box = node('div', undefined, shield ? 'vital-bar shield' : 'vital-bar hp');
  box.dataset.current = String(value); box.dataset.maximum = String(maximum);
  if (!shield && ratio(value, maximum) < 25) box.classList.add('critical');
  const heading = node('div', undefined, 'vital-label'); heading.append(node('span', label), node('strong', `${units(value)} / ${units(maximum)}`));
  const track = node('div', undefined, 'vital-track'), fill = node('span'); fill.style.width = `${ratio(value, maximum)}%`; track.append(fill);
  track.setAttribute('role', 'progressbar'); track.setAttribute('aria-label', label); track.setAttribute('aria-valuemin', '0'); track.setAttribute('aria-valuemax', '100'); track.setAttribute('aria-valuenow', String(ratio(value, maximum)));
  box.append(heading, track); return box;
}

const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 2 });
const decimal = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 });
export const raceNumber = value => value >= 10000 ? compact.format(value) : decimal.format(value);
export function distanceLabel(raw) {
  const exact = display(String(raw), 3);
  const label = node('strong', raceNumber(Number(exact)), 'race-distance');
  label.title = exact; label.tabIndex = 0; label.setAttribute('role', 'button');
  label.setAttribute('aria-label', `Exact distance: ${exact}`);
  return label;
}
export function enableDistanceDetail() {
  const detail = node('div', undefined, 'distance-detail');
  detail.popover = 'auto'; document.body.append(detail);
  const show = event => {
    const el = event.target.closest('.race-distance, #pilot-distance');
    if (!el?.title) return;
    detail.textContent = el.dataset.distance ? `Projected distance: ${el.dataset.distance} · ${el.title}` : `Distance · ${el.title}`;
    detail.showPopover();
  };
  document.addEventListener('click', show);
  document.addEventListener('keydown', event => {
    if ((event.key === 'Enter' || event.key === ' ') && event.target.matches('.race-distance, #pilot-distance')) {
      event.preventDefault(); show(event);
    }
  });
}
