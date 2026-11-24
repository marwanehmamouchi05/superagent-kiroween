const el = (id) => document.getElementById(id);

export function wireShell() {
  const narrow = matchMedia('(max-width: 48rem)');
  const navigation = el('navigation');
  const inspector = el('inspector');
  const navToggle = el('nav-toggle');
  const inspectorToggle = el('inspector-toggle');
  const pages = [...document.querySelectorAll('[data-page]')];
  const links = [...navigation.querySelectorAll('[data-view]')];
  let expanded = true;
  const pageKey = 'superagent-station-page';

  function openNavigation(visible) {
    navigation.hidden = !visible;
    navToggle.setAttribute('aria-expanded', String(visible));
    el('nav-scrim').hidden = !narrow.matches || !visible;
  }

  function inspect(visible = true) {
    inspector.hidden = !visible;
    inspectorToggle.setAttribute('aria-expanded', String(visible));
  }

  function show(id) {
    const active = links.find((link) => link.dataset.view === id);
    if (!active) return;
    for (const page of pages) page.hidden = page.dataset.page !== id;
    for (const link of links) {
      if (link === active) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
    if (narrow.matches) openNavigation(false);
    const title = active.textContent.trim();
    el('page-title').textContent = title;
    document.title = title + ' · SuperAgent Station';
    sessionStorage.setItem(pageKey, id);
  }

  for (const button of document.querySelectorAll('[data-view]')) button.addEventListener('click', () => show(button.dataset.view));
  for (const button of document.querySelectorAll('[data-dialog]')) button.addEventListener('click', () => el(button.dataset.dialog).showModal());
  for (const button of document.querySelectorAll('[data-close]')) button.addEventListener('click', () => button.closest('dialog').close());
  navToggle.addEventListener('click', () => {
    if (!narrow.matches) expanded = navigation.hidden;
    openNavigation(navigation.hidden);
    if (!navigation.hidden) navigation.querySelector('[aria-current]')?.focus();
  });
  el('nav-scrim').addEventListener('click', () => { openNavigation(false); navToggle.focus(); });
  inspectorToggle.addEventListener('click', () => inspect(inspector.hidden));
  el('inspector-close').addEventListener('click', () => { inspect(false); inspectorToggle.focus(); });
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || document.querySelector('dialog[open]')) return;
    if (narrow.matches && !navigation.hidden) { openNavigation(false); navToggle.focus(); }
    else if (!inspector.hidden) { inspect(false); inspectorToggle.focus(); }
  });
  narrow.addEventListener('change', () => openNavigation(!narrow.matches && expanded));
  const initial = sessionStorage.getItem(pageKey);
  show(links.some(({ dataset }) => dataset.view === initial) ? initial : 'overview');
  openNavigation(!narrow.matches);
  inspect(false);
  return { show, inspect };
}
