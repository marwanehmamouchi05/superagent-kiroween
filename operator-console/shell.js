const el = (id) => document.getElementById(id);
const titles = { dots: 'Dots', creator: 'Creator', library: 'SuperAgents', automation: 'Automation', connections: 'Connections', missions: 'Missions', airport: 'Airport', activity: 'Activity' };

export function wireShell() {
  const narrow = matchMedia('(max-width: 43rem)');
  const compact = matchMedia('(max-width: 55rem)');
  const navigation = el('navigation');
  const inspector = el('inspector');
  const navigationKey = 'superagent-project-sidebar';
  let expandNavigation = localStorage.getItem(navigationKey) !== 'collapsed';
  let view = 'chat';
  let chat = { project: '', title: 'New chat' };

  function title() {
    const inChat = view === 'chat';
    el('page-project').textContent = inChat ? chat.project : '';
    el('page-divider').hidden = !inChat || !chat.project;
    el('page-title').textContent = inChat ? chat.title : titles[view];
    document.title = el('page-title').textContent + ' · SuperAgent';
  }

  function setNavigation(visible) {
    navigation.hidden = !visible;
    el('nav-toggle').setAttribute('aria-expanded', String(visible));
    el('nav-toggle').setAttribute('aria-label', visible ? 'Close navigation' : 'Open navigation');
    el('nav-scrim').hidden = !narrow.matches || !visible;
  }

  function setInspector(visible) {
    inspector.hidden = !visible;
    el('inspector-toggle').setAttribute('aria-expanded', String(visible));
  }

  function show(viewId) {
    view = viewId;
    for (const page of document.querySelectorAll('[data-page]')) page.hidden = page.dataset.page !== view;
    for (const button of document.querySelectorAll('.sidebar-nav [data-view]')) {
      if (button.dataset.view === view) button.setAttribute('aria-current', 'page');
      else button.removeAttribute('aria-current');
    }
    if (narrow.matches) setNavigation(false);
    title();
  }

  function inspect(tab, reveal = true) {
    for (const button of document.querySelectorAll('[data-inspect]')) {
      button.setAttribute('aria-pressed', String(button.dataset.inspect === tab));
    }
    for (const pane of document.querySelectorAll('[data-inspector-page]')) pane.hidden = pane.dataset.inspectorPage !== tab;
    if (reveal) setInspector(true);
  }

  for (const button of document.querySelectorAll('[data-view]')) button.addEventListener('click', () => show(button.dataset.view));
  for (const button of document.querySelectorAll('[data-inspect]')) button.addEventListener('click', () => inspect(button.dataset.inspect));
  for (const button of document.querySelectorAll('[data-dialog]')) button.addEventListener('click', () => el(button.dataset.dialog).showModal());
  for (const button of document.querySelectorAll('[data-close]')) button.addEventListener('click', () => button.closest('dialog').close());
  el('nav-toggle').addEventListener('click', () => {
    setNavigation(navigation.hidden);
    if (!narrow.matches) {
      expandNavigation = !navigation.hidden;
      localStorage.setItem(navigationKey, expandNavigation ? 'expanded' : 'collapsed');
    }
    if (!navigation.hidden) el('new-chat').focus();
  });
  el('nav-scrim').addEventListener('click', () => { setNavigation(false); el('nav-toggle').focus(); });
  el('inspector-toggle').addEventListener('click', () => setInspector(inspector.hidden));
  el('inspector-close').addEventListener('click', () => { setInspector(false); el('inspector-toggle').focus(); });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && narrow.matches && !navigation.hidden && !document.querySelector('dialog[open]')) {
      setNavigation(false);
      el('nav-toggle').focus();
    }
  });
  narrow.addEventListener('change', () => setNavigation(!narrow.matches && expandNavigation));
  compact.addEventListener('change', () => setInspector(!compact.matches));
  setNavigation(!narrow.matches && expandNavigation);
  setInspector(!compact.matches);
  return { show, inspect, setChat(project, name) { chat = { project, title: name }; title(); } };
}
