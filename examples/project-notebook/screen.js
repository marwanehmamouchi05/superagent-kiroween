const get = (id) => document.getElementById(id);
if (/^#[a-f0-9]{64}$/.test(location.hash)) {
  sessionStorage.setItem('notebook-token', location.hash.slice(1));
  history.replaceState(null, '', '/');
}
const token = sessionStorage.getItem('notebook-token');
let view;

function text(tag, value, css) {
  const node = document.createElement(tag);
  node.textContent = value;
  if (css) node.className = css;
  return node;
}

async function api(route, data) {
  const reply = await fetch(route, data ? { method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify(data) }
    : { headers: { Authorization: 'Bearer ' + token } });
  const result = await reply.json();
  if (!reply.ok) throw new Error(result.error);
  return result;
}

async function refresh() {
  try {
    const next = await api('/state');
    const serialized = JSON.stringify([next.notebook, next.runs]);
    if (serialized === view) return;
    view = serialized;
    const { notebook, role, runs } = next;
    get('station').textContent = role === 'home' ? 'Home workspace' : role === 'standby' ? 'Standby workspace' : role === 'library' ? 'Recovery library' : 'Active editor';
    get('project').textContent = notebook.data.title ?? 'Apollo recovery library';
    get('revision').textContent = 'Saved revision ' + notebook.revision;
    get('goal').hidden = role !== 'home';
    const notes = notebook.data.notes ?? [];
    get('notes').replaceChildren(...notes.map((note) => {
      const article = text('article', '');
      article.append(text('h3', note.title), text('p', [note.status, note.backupId].filter(Boolean).join(' · '), 'muted'));
      if (note.checklist) article.append(text('p', note.checklist));
      const rename = text('form', '');
      const field = document.createElement('input');
      field.value = note.title;
      field.setAttribute('aria-label', 'Note title');
      rename.append(field, text('button', 'Rename note'));
      rename.addEventListener('submit', async (event) => {
        event.preventDefault();
        try { await api('/rename', { id: note.id, title: field.value }); await refresh(); }
        catch (error) { get('notice').textContent = error.message; }
      });
      article.append(rename);
      return article;
    }));
    if (!notes.length) get('notes').append(text('p', 'No saved notes yet.', 'muted'));
    get('events').replaceChildren(...notebook.events.map(({ summary }) => text('li', summary)));
    get('runs').replaceChildren(...runs.map((run) => {
      const article = text('article', '');
      article.append(text('strong', run.state), text('p', 'Mission ' + run.id), text('p', 'Passport ' + run.agentId));
      if (run.platform?.output) article.append(text('pre', JSON.stringify(run.platform.output, null, 2)));
      if (run.error) article.append(text('p', run.error.message));
      return article;
    }));
  } catch (error) { get('notice').textContent = error.message; }
}

get('goal').addEventListener('submit', async (event) => {
  event.preventDefault();
  const data = new FormData(event.target);
  const button = event.target.querySelector('button');
  button.disabled = true;
  try {
    const result = await api('/goal', { goal: data.get('goal'), protected: data.get('protected') === 'on' });
    get('notice').textContent = 'Mission ' + result.id + ' queued.';
    await refresh();
  } catch (error) { get('notice').textContent = error.message; }
  finally { button.disabled = false; }
});
get('preview-goal').addEventListener('click', async () => {
  const data = new FormData(get('goal'));
  try {
    const preview = await api('/goal-preview', { goal: data.get('goal'), protected: data.get('protected') === 'on' });
    get('goal-actions').replaceChildren(...preview.actions.map((action) => text('li', action)),
      text('li', 'Result fields ' + preview.returnedFields.join(', ')));
  } catch (error) { get('notice').textContent = error.message; }
});
get('goal').addEventListener('input', () => get('goal-actions').replaceChildren());
if (token) { void refresh(); setInterval(refresh, 1200); }
else get('notice').textContent = 'Open the private link written by the notebook server.';
