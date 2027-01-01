import './presale.css';
import { pilotGuide } from './pilot-guide.mjs';
import { display } from './transactions.mjs';

const $ = id => document.getElementById(id);
const secondsPerDay = 86400;
const number = new Intl.NumberFormat('en', { maximumFractionDigits: 2 });
const date = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' });
let countdown;
function renderClock() {
  if (!countdown) return;
  const left = Math.max(0, countdown.remaining - Math.floor((performance.now() - countdown.received) / 1000));
  const two = n => String(n).padStart(2, '0');
  $('sale-timer').textContent = left ? `${Math.floor(left / secondsPerDay)}d ${two(Math.floor(left / 3600) % 24)}:${two(Math.floor(left / 60) % 60)}:${two(left % 60)}` : 'Checking…';
}
function renderProgress({ startsAt, durationSeconds, chainTime, price, decimals, phase }) {
  const elapsed = Math.max(0, Math.min(durationSeconds, chainTime - startsAt));
  const progress = elapsed / durationSeconds;
  const discount = 50 * (1 - progress);
  const currentPrice = BigInt(price) * BigInt(durationSeconds + elapsed) / (2n * BigInt(durationSeconds));
  const label = phase === 'scheduled' ? 'At opening' : phase === 'ended' ? 'Final price' : 'Now';
  $('sale-price').textContent = `${display(currentPrice, decimals)} SpaceUSD`;
  $('sale-discount').textContent = `${number.format(discount)}%`;
  $('sale-timer-label').textContent = phase === 'scheduled' ? 'Starts in' : phase === 'ended' ? 'Presale' : 'Time left';
  countdown = phase === 'ended' ? null : { remaining: startsAt + (phase === 'scheduled' ? 0 : durationSeconds) - chainTime, received: performance.now() };
  $('sale-timer').textContent = 'Ended';
  renderClock();
  $('sale-estimate').textContent = `${label} · Day ${number.format(elapsed / secondsPerDay)} · ${number.format(discount)}% off · ${display(currentPrice, decimals)} SpaceUSD / level`;
  const x = 56 + 560 * progress;
  const y = 24 + 168 * progress;
  $('chart-marker').setAttribute('cx', x);
  $('chart-marker').setAttribute('cy', y);
  $('chart-marker-line').setAttribute('x1', x);
  $('chart-marker-line').setAttribute('x2', x);
  $('chart-marker-line').setAttribute('y1', y);
  $('chart-position').removeAttribute('visibility');
}

function hideProgress(message) {
  countdown = null;
  for (const id of ['sale-price', 'sale-discount', 'sale-timer']) $(id).textContent = '—';
  $('chart-position').setAttribute('visibility', 'hidden');
  $('sale-estimate').textContent = message;
}

async function refreshSale() {
  const status = $('sale-status');
  try {
    const response = await fetch('/api/presale', { signal: AbortSignal.timeout(8000) });
    if (!response.ok) throw new Error('Status unavailable');
    const sale = await response.json();
    const { startsAt, durationSeconds, phase, paused } = sale;
    const days = durationSeconds / secondsPerDay;
    $('day-third').textContent = `Day ${number.format(days / 3)}`;
    $('day-two-thirds').textContent = `Day ${number.format(days * 2 / 3)}`;
    $('day-end').textContent = `Day ${number.format(days)}`;
    status.dataset.phase = paused && phase === 'open' ? 'paused' : phase;
    status.textContent = { unprepared: 'Presale not configured', unscheduled: 'Presale not yet scheduled', scheduled: 'Presale scheduled', open: paused ? 'Purchases temporarily paused' : 'Presale open', ended: 'Presale ended' }[phase];
    $('timeline-dates').textContent = startsAt === null ? 'The start date has not been set on-chain.' : `${date.format(startsAt * 1000)} → ${date.format((startsAt + durationSeconds) * 1000)} UTC`;
    $('sale-intro').textContent = phase === 'ended' ? 'Compare ships or try a practice race.' : 'The launch discount drops from 50% to zero over 15 days.';
    $('checkout').textContent = phase === 'open' && !paused ? 'Buy or upgrade a ship ↗' : 'Explore the hangar ↗';
    $('sale-note').textContent = phase === 'open' && !paused ? 'Connect Keplr in the hangar to see your live quote.' : phase === 'ended' ? 'Full price applies.' : 'Presale purchases are closed.';
    if (startsAt === null) hideProgress('Waiting for the presale schedule.');
    else renderProgress(sale);
  } catch {
    hideProgress('Current discount unavailable.');
    status.dataset.phase = 'unavailable';
    status.textContent = 'Live presale status unavailable';
    $('checkout').textContent = 'Explore the hangar ↗';
    $('sale-note').textContent = 'Check back for a confirmed on-chain status.';
  }
}

const tour = pilotGuide($('presale-tour'));
tour.page('presale');
tour.ready();
void refreshSale();
function refreshIfVisible() { if (!document.hidden) void refreshSale(); }
document.addEventListener('visibilitychange', refreshIfVisible);
setInterval(refreshIfVisible, 15000);
setInterval(renderClock, 1000);
