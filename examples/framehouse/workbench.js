const $ = (selector) => document.querySelector(selector);
const stageNames = new Map([['active', 'In production'], ['review', 'For review'], ['ready', 'Ready']]);
const statusNames = new Map([['ok', 'Healthy'], ['degraded', 'Needs attention'], ['down', 'Unavailable']]);
const same = (a, b) => a.x === b.x && a.y === b.y;
let studio;
let fingerprint;
let sending = false;

function node(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

function panel(key, title, count) {
  const root = node('section', 'panel');
  root.dataset.panel = key;
  const header = node('header');
  header.append(node('h2', '', title));
  if (count !== undefined) header.append(node('span', 'quiet', String(count)));
  root.append(header);
  return root;
}

function queuePanel(projects) {
  const root = panel('queue', 'All sequences', projects.length);
  const list = node('ul', 'project-list');
  for (const job of projects) {
    const row = node('li', 'project-row');
    const details = node('div');
    details.append(node('span', 'project-title', job.title), node('span', 'project-task', job.task + ' · ' + job.artist));
    row.append(node('span', 'project-id', job.id), details, node('span', 'badge ' + job.status, stageNames.get(job.status)), node('span', 'due', job.due));
    list.append(row);
  }
  root.append(list);
  return root;
}

function reviewPanel(projects) {
  const waiting = projects.filter(({ status }) => status === 'review');
  const root = panel('review', 'Review next', waiting.length);
  const list = node('ul', 'review-list');
  if (!waiting.length) list.append(node('li', 'quiet', 'The review queue is clear.'));
  for (const job of waiting) {
    const item = node('li', 'review-item');
    const meta = node('p', 'review-meta');
    meta.append(node('span', '', job.task), node('span', '', job.due));
    item.append(node('span', 'project-id', 'Sequence ' + job.id), node('strong', 'project-title', job.title), meta);
    list.append(item);
  }
  root.append(list);
  return root;
}

function servicePanel(services, brief) {
  const root = panel('systems', 'Studio health');
  const list = node('ul', 'service-list');
  for (const service of services) {
    const row = node('li');
    row.append(node('span', '', service.label), node('span', 'badge ' + service.status, statusNames.get(service.status)));
    list.append(row);
  }
  root.append(list);
  if (brief) {
    const notice = node('section', 'staff-brief');
    notice.append(node('strong', '', 'SuperAgent staff brief'));
    notice.append(node('p', '', brief.value.ready + ' healthy services · ' + brief.value.pendingReviews + ' reviews pending'));
    for (const issue of brief.value.attention) {
      const label = services.find((service) => service.id === issue.id)?.label ?? issue.id;
      notice.append(node('p', '', label + ' · ' + statusNames.get(issue.status)));
    }
    if (brief.value.note) notice.append(node('p', '', 'Local model note. ' + brief.value.note));
    root.append(notice);
  }
  return root;
}

function renderStudio() {
  const { layout, projects, services, brief } = studio;
  const reviews = projects.filter(({ status }) => status === 'review').length;
  $('#workbench-title').textContent = layout.view === 'reviews' ? 'Review board' : 'Production queue';
  $('#workbench-summary').textContent = projects.length + ' sequences · ' + reviews + ' awaiting review';
  $('#layout-author').hidden = !studio.layoutBy;
  const boards = $('#boards');
  boards.className = 'boards ' + layout.view + ' ' + layout.scale;
  const panels = { queue: queuePanel(projects), review: reviewPanel(projects), systems: servicePanel(services, brief) };
  boards.replaceChildren(...layout.order.map((key) => panels[key]));
}

function renderGame() {
  const { game } = studio;
  const board = $('#game-board');
  const focused = document.activeElement?.dataset.cell;
  const tiles = [];
  for (let y = 0; y < game.size; y += 1) {
    for (let x = 0; x < game.size; x += 1) {
      const position = { x, y };
      const wall = game.walls.some((entry) => same(entry, position));
      const player = same(game.player, position);
      const rival = same(game.rival, position);
      const exit = same(game.exit, position);
      const available = game.turn === 'player' && !wall && Math.abs(x - game.player.x) + Math.abs(y - game.player.y) === 1;
      const mark = player ? 'C' : rival ? 'R' : exit ? 'E' : '';
      const tile = node('button', ['tile', wall && 'wall', player && 'player', rival && 'rival', exit && 'exit', available && 'available'].filter(Boolean).join(' '), mark);
      const label = player ? 'Courier' : rival ? 'Rival' : exit ? 'Exit' : wall ? 'Wall' : 'Open';
      tile.type = 'button';
      tile.disabled = !available;
      tile.setAttribute('aria-label', label + ', column ' + (x + 1) + ', row ' + (y + 1));
      tile.dataset.cell = x + '-' + y;
      tile.addEventListener('click', () => play({ action: 'move', to: position }));
      tiles.push(tile);
    }
  }
  board.replaceChildren(...tiles);
  if (focused) tiles.find((tile) => tile.dataset.cell === focused && !tile.disabled)?.focus();
  const labels = { caught: 'The rival caught you.', escaped: 'You reached the exit.' };
  $('#game-turn').textContent = labels[game.result] ?? (game.turn === 'player' ? 'Your move' : 'Waiting for the SuperAgent rival');
  $('#game-count').textContent = game.moves + ' courier moves · ' + game.agentTurns + ' SuperAgent moves';
  for (const button of document.querySelectorAll('[data-mode]')) {
    button.setAttribute('aria-pressed', String(button.dataset.mode === game.mode));
  }
}

async function load() {
  try {
    const response = await fetch('/state');
    if (!response.ok) throw new Error('Offline');
    const next = await response.json();
    const key = JSON.stringify([next.revision, next.services]);
    studio = next;
    if (key !== fingerprint) {
      fingerprint = key;
      renderStudio();
      renderGame();
    }
    $('#connection').textContent = 'Live studio';
    $('#connection').classList.add('connected');
  } catch {
    $('#connection').textContent = 'Studio offline';
    $('#connection').classList.remove('connected');
  }
}

async function play(action) {
  if (sending) return;
  sending = true;
  try {
    const result = await fetch('/play', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(action) });
    if (!result.ok) throw new Error('Try another move.');
    $('#game-error').textContent = '';
    await load();
  } catch {
    $('#game-error').textContent = 'That move is unavailable. Choose an adjacent open cell.';
  } finally {
    sending = false;
  }
}

function route() {
  const game = location.hash === '#game';
  $('#game').hidden = !game;
  $('#studio').hidden = game;
  for (const link of document.querySelectorAll('nav a')) {
    if (link.hash === (game ? '#game' : '#studio')) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
}

window.addEventListener('hashchange', route);
for (const button of document.querySelectorAll('[data-mode]')) {
  button.addEventListener('click', () => play({ action: 'reset', mode: button.dataset.mode }));
}
$('#restart').addEventListener('click', () => play({ action: 'reset', mode: studio?.game.mode ?? 'classic' }));
window.addEventListener('keydown', (event) => {
  if (location.hash !== '#game' || studio?.game.turn !== 'player' || event.altKey || event.ctrlKey || event.metaKey) return;
  const directions = { ArrowUp: [0, -1], ArrowLeft: [-1, 0], ArrowDown: [0, 1], ArrowRight: [1, 0] };
  if (!Object.hasOwn(directions, event.key)) return;
  event.preventDefault();
  const [dx, dy] = directions[event.key];
  const { x, y } = studio.game.player;
  void play({ action: 'move', to: { x: x + dx, y: y + dy } });
});
route();
async function poll() {
  await load();
  setTimeout(poll, 400);
}
void poll();
