import { assets, supported, quoteSwap } from './swaps.mjs';
import { display, units } from './transactions.mjs';
import { node } from './battle-ui.mjs';
import './exchange.css';

const $ = id => document.getElementById(id);
const money = (value, symbol) => `${display(value, 6)} ${symbol}`;
const presets = [10, 100, 1000];
function explanation(error) {
  const text = error.message || String(error);
  if (/spread|minimum receive|min return|liquidity/i.test(text)) return 'The pool could not meet the protected price. Try a smaller amount or refresh.';
  if (/cannot sub|insufficient funds/i.test(text)) return 'Insufficient funds for this transaction. Check the payment balance and LUNC for gas.';
  if (/reject|denied/i.test(text)) return 'Wallet approval declined.';
  return text.slice(0, 280);
}

export function createExchange({ config, wallet, run, navigate, profile, busy }) {
  const tab = document.querySelector('[data-tab="swap"]');
  if (!supported(config)) return;
  tab.hidden = false;
  const dialog = $('refuel-dialog'), form = $('swap-form'), home = $('swap-home');
  const { from, to, quantity } = form.elements;
  const details = $('swap-details'), status = $('swap-status'), submit = $('swap-submit');
  const warning = $('swap-warning'), accept = $('swap-accept');
  const list = ['LUNC', 'SRT', 'SpaceUSD', 'cLUNC', 'cUSTC', 'UST1'];
  for (const select of [from, to]) select.replaceChildren(...list.map(s => new Option(s, s)));
  from.value = 'LUNC'; to.value = 'SRT';
  let previewed = false, quick = false, preparing = false, signing = false, generation = 0, proposal, expiry, previous, account = wallet.address;
  const balance = symbol => {
    const p = profile();
    if (!p || p.wallet !== wallet.address) return null;
    return symbol === 'LUNC' ? p.native.amount : p.balances.find(t => t.address === assets[symbol])?.balance;
  };
  function controls() {
    submit.disabled = busy() || signing || preparing || (!!proposal && !warning.hidden && !accept.checked);
    submit.textContent = signing ? 'Waiting for Keplr…' : preparing ? 'Checking route…' : !wallet.address && previewed ? 'Connect Keplr' :
      proposal ? (quick ? 'Confirm refuel in Keplr' : 'Confirm swap in Keplr') : quick ? 'Refresh refill quote' : 'Review swap';
    for (const el of form.querySelectorAll('input, select, button:not([type="submit"])')) el.disabled = signing;
    $('refuel-close').disabled = $('refuel-swap').disabled = signing;
  }
  function update() {
    if (account !== wallet.address) { account = wallet.address; dialog.close(); reset(); }
    for (const [select, id] of [[from, 'swap-balance'], [to, 'swap-owned']]) {
      const value = balance(select.value);
      $(id).textContent = value == null ? 'Connect to see balance' : `Balance: ${money(value, select.value)}`;
    }
    controls();
  }
  function reset(text = '') {
    generation++; previewed = false; clearTimeout(expiry); proposal = null; preparing = false;
    details.replaceChildren(); warning.hidden = true; accept.checked = false;
    status.textContent = text; $('swap-result').textContent = '—'; controls();
  }
  function show(quote) {
    const { steps, gross, from: src, to: dst, output, minimum, impact } = quote;
    const line = (label, value) => { details.append(node('dt', label), node('dd', value)); };
    $('swap-result').textContent = display(output, 6);
    line('Total payment', money(gross, src));
    line('Minimum received', money(minimum, dst));
    if (quote.matched) {
      line('From reserve', money(quote.matched, 'SRT'));
      if (quote.recovery) line('Market recovery', money(quote.recovery, 'SRT'));
    }
    line(quote.matched ? 'Market leg impact' : 'Price impact', `${impact.toFixed(2)}%`);
    line('Route', [src, ...steps.map(e => e.to)].join(' → '));
    line('Venues', [...new Set(steps.map(e => e.venue))].join(' · '));
    if (steps.length > 1) line('Intermediate surplus', 'Stays in your wallet');
    if (impact >= 2) {
      $('swap-risk').textContent = `High price impact: ${impact.toFixed(2)}%. I understand that this trade moves the pool price and may give me a worse rate.`;
      warning.hidden = false;
    }
  }
  async function review() {
    reset(); update();
    const id = generation, address = wallet.address;
    preparing = true; controls();
    status.textContent = 'Reading pool prices…';
    try {
      const refill = quick ? Number(form.elements.refill.value) : undefined;
      const block = await (await wallet.reader()).getBlock();
      const request = { config, query: wallet.query.bind(wallet), wallet: address, from: from.value, to: to.value,
        time: block.header.time, height: block.header.height, gross: quick ? undefined : units(quantity.value, 6), refill };
      const quote = await quoteSwap(request);
      if (id !== generation || address !== wallet.address) return;
      show(quote); previewed = true;
      if (!address) { status.textContent = 'Connect Keplr to check gas and review this trade.'; return; }
      const available = balance(quote.from);
      if (available != null && BigInt(available) < quote.gross) throw new Error(`Not enough ${quote.from}. Choose a smaller amount or another token.`);
      status.textContent = 'Simulating the full transaction…';
      let prepared, fallback = false;
      try { prepared = await wallet.prepareSwap(quote); }
      catch (error) {
        if (!quote.matched || id !== generation || address !== wallet.address) throw error;
        const ordinary = await quoteSwap({ ...request, config: { ...config, contracts: {} } });
        if (id !== generation || address !== wallet.address) return;
        details.replaceChildren(); warning.hidden = true; accept.checked = false; show(ordinary);
        prepared = await wallet.prepareSwap(ordinary); fallback = true;
      }
      if (id !== generation || address !== wallet.address) return;
      const cheaper = !fallback && prepared.quote !== quote;
      if (cheaper) {
        details.replaceChildren(); warning.hidden = true; accept.checked = false; show(prepared.quote);
      }
      details.append(node('dt', 'Gas · separate'), node('dd', money(prepared.fee.amount[0].amount, 'LUNC')));
      proposal = prepared;
      status.textContent = (fallback ? 'Matching unavailable. Review the new DEX-only quote. ' : cheaper ? 'Direct swap is better after gas. ' : 'Review the amounts before approving in Keplr. ') + 'Quote expires in 60 seconds.';
      expiry = setTimeout(() => reset('Quote expired. Refresh to see the current price.'), 60000);
    } catch (error) { if (id === generation) status.textContent = explanation(error); }
    finally { if (id === generation) { preparing = false; controls(); } }
  }
  async function confirm() {
    const selected = proposal;
    if (!selected || (!warning.hidden && !accept.checked)) return;
    clearTimeout(expiry); proposal = null; signing = true; controls();
    status.textContent = 'Review the swap and network gas in Keplr.';
    const result = await run(quick ? 'Quick Refuel' : 'Swap', () => wallet.confirmSwap(selected));
    signing = false;
    if (quick && result) { dialog.close(); return; }
    reset(result ? `Confirmed at block ${result.height}. Check your ${selected.quote.to} balance.` : explanation($('notice').textContent));
    update();
  }
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (preparing || signing || busy()) return;
    if (!wallet.address && previewed) { dialog.close(); $('connect').click(); return; }
    if (proposal) void confirm(); else void review();
  });
  accept.addEventListener('change', controls);
  quantity.addEventListener('input', () => reset());
  let lastPair = [from.value, to.value];
  for (const select of [from, to]) select.addEventListener('change', () => {
    if (from.value === to.value) [from.value, to.value] = [lastPair[1], lastPair[0]];
    lastPair = [from.value, to.value];
    reset(); update();
  });
  $('swap-reverse').addEventListener('click', () => {
    [from.value, to.value] = [to.value, from.value]; lastPair = [from.value, to.value]; quantity.value = ''; reset(); update();
  });
  for (const n of presets) {
    const label = node('label'), radio = node('input');
    radio.type = 'radio'; radio.name = 'refill'; radio.value = n; radio.checked = n === 10;
    radio.addEventListener('change', () => void review());
    label.append(radio, node('span', `${n.toLocaleString('en-US')} SRT`)); $('refuel-presets').append(label);
  }
  function refuel(boost, shortfall) {
    if (busy() || signing || dialog.open || !wallet.address || shortfall <= 0n) return;
    $('refuel-reason').textContent = `You’re ${money(shortfall, 'SRT')} short for ${boost}. After refilling, press Activate again.`;
    previous = [from.value, to.value, quantity.value]; quick = true;
    from.value = 'LUNC'; to.value = 'SRT'; quantity.required = false;
    form.elements.refill.value = '10'; form.classList.add('quick');
    $('refuel-content').append(form); dialog.showModal(); dialog.scrollTop = 0; void review();
  }
  dialog.addEventListener('cancel', event => { if (signing) event.preventDefault(); });
  dialog.addEventListener('close', () => {
    quick = false; form.classList.remove('quick'); quantity.required = true;
    [from.value, to.value, quantity.value] = previous;
    home.append(form); reset(); update();
  });
  $('refuel-close').addEventListener('click', () => dialog.close());
  $('refuel-swap').addEventListener('click', () => { dialog.close(); navigate('swap'); });
  $('swap-token').textContent = assets.SRT;
  update();
  return { update, refuel };
}
