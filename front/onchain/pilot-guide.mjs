import './pilot-guide.css';
import { appPath } from './paths.mjs';
import { chapters, practiceChapter } from './tour-steps.mjs';

const el = (tag, cls, label) => {
  const element = document.createElement(tag);
  element.className = cls;
  if (label) element.textContent = label;
  if (tag === 'button') element.type = 'button';
  return element;
};
function read(key) { try { return localStorage.getItem(key); } catch { return null; } }
function save(key, value) { try { localStorage.setItem(key, value); } catch {} }
const languageKey = 'racer.pip.language';
const clamp = (n, low, high) => Math.max(low, Math.min(n, high));

// A transparent modal makes the real page inert, including payment controls.
// A single shadow cuts a window around the original element, without cloning it.
export function pilotGuide(host, navigate, practice = false, context = () => ({})) {
  const sections = practice ? [practiceChapter] : chapters.filter(([page]) => page !== 'swap' || context().swap !== false);
  const storageKey = practice ? 'racer.pip.practice' : 'racer.pip.tour';
  const lessons = sections.flatMap(([page, fr, en, steps], chapter) => steps.map((step, index) => ({
    page, chapter, index, length: steps.length, step,
  })));
  const tourLength = lessons.length;
  if (!practice) lessons.push({ page: 'inventory', chapter: 3, index: 0, length: 1, step: ['#pending-draws|#draw-one', 'Tirage en attente', 'Attendez le compte à rebours, puis approuvez uniquement les frais en LUNC. Ne payez pas une seconde fois en SRT.', 'Pending draw', 'Wait for the countdown, then draw your commander. This second approval only needs LUNC gas. Do not pay SRT again.'] });
  let french = read(languageKey) === 'fr';
  const tr = (fr, en) => french ? fr : en;
  let quick = false;
  let page, current = 0, target, request, recenter = false, previousConsole;
  let resume = Number(read(storageKey) ?? -1);
  if (!lessons[resume] || resume >= tourLength) resume = -1;
  const launch = el('button', 'tour-reopen');
  launch.setAttribute('aria-haspopup', 'dialog');
  const face = el('img', ''); face.alt = ''; face.src = appPath('/assets/ui/guide-welcome.webp');
  const caption = el('span', ''); launch.append(face, caption); host.prepend(launch);
  const dialog = el('dialog', 'pip-tour');
  dialog.setAttribute('aria-labelledby', 'pip-title'); dialog.setAttribute('aria-describedby', 'pip-description');
  const spot = el('div', 'pip-spot'); spot.setAttribute('aria-hidden', 'true');
  const panel = el('div', 'pip-panel');
  const top = el('div', 'pip-top'), language = el('button', 'pip-language');
  const chapterMenu = el('select', 'pip-chapters');
  const exit = el('button', 'pip-exit', '×');
  top.append(chapterMenu, language, exit);
  const progress = el('progress', 'pip-progress'); progress.max = tourLength;
  const copy = el('div', 'pip-copy'); copy.setAttribute('aria-live', 'polite'); copy.setAttribute('aria-atomic', 'true');
  const robot = el('img', 'pip-robot'); robot.alt = '';
  const counter = el('span', 'pip-counter');
  const title = el('h2', 'pip-title'); title.id = 'pip-title';
  const hint = el('p', 'pip-description'); hint.id = 'pip-description';
  copy.append(robot, counter, title, hint);
  const buttons = el('div', 'pip-buttons'), back = el('button', 'pip-back'), next = el('button', 'pip-next');
  const stop = el('button', 'pip-stop'); buttons.append(stop, back, next);
  panel.append(top, progress, copy, buttons); dialog.append(spot, panel); document.body.append(dialog);

  function updateCaption() {
    caption.textContent = !practice ? tr('Aide de Pip', 'Ask Pip') : resume >= 0 ? tr('Reprendre la visite', 'Resume tour') : tr('Visite guidée avec Pip', 'Pilot tour with Pip');
    launch.setAttribute('aria-label', `${caption.textContent} · Pip`);
  }
  function localize() {
    dialog.lang = french ? 'fr' : 'en';
    chapterMenu.setAttribute('aria-label', tr('Choisir un chapitre', 'Choose a chapter'));
    chapterMenu.replaceChildren(...sections.map((entry, i) => new Option(`${i + 1}. ${tr(entry[1], entry[2])}`, i)));
    language.textContent = french ? 'EN' : 'FR';
    language.setAttribute('aria-label', tr('Switch to English', 'Passer en français'));
    exit.setAttribute('aria-label', tr('Fermer la visite', 'Close the tour'));
    back.textContent = tr('← Précédent', '← Back'); stop.textContent = tr('Quitter', 'Exit');
    progress.setAttribute('aria-label', tr('Progression de la visite', 'Tour progress'));
    updateCaption();
  }
  function visible(selector) {
    for (const part of selector.split('|')) {
      const item = document.querySelector(part);
      if (item && item.getClientRects().length && item.getBoundingClientRect().height > 0) return item;
    }
  }
  function position() {
    request = null;
    if (!dialog.open) return;
    const selector = lessons[current].step[0];
    const item = visible(selector);
    const width = dialog.clientWidth, height = dialog.clientHeight;
    const edge = 12, gap = 20;
    if (!item) {
      target = null;
      spot.hidden = true;
      panel.style.left = `${(width - panel.offsetWidth) / 2}px`;
      panel.style.top = `${(height - panel.offsetHeight) / 2}px`;
      return;
    }
    if (item !== target) { target = item; recenter = true; }
    spot.hidden = false;
    if (item.dataset.boost === 'heal') {
      const status = {
        'Tank required': tr('Tank requis', 'Tank required'),
        'Unlocks at launch': tr('Disponible au lancement', 'Unlocks at launch'),
        'Tank next race': tr('Tank actif à la prochaine course', 'Tank active next race'),
        'Unavailable this race': tr('Indisponible pour cette course', 'Unavailable this race'),
      }[item.title];
      const label = status ? `Repair · ${status}` : tr('Repair · remise en état', 'Repair · get back in the race');
      if (title.textContent !== label) title.textContent = label;
    }
    let rect = item.getBoundingClientRect();
    const panelWidth = panel.offsetWidth, panelHeight = panel.offsetHeight;
    const side = width > 800 && Math.max(rect.left, width - rect.right) >= panelWidth + gap + edge;
    const room = height - 2 * edge - (side ? 0 : panelHeight + gap + 10);
    if (recenter || rect.top < edge || rect.bottom > height - edge) {
      const top = edge + Math.max(0, (room - rect.height) / 2);
      window.scrollBy({ top: rect.top - top, behavior: 'instant' });
      rect = item.getBoundingClientRect();
      recenter = false;
    }
    const left = Math.max(5, rect.left - 5), right = Math.min(width - 5, rect.right + 5);
    const top = Math.max(5, rect.top - 5), bottom = Math.min(height - 5, rect.bottom + 5, top + Math.max(34, room + 10));
    Object.assign(spot.style, { left: `${left}px`, top: `${top}px`, width: `${right - left}px`, height: `${bottom - top}px` });
    const x = side ? (rect.left > width - rect.right ? left - gap - panelWidth : right + gap) : (left + right - panelWidth) / 2;
    const y = side ? (top + bottom - panelHeight) / 2 : bottom + gap;
    panel.style.left = `${clamp(x, edge, width - panelWidth - edge)}px`;
    panel.style.top = `${clamp(y, edge, height - panelHeight - edge)}px`;
  }
  function schedule() { if (dialog.open && !request) request = requestAnimationFrame(position); }
  const resize = new ResizeObserver(() => { recenter = true; schedule(); });
  const mutations = new MutationObserver(schedule);
  function end(finished = false) {
    if (!dialog.open) return;
    resize.disconnect(); mutations.disconnect(); cancelAnimationFrame(request); request = null;
    document.documentElement.classList.remove('pip-active'); dialog.close();
    if (quick) {
      quick = false; previousConsole = null;
      target?.scrollIntoView({ block: 'center', behavior: 'instant' });
      return;
    }
    previousConsole?.click(); previousConsole = null;
    resume = finished ? -1 : current;
    save(storageKey, String(resume)); updateCaption();
    launch.focus({ preventScroll: true });
    launch.scrollIntoView({ block: 'center', behavior: 'instant' });
  }
  function go(index) {
    if (index >= tourLength && !quick) { end(true); return; }
    if (index < 0) return;
    current = index;
    const lesson = lessons[index];
    if (!quick) save(storageKey, String(index));
    if (lesson.page !== page) {
      if (!navigate || lesson.page === 'presale') {
        const path = lesson.page === 'market' ? 'marketplace' : lesson.page;
        const url = new URL(appPath(`/${path}`), location.origin);
        for (const field of ['sponsor', 'wallet']) {
          const value = new URLSearchParams(location.search).get(field);
          if (value) url.searchParams.set(field, value);
        }
        url.searchParams.set('pip', index);
        if (quick) url.searchParams.set('topic', '1');
        location.assign(url);
        return;
      }
      navigate(lesson.page);
    }
    const [selector, frTitle, frText, enTitle, enText, consoleTab] = lesson.step;
    if (!dialog.open) previousConsole = document.querySelector('[data-console-tab].selected');
    const tab = consoleTab || (selector.startsWith('[data-console-tab=') ? document.querySelector(selector)?.dataset.consoleTab : null);
    if (tab) document.querySelector(`[data-console-tab="${tab}"]`)?.click();
    if (!dialog.open) {
      document.documentElement.classList.add('pip-active');
      dialog.showModal();
      resize.observe(panel); resize.observe(document.body);
      mutations.observe(document.querySelector('main'), { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden'] });
    }
    chapterMenu.hidden = progress.hidden = quick;
    chapterMenu.value = lesson.chapter;
    progress.value = index + 1;
    counter.textContent = quick ? tr('PIP  /  AIDE', 'PIP  /  HELP') : `PIP  /  ${tr('ÉTAPE', 'STEP')} ${lesson.index + 1} ${tr('SUR', 'OF')} ${lesson.length}`;
    robot.src = appPath(`/assets/ui/guide-${index === 0 || lesson.page === 'profile' ? 'welcome' : ['game', 'practice', 'clans'].includes(lesson.page) ? 'pilot' : 'curious'}.webp`);
    title.textContent = tr(frTitle, enTitle); hint.textContent = tr(frText, enText);
    if (!practice && selector === '#race-stats') {
      const { cycleRaces: races, weekly } = context();
      if (weekly) hint.textContent = tr(
        'La pause commence dès que le résultat est confirmé, même après une longue course. Sa durée est calculée pour viser sept jours par cycle. En course, le compteur indique le temps écoulé.',
        'The break starts when the result is confirmed, even after a long race. Its length adjusts to keep cycles near seven days. During a race, the clock shows elapsed time.');
      if (races) hint.textContent += tr(` Ce cycle compte ${races} courses. Chaque cycle ajoute une course.`,
        ` This cycle has ${races} races. Each new cycle adds one.`);
    }
    if (!practice && selector === '[data-boost="rocket"]') {
      hint.textContent += context().clanProtection ? tr(' Vos coéquipiers sont protégés.', ' Clanmates are protected.')
        : tr(' Les membres de votre clan peuvent aussi être touchés.', ' Rockets can hit clanmates.');
    }
    back.disabled = !quick && index === 0;
    back.textContent = quick ? tr('Questions', 'Questions') : tr('← Précédent', '← Back');
    next.textContent = quick ? tr('Compris', 'Got it') : index === tourLength - 1 ? tr('Terminer ✓', 'Finish ✓') : tr('Suivant →', 'Next →');
    panel.scrollTop = 0;
    recenter = true; position(); schedule();
    if (document.activeElement === dialog || document.activeElement === launch || (back.disabled && document.activeElement === back)) next.focus({ preventScroll: true });
  }
  function start(index, topic = false) {
    if (document.querySelector('dialog[open]')) return;
    if ('hidePopover' in HTMLElement.prototype) document.querySelectorAll(':popover-open').forEach(popup => popup.hidePopover());
    quick = topic; go(index);
    if (dialog.open) next.focus({ preventScroll: true });
  }
  const help = el('dialog', 'pip-help'); help.setAttribute('aria-labelledby', 'pip-help-title');
  document.body.append(help);
  function showHelp() {
    const status = context() ?? {};
    const header = el('div', 'pip-top'), close = el('button', 'pip-exit', '×');
    const lang = el('button', 'pip-language', french ? 'EN' : 'FR');
    lang.setAttribute('aria-label', tr('Switch to English', 'Passer en français'));
    lang.onclick = () => { french = !french; save(languageKey, french ? 'fr' : 'en'); localize(); showHelp(); };
    close.setAttribute('aria-label', tr('Fermer', 'Close')); close.onclick = () => help.close();
    const heading = el('h2', '', tr('Besoin d’aide ?', 'How can I help?')); heading.id = 'pip-help-title';
    header.append(face.cloneNode(), heading, lang, close); help.replaceChildren(header);
    if (status.fleet) {
      const readiness = el('div', 'pip-readiness');
      const [racer, tank, fighter] = status.fleet;
      const line = (name, value) => readiness.append(el('span', '', `${name} · ${value}`));
      for (const [name, level] of [['Racer', racer], ['Tank', tank], ['Fighter', fighter]]) line(name, level ? `L${level}` : '—');
      line(tr('Commandant', 'Commander'), status.commander);
      line('SRT', status.fuel); line('LUNC', status.gas);
      help.append(el('p', '', tr('Votre flotte et vos soldes', 'Your fleet and balances')), readiness);
    }
    const action = (label, fn, cls = '') => {
      const button = el('button', `pip-question ${cls}`, label);
      button.onclick = () => { help.close(); fn(); }; help.append(button);
    };
    const topic = (page, selector, fr, en, suggested = false) => {
      const index = lessons.findIndex(l => l.page === page && l.step[0].startsWith(selector));
      if (index >= 0) action(tr(fr, en), () => start(index, true), suggested ? 'suggested' : '');
    };
    if (status.pending) topic('inventory', '#pending-draws', 'Retrouver mon tirage payé', 'Finish my paid draw', true);
    topic('inventory', '#draw-one', 'Où recruter un commandant ?', 'Where do I recruit commanders?', status.empty);
    if (status.swap !== false) topic('swap', '#swap-amount', 'Où obtenir des SRT ?', 'How do I get SRT?', status.low);
    topic('hangar', '.fleet-ship .ship-upgrade-actions', 'Acheter ou améliorer un vaisseau', 'Buy or upgrade a ship');
    topic('hangar', '#quote-ship', 'Pourquoi mon achat échoue ?', 'Why did my upgrade fail?', status.failed);
    topic('game', '[data-boost="heal"]', 'Pourquoi Repair est bloqué ?', 'Why is Repair unavailable?');
    topic('game', '[data-boost="rocket"]', 'Comment attaquer ?', 'How do rockets work?');
    topic('game', '[data-console-tab="rewards"]', 'Comprendre les récompenses', 'How do rewards work?');
    topic('clans', '#clan-search', 'Rejoindre un clan', 'Join a clan');
    action(resume >= 0 ? tr('Reprendre la visite', 'Resume tour') : tr('Démarrer la visite guidée', 'Start guided tour'),
      () => start(resume >= 0 ? resume : Math.max(0, lessons.findIndex(l => l.page === page))), 'pip-full-tour');
    help.lang = french ? 'fr' : 'en';
    if (!help.open) help.showModal();
    help.scrollTop = 0;
  }
  launch.addEventListener('click', () => practice ? start(resume >= 0 ? resume : 0) : showHelp());
  language.addEventListener('click', () => { french = !french; save(languageKey, french ? 'fr' : 'en'); localize(); go(current); });
  chapterMenu.addEventListener('change', () => go(lessons.findIndex(lesson => lesson.chapter === Number(chapterMenu.value))));
  exit.addEventListener('click', () => end()); stop.addEventListener('click', () => end());
  next.addEventListener('click', () => quick ? end() : go(current + 1));
  back.addEventListener('click', () => { if (quick) { end(); showHelp(); } else go(current - 1); });
  dialog.addEventListener('cancel', event => { event.preventDefault(); end(); });
  dialog.addEventListener('keydown', event => {
    if (quick || event.target === chapterMenu || event.altKey || event.metaKey || event.ctrlKey) return;
    if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
      event.preventDefault(); go(current + (event.key === 'ArrowRight' ? 1 : -1));
    }
  });
  window.addEventListener('resize', () => { recenter = true; schedule(); });
  window.addEventListener('scroll', schedule, { passive: true });
  window.addEventListener('popstate', () => end());
  window.addEventListener('pageshow', event => {
    if (!event.persisted) return;
    const saved = Number(read(storageKey) ?? -1);
    if (dialog.open) { end(); save(storageKey, String(saved)); }
    resume = lessons[saved] ? saved : -1;
    updateCaption();
  });
  localize();
  const url = new URL(location.href);
  const pending = url.searchParams.get('pip');
  const topic = url.searchParams.get('topic') === '1';
  if (pending !== null) { url.searchParams.delete('topic'); url.searchParams.delete('pip'); history.replaceState(history.state, '', url); }
  let continuation = pending !== null && /^\d+$/.test(pending) && lessons[Number(pending)] ? Number(pending) : null;
  return {
    page(value) { page = value; },
    ready() {
      if (continuation === null) return;
      const index = continuation; continuation = null;
      if (document.querySelector('dialog[open]')) { resume = index; updateCaption(); return; }
      start(index, topic);
    },
  };
}
