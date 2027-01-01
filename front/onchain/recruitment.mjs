import { appPath } from './paths.mjs';
const $ = id => document.getElementById(id);
const el = (tag, text, cls) => { const node = document.createElement(tag); if (text !== undefined) node.textContent = text; if (cls) node.className = cls; return node; };
const title = code => code.replaceAll('_', ' ').replace(/\b\w/g, c => c.toUpperCase());

function drawLabel(jobs) {
  if (jobs.length > 1 || jobs[0]?.kind.recruit?.count === 10) return 'Draw commanders';
  return jobs[0]?.kind.fusion ? 'Complete fusion' : 'Draw commander';
}

export function createRecruitment({ config, wallet, api, transact, delivered, updateButtons }) {
  const balanceLabel = el('p', 'Connect your wallet to view recruitment funds.', 'draw-balance'); balanceLabel.id = 'draw-balance';
  document.querySelector('.recruitment-copy').insertBefore(balanceLabel, document.querySelector('.draw-options'));
  for (const id of ['draw-one', 'draw-ten']) $(id).setAttribute('aria-describedby', 'draw-balance');
  const manual = config.chainId === 'columbus-5';
  const pendingBox = $('pending-draws'), finishButton = $('finish-draw');
  const pendingText = el('p'), finishAll = el('button', '', 'secondary');
  finishAll.type = 'button'; pendingBox.append(pendingText, finishAll);
  if (!manual) document.querySelector('.recruitment-copy > p').textContent = 'Pay SRT for a random commander. The local keeper completes delivery.';
  let settings, currentWallet = '', activeId = null, activeWallet = '', currentProfile = null;
  let signing = false, finishing = false, batch = [], localError = '';
  const watches = new Map(), jobs = new Map(), notified = new Set(), historyLoaded = new Set(), historyLoading = new Set();
  const ready = new Set(), awaiting = new Map();
  const key = address => `racer.pending-draws.${config.chainId}.${address}`;
  const saved = address => { try { return JSON.parse(localStorage.getItem(key(address)) ?? '[]'); } catch { return []; } };
  function remember(address, id, remove = false) {
    try { localStorage.setItem(key(address), JSON.stringify(remove ? saved(address).filter(value => value !== id) : [...new Set([...saved(address), id])])); }
    catch { /* On-chain history is authoritative when storage is disabled. */ }
  }
  const countdown = $('draw-countdown');
  let timer, deadline;
  function stopCountdown() {
    clearInterval(timer); timer = deadline = undefined;
    countdown.hidden = true;
  }
  function showCountdown(data) {
    if (!manual || !$('draw-dialog').open || activeWallet !== wallet.address) return;
    // Use chain time, not the phone's clock. Repeated reads of the same block
    // must not restart the timer. Only a confirmed chain read unlocks signing.
    const delay = data.availableAt * 1000 - Date.parse(data.time);
    if (!Number.isFinite(delay)) return;
    deadline = Math.min(deadline ?? Infinity, performance.now() + delay);
    const tick = () => {
      const seconds = Math.max(0, Math.ceil((deadline - performance.now()) / 1000));
      countdown.textContent = seconds ? `Draw ready in ~${seconds}s` : 'Waiting for the next block…';
      if (!seconds) { clearInterval(timer); timer = undefined; }
    };
    countdown.hidden = false;
    timer ??= setInterval(tick, 1000);
    tick();
  }
  $('draw-dialog').addEventListener('close', stopCountdown);
  function stage(value, message) {
    if (value !== 'randomness') stopCountdown();
    $('draw-stage').dataset.stage = value; $('draw-status').textContent = message;
    finishButton.hidden = value !== 'ready' || activeWallet !== wallet.address;
    finishButton.disabled = signing || finishing || !activeWallet || activeWallet !== wallet.address || activeWallet !== currentWallet;
    const labels = ['1 · Payment', '2 · Draw', '3 · Delivery'];
    const done = { signing: 0, error: 0, randomness: 1, ready: 1, confirming: 1, minting: 2, complete: 3 }[value];
    $('draw-stage').querySelectorAll('.draw-steps span').forEach((item, i) => {
      item.textContent = i < done ? labels[i].slice(4) : labels[i];
      item.classList.toggle('done', i < done);
    });
  }
  function record(job) {
    const k = `${job.wallet}:${job.id}`;
    if (!jobs.get(k)?.completed || job.completed) jobs.set(k, job);
    awaiting.delete(k);
    if (job.completed) ready.delete(k);
  }
  function pending(address) {
    return [...jobs.values()].filter(job => job.wallet === address && !job.completed).sort((a, b) => a.id - b.id);
  }
  function renderPending() {
    const own = !!currentWallet && currentWallet === wallet.address;
    const list = pending(currentWallet);
    const checking = manual && own && (!historyLoaded.has(currentWallet) || [...awaiting.values()].includes(currentWallet));
    const locked = manual && (checking || signing || finishing || list.length > 0);
    const balance = currentProfile?.balances.find(t => t.address === config.srt)?.balance ?? '0';
    for (const [id, count] of [['draw-one', 1], ['draw-ten', 10]]) {
      const insufficient = !settings || BigInt(balance) < BigInt(settings.pullPrice) * BigInt(count);
      if (locked || insufficient) $(id).dataset.blocked = ''; else delete $(id).dataset.blocked;
      $(id).title = locked ? 'Check pending delivery before starting another draw.' : insufficient ? 'Not enough SRT in this wallet' : 'Request a commander draw';
    }
    const available = list.filter(job => ready.has(`${job.wallet}:${job.id}`));
    batch = available.slice(0, 2).map(job => job.id);
    if (available.some(job => job.kind.recruit?.count === 10)) batch = batch.slice(0, 1);
    pendingBox.hidden = !manual || (!list.length && !checking && !localError && !finishing);
    if (!pendingBox.hidden) {
      const status = list.length ? `${list.length} pending · ${list.map(job => `#${job.id}`).join(', ')}. ` : '';
      pendingText.textContent = status + (localError || (finishing ? 'Confirming delivery…' : list.length ?
        !own ? 'Connect the requesting wallet to finish delivery.' : batch.length ? 'Ready for delivery. Only LUNC gas is required. No additional SRT.' : 'Waiting for the draw. No new payment needed.'
        : 'Checking draw history…'));
      finishAll.hidden = !own || !batch.length || finishing;
      finishAll.disabled = signing;
      finishAll.textContent = drawLabel(available.slice(0, batch.length));
    }
    updateButtons();
  }
  function reveal(data) {
    const fusedRarity = data.job.kind.fusion && data.items[0]?.extension?.rarity;
    $('draw-title').textContent = fusedRarity ? `Fusion complete: ${title(fusedRarity)} commander` : data.items.length === 1 ? 'Your new commander' : `${data.items.length} commanders recruited`;
    stage('complete', fusedRarity ? `Five commanders fused into one ${fusedRarity.toUpperCase()} commander. Delivered to your wallet.` : 'Delivered to your wallet. Ready to equip.');
    $('draw-results').replaceChildren(...data.items.map((item, i) => {
      const a = item.extension, card = el('article', undefined, `draw-reveal-card rarity-${a?.rarity ?? 'common'}`);
      card.style.setProperty('--reveal-delay', `${i * 180}ms`);
      if (!a) { card.append(el('h3', item.tokenId), el('p', 'This commander was consumed or burned after recruitment.')); return card; }
      const image = el('img'); image.src = appPath(`/assets/commander-skins/${a.code}.png`); image.alt = title(a.code);
      card.append(el('span', a.rarity.toUpperCase(), 'rarity'), image, el('h3', title(a.code)), el('p', `+${a.bonus_bps / 100}% ${title(a.bonus)}`));
      return card;
    }));
  }
  function openJob(job) {
    stopCountdown();
    activeId = job.id; activeWallet = job.wallet; localError = '';
    $('draw-stage').dataset.jobId = String(job.id);
    $('draw-title').textContent = `Commander draw #${job.id}`;
    $('draw-results').replaceChildren();
    if (!$('draw-dialog').open) $('draw-dialog').showModal();
    stage('randomness', 'Loading draw status…');
    watch(job.wallet, job.id, true);
  }
  function renderJobs() {
    const list = [...jobs.values()].filter(job => job.wallet === currentWallet).sort((a, b) => b.id - a.id);
    const rows = [...pending(currentWallet), ...list.filter(job => job.completed).slice(0, 12)];
    $('recruit-jobs').replaceChildren(...rows.map(job => {
      const row = el('div', undefined, 'recruit-receipt');
      const label = job.kind.recruit ? `Recruitment ×${job.kind.recruit.count}` : 'Commander fusion';
      row.append(el('span', `#${job.id} · ${label}`), el('small', job.completed ? `${job.minted.length} delivered` : 'Confirmed · Delivery pending'));
      const view = el('button', job.completed ? 'View commander' : 'View progress', 'secondary'); view.type = 'button';
      view.disabled = signing || finishing;
      view.addEventListener('click', () => openJob(job));
      row.append(view); return row;
    }));
    renderPending();
  }
  async function check(address, id) {
    const k = `${address}:${id}`;
    watches.set(k, null);
    const active = () => activeId === id && activeWallet === address && !finishing;
    try {
      const data = await api(`wallet/${address}/recruitment/${id}`);
      if (data.job.wallet !== address || data.job.id !== id) throw new Error('Draw mismatch');
      record(data.job);
      if (data.job.completed) {
        if (address === currentWallet) localError = '';
        remember(address, id, true); watches.delete(k);
        if (active()) reveal(data);
        renderJobs();
        if (currentWallet === address && !notified.has(k)) {
          notified.add(k); void delivered().catch(() => {});
        }
        return;
      }
      const due = data.stage === 'minting' || Math.floor(Date.parse(data.time) / 1000) >= data.availableAt;
      if (manual && due && !jobs.get(k).completed) ready.add(k);
      if (active()) {
        if (manual && address !== wallet.address) {
          stopCountdown();
          stage('randomness', 'Delivery pending. Connect the requesting wallet to finish.');
        } else if (manual && due) {
          finishButton.textContent = drawLabel([data.job]);
          stage('ready', `Request #${id} confirmed. Approve the LUNC network fee in Keplr. No additional SRT is required.`);
        } else {
          stage(data.stage, data.stage === 'minting' ? 'Draw verified. Creating your commander…' : `Request #${id} confirmed. Waiting for the draw proof…`);
          showCountdown(data);
        }
      }
      renderJobs();
    } catch (error) {
      if (active()) stage('randomness', 'Rechecking your draw. Do not pay again.');
    }
    if (currentWallet !== address) { watches.delete(k); return; }
    watches.set(k, setTimeout(() => void check(address, id), ready.has(k) ? 15000 : 3000));
  }
  function watch(address, id, immediate = false) {
    const k = `${address}:${id}`;
    if (watches.has(k)) {
      if (!immediate || watches.get(k) === null) return;
      clearTimeout(watches.get(k));
    }
    watches.set(k, null);
    if (wallet.address === address && !jobs.get(k)?.completed) remember(address, id);
    void check(address, id);
  }
  async function loadHistory(address) {
    if (!address || historyLoaded.has(address) || historyLoading.has(address)) return;
    historyLoading.add(address);
    let after = null;
    try {
      for (;;) {
        const result = await api(`wallet/${address}/recruitment?limit=50${after ? `&start_after=${after}` : ''}`);
        for (const job of result.items) {
          record(job);
          if (!job.completed && wallet.address === address) watch(address, job.id);
        }
        if (!result.next) break;
        if (result.next <= after) throw new Error('Invalid draw history cursor');
        after = result.next;
      }
      historyLoaded.add(address);
    } catch { /* Retry at the next refresh; keep payment disabled until reconciled. */ }
    finally { historyLoading.delete(address); renderJobs(); }
  }
  async function finish(ids) {
    const address = wallet.address;
    if (!manual || signing || finishing || !ids.length || !address || address !== currentWallet) return;
    const selected = ids.map(id => jobs.get(`${address}:${id}`));
    if (selected.some(job => !job || job.completed || !ready.has(`${address}:${job.id}`))) return;
    finishing = true; localError = ''; activeWallet = address; activeId = ids[0];
    $('draw-results').replaceChildren(); $('draw-stage').dataset.jobId = String(activeId);
    $('draw-title').textContent = `Deliver ${ids.map(i => `#${i}`).join(' + ')}`;
    if (!$('draw-dialog').open) $('draw-dialog').showModal();
    stage('confirming', 'Approve delivery in Keplr. Only LUNC network gas is charged.'); renderJobs();
    const result = await transact('commander delivery', () => wallet.finishDraws(ids));
    if (result) {
      for (const job of selected) {
        const k = `${address}:${job.id}`;
        clearTimeout(watches.get(k)); watches.delete(k); ready.delete(k); remember(address, job.id, true);
        notified.add(k);
      }
      try {
        const responses = await Promise.all(ids.map(id => api(`wallet/${address}/recruitment/${id}`)));
        if (responses.some(d => !d.job.completed)) throw new Error('Waiting for indexer');
        for (const data of responses) record(data.job);
        if (currentWallet === address) reveal({ job: responses[0].job, items: responses.flatMap(d => d.items) });
      } catch {
        stage('complete', 'Delivery transaction confirmed. Your inventory will refresh shortly.');
        for (const id of ids) watch(address, id, true);
      }
      void delivered().catch(() => {});
    } else {
      localError = `Delivery not confirmed. ${$('notice').textContent} Check draw history before retrying delivery. No new SRT payment is needed.`;
      stage('error', localError);
      for (const id of ids) watch(address, id, true);
    }
    finishing = false; renderJobs();
  }
  function follow(result, address, label) {
    const event = result.events?.find(event => event.attributes.some(a => a.key === 'action' && a.value === 'request_commanders'));
    const id = Number(event?.attributes.find(a => a.key === 'job_id')?.value);
    if (!Number.isSafeInteger(id) || id < 1) {
      historyLoaded.delete(address); void loadHistory(address);
      stage('error', 'Transaction confirmed. Checking Draw history for your request. Do not pay again.'); return;
    }
    stopCountdown();
    if (!jobs.has(`${address}:${id}`)) awaiting.set(`${address}:${id}`, address);
    activeId = id; activeWallet = address; $('draw-title').textContent = label;
    $('draw-stage').dataset.jobId = String(id);
    stage('randomness', `Request #${id} confirmed. Waiting for the draw proof…`);
    watch(address, id, true);
  }
  async function draw(count) {
    if (!wallet.address || currentWallet !== wallet.address || signing || finishing) return;
    const address = wallet.address;
    if (manual && (!historyLoaded.has(address) || pending(address).length || [...awaiting.values()].includes(address))) return;
    signing = true; localError = ''; renderJobs();
    activeId = null; activeWallet = address; $('draw-title').textContent = count === 1 ? 'Recruit commander' : `Recruit ${count} commanders`;
    delete $('draw-stage').dataset.jobId;
    $('draw-results').replaceChildren(); stage('signing', manual ? 'Approve the SRT payment once. Delivery will require a second, gas-only approval.' : 'Approve the draw in your wallet.');
    if (!$('draw-dialog').open) $('draw-dialog').showModal();
    const result = await transact(`Recruit ×${count}`, async () => {
      const receipt = await wallet.recruit(count);
      follow(receipt, address, $('draw-title').textContent);
      return receipt;
    });
    if (!result) {
      historyLoaded.delete(address); void loadHistory(address);
      stage('error', 'Payment status unconfirmed. Check Draw history and your wallet before paying again.');
    }
    signing = false;
    if (activeId && ready.has(`${address}:${activeId}`) && !jobs.get(`${address}:${activeId}`)?.completed) finishButton.disabled = address !== wallet.address;
    renderJobs();
  }
  finishAll.addEventListener('click', () => void finish([...batch]));
  finishButton.addEventListener('click', () => { if (activeWallet === wallet.address) void finish([activeId]); });
  $('draw-one').addEventListener('click', () => void draw(1)); $('draw-ten').addEventListener('click', () => void draw(10));
  $('close-draw').addEventListener('click', () => $('draw-dialog').close());
  return {
    follow(result, label = 'Commander fusion') {
      $('draw-results').replaceChildren();
      if (!$('draw-dialog').open) $('draw-dialog').showModal();
      follow(result, wallet.address, label);
    },
    async load() {
      settings = await api('recruitment');
      const asset = config.tokens.find(t => t.address === config.srt);
      const price = Number(settings.pullPrice) / 10 ** asset.decimals;
      $('draw-one-price').textContent = `${price.toLocaleString()} SRT`; $('draw-ten-price').textContent = `${(price * 10).toLocaleString()} SRT`;
      const total = settings.catalogue.reduce((sum, entry) => sum + entry.weight, 0);
      $('commander-catalogue').replaceChildren(...settings.catalogue.map(entry => {
        const a = entry.attributes, card = el('article', undefined, `catalogue-card rarity-${a.rarity}`), img = el('img'); img.src = appPath(`/assets/commander-skins/${a.code}.png`); img.alt = title(a.code);
        card.append(img, el('h3', title(a.code)), el('small', `${a.rarity} · ${(entry.weight / total * 100).toFixed(2)}%`), el('p', `+${a.bonus_bps / 100}% ${title(a.bonus)}`)); return card;
      }));
    },
    update(profile, watched) {
      if (watched !== currentWallet) {
        stopCountdown(); activeId = null; localError = '';
        if ($('draw-dialog').open) $('draw-dialog').close();
        historyLoaded.delete(watched);
      }
      currentWallet = watched; currentProfile = profile;
      void loadHistory(watched);
      for (const job of currentProfile?.jobs ?? []) {
        record(job);
        if (!jobs.get(`${job.wallet}:${job.id}`).completed && job.wallet === wallet.address) watch(job.wallet, job.id);
      }
      if (watched && watched === wallet.address) for (const id of saved(watched)) watch(watched, id);
      renderJobs();
      const balance = profile?.balances.find(t => t.address === config.srt)?.balance ?? '0';
      const decimals = config.tokens.find(t => t.address === config.srt)?.decimals ?? 6;
      const format = value => (Number(value) / 10 ** decimals).toLocaleString(undefined, { maximumFractionDigits: 6 });
      const deficit = settings && BigInt(balance) < BigInt(settings.pullPrice) ? BigInt(settings.pullPrice) - BigInt(balance) : 0n;
      $('draw-balance').textContent = !profile ? 'Connect Keplr to recruit.' : `${watched === wallet.address ? 'Your' : 'Watched wallet'} SRT: ${format(balance)}${deficit ? ` · Need ${format(deficit)} more SRT for one draw.` : ''}`;
      $('draw-balance').classList.toggle('insufficient', deficit > 0n);
    },
  };
}
