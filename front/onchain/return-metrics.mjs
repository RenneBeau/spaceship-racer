import { shipReturns } from './ship-returns.mjs';
import { display } from './transactions.mjs';
import { node } from './battle-ui.mjs';

const percent = new Intl.NumberFormat('en-US', { style: 'percent', maximumFractionDigits: 2 });
const share = new Intl.NumberFormat('en-US', { style: 'percent', maximumSignificantDigits: 4 });
let nextId = 0;
function positionTip(button, tip) {
  const rect = button.getBoundingClientRect();
  const left = Math.min(innerWidth - tip.offsetWidth - 10, Math.max(10, rect.left + rect.width / 2 - tip.offsetWidth / 2));
  const above = rect.top - tip.offsetHeight - 6;
  tip.style.left = `${left}px`;
  tip.style.top = `${above >= 10 ? above : Math.max(8, Math.min(rect.bottom + 6, innerHeight - tip.offsetHeight - 10))}px`;
}

function explain(label) {
  const button = node('button', 'i', 'return-info');
  button.type = 'button';
  button.setAttribute('aria-label', `How estimated ${label} is calculated`);
  const tip = node('span', '', 'return-tooltip');
  tip.id = `return-tip-${++nextId}`;
  tip.popover = 'manual';
  if (!tip.showPopover) tip.hidden = true;
  tip.setAttribute('role', 'tooltip');
  button.setAttribute('aria-describedby', tip.id);
  function hide() { tip.hidePopover?.(); }
  function show() {
    if (!tip.showPopover) { button.title = tip.textContent; return; }
    document.querySelectorAll('.return-tooltip:popover-open').forEach(other => { if (other !== tip) other.hidePopover(); });
    if (!tip.matches(':popover-open')) tip.showPopover();
    positionTip(button, tip);
  }
  button.addEventListener('pointerenter', event => { if (event.pointerType === 'mouse') show(); });
  button.addEventListener('pointerleave', event => { if (event.pointerType === 'mouse' && document.activeElement !== button) hide(); });
  button.addEventListener('focus', show);
  button.addEventListener('click', show);
  button.addEventListener('blur', hide);
  return [button, tip];
}
function dismissTips(event) {
  if (event.type === 'keydown' && event.key !== 'Escape') return;
  if (event.type === 'pointerdown' && event.target.closest('.return-info')) return;
  const tip = document.querySelector('.return-tooltip:popover-open');
  if (!tip) return;
  if (event.type === 'scroll' || event.type === 'resize') {
    const button = tip.previousElementSibling;
    if (button.matches(':hover, :focus')) { positionTip(button, tip); return; }
  }
  if (event.type === 'keydown') event.preventDefault();
  tip.hidePopover();
}
if ('showPopover' in HTMLElement.prototype) {
  document.addEventListener('pointerdown', dismissTips);
  document.addEventListener('keydown', dismissTips);
  document.addEventListener('scroll', dismissTips, true);
  window.addEventListener('resize', dismissTips);
}

// Keep the buttons in place when a new block updates the displayed price.
export function renderReturns(container, data, ship, owned, target, decimals, quotedPrice) {
  const estimate = shipReturns(data, ship, owned, target, quotedPrice);
  if (!estimate) { container.replaceChildren(); return; }
  const { added, total, price, yearly, pool, annualShare, poolShare, apr, roi } = estimate;
  const amount = value => `${display(value, decimals)} SpaceUSD`;
  const fraction = share.format(estimate.share);
  const basis = `${added.toLocaleString('en-US')} added speed ÷ ${total.toLocaleString('en-US')} total after purchase = ${fraction}.`;
  if (!container.childElementCount) {
    for (const label of ['APR', 'ROI']) {
      const metric = node('div', undefined, 'return-metric');
      const heading = node('span', `Est. ${label}`);
      heading.append(...explain(label));
      metric.append(heading, node('strong'));
      container.append(metric);
    }
    container.append(node('small'));
    if (!container.classList.contains('card-returns')) container.append(node('small', 'Estimates vary with fleet growth, results, clans and fees.', 'return-caveat'));
  }
  const [annual, lifetime, note] = container.children;
  annual.querySelector('strong').textContent = percent.format(apr);
  lifetime.querySelector('strong').textContent = percent.format(roi);
  annual.querySelector('.return-tooltip').textContent = `Annual percentage rate. ${basis} This gives ≈ ${amount(annualShare)} of ${amount(yearly)} per year, divided by the ${amount(price)} price. Assumes a constant reserve and speed share once racing starts. Actual payouts depend on results and fees.`;
  lifetime.querySelector('.return-tooltip').textContent = `Estimated net return if the full current pool were distributed. ${basis} The share of ${amount(pool)} is about ${amount(poolShare)}. Subtract the ${amount(price)} cost, then divide by that cost. This is a full-pool scenario, not an annual or guaranteed payout.`;
  note.textContent = container.classList.contains('card-returns')
    ? `Level ${target} · ${fraction} speed share`
    : `+${added.toLocaleString('en-US')} speed · ${fraction} share · ≈ ${amount(annualShare)}/year · ≈ ${amount(poolShare)} of full pool`;
}
