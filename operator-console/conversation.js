const el = (id) => document.getElementById(id);
const values = (form) => Object.fromEntries(new FormData(form));
const navigationKey = 'superagent-conversation';
const chatIdPattern = /^(chat|session)-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const noThread = 'earlier';
const draftFields = ['mode', 'supersedes', 'objective', 'deliverable', 'acceptance', 'constraints', 'assumptions'];
const isCodexModel = (id) => id.startsWith('codex:');
const isKiroModel = (id) => id.startsWith('kiro:');
const supportsCode = (id) => isCodexModel(id) || isKiroModel(id);
const modelLabel = (id) => isCodexModel(id) ? 'ChatGPT · ' + id.slice('codex:'.length)
  : isKiroModel(id) ? 'Kiro · ' + id.slice('kiro:'.length) : id;

export function options(select, items, empty) {
  const previous = select.value;
  select.replaceChildren(new Option(empty, ''), ...items.map(([label, value]) => new Option(label, value)));
  if (items.some(([, value]) => value === previous)) select.value = previous;
}

function groupedModels(select, groups) {
  const current = select.value;
  const choices = groups.map(([label, models]) => {
    const group = document.createElement('optgroup');
    group.label = label;
    if (models.length) group.append(...models.map(({ label, value }) => new Option(label, value)));
    else {
      const unavailable = new Option('Connect in Connections', '');
      unavailable.disabled = true;
      group.append(unavailable);
    }
    return group;
  });
  select.replaceChildren(new Option('Choose model', ''), ...choices);
  if ([...select.options].some(({ value, disabled }) => value === current && !disabled)) select.value = current;
}

function chatEntries(project) {
  return (project?.entries ?? []).filter(({ id, kind }) => kind === 'task' && chatIdPattern.test(id));
}

function legacyEntry(entry) {
  return !entry.links?.some((id) => chatIdPattern.test(id)) &&
    (entry.kind === 'intent' || (entry.id.startsWith('answer-') && entry.source.kind === 'tool' && entry.source.ref.startsWith('model:')));
}

function headingFor(request) {
  return request.replace(/\s+/g, ' ').trim().slice(0, 80);
}

export function wireConversation({ action, transferFile, button, report, text, enabled, shell, refreshListing, openRun }) {
  const composer = el('conversation-composer');
  const prompt = el('compose-request');
  const history = el('transcript');
  const scroller = el('conversation-scroll');
  const dock = document.querySelector('.composer-dock');
  const connect = el('model-connect');
  let projects = [];
  let project;
  let chat = '';
  let openingProject = false;
  const displayedAnswers = new Map();
  let chatActions = new Map();
  let stationSnapshot;
  let development;
  let missionCards = [];
  let actionSnapshot;
  let modelKey;
  let busy = false;
  let preview;
  let pending;
  let askRetry;
  let handoff;
  let firstListing = true;
  let draftFiles = [];

  function currentIntent() {
    const entries = project?.entries ?? [];
    const replaced = new Set(entries.map(({ supersedes }) => supersedes).filter(Boolean));
    return entries.findLast(({ id, kind }) => kind === 'intent' && !replaced.has(id));
  }

  function choose(id, name, callback, active) {
    const icon = text('span', '', name);
    icon.setAttribute('aria-hidden', 'true');
    const control = button(id, callback, 'sidebar-item');
    control.title = id;
    control.replaceChildren(icon, text('span', id));
    if (active) control.setAttribute('aria-current', 'true');
    const row = document.createElement('li');
    row.append(control);
    return row;
  }

  function renderSidebar() {
    const list = el('project-list');
    list.replaceChildren(...projects.map(({ id, title }) => choose(title, 'folder-glyph',
      () => { if (!busy) void openProject(id, { show: true }); }, project?.id === id)));
    if (!projects.length) list.append(text('li', 'No projects yet', 'sidebar-empty'));
    const chats = [...chatEntries(project)].reverse();
    if (project?.entries.some(legacyEntry)) chats.push({ id: noThread, text: 'Earlier history' });
    const filter = el('chat-filter').value.trim().toLowerCase();
    const matching = chats.filter(({ text }) => text.toLowerCase().includes(filter));
    el('conversation-list').replaceChildren(...matching.map(({ id, text }) => choose(text, 'chat-glyph', () => {
      if (!busy) selectChat(id);
    }, id === chat)));
    if (!matching.length) el('conversation-list').append(text('li', filter ? 'No matching chats' : 'No chats in this project', 'sidebar-empty'));
  }

  function userMessage(content) {
    return text('article', content, 'turn turn-user turn-body');
  }

  function agentMessage(content, detail) {
    const node = document.createElement('article');
    node.className = 'turn turn-agent';
    const mark = text('span', '', 'bridge-mark');
    mark.setAttribute('aria-hidden', 'true');
    const body = document.createElement('div');
    const heading = text('p', 'SuperAgent', 'turn-heading');
    if (detail) heading.append(text('span', detail, 'turn-detail'));
    body.append(heading, content);
    node.append(mark, body);
    return node;
  }

  function answerBody(value) {
    const body = document.createElement('div');
    body.className = 'turn-body';
    const answer = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
    let cursor = 0;
    for (const match of answer.matchAll(/^(?:\x60{3}|~{3})[\w+-]*\r?\n([\s\S]*?)^(?:\x60{3}|~{3})[ \t]*$/gm)) {
      if (match.index > cursor) body.append(text('p', answer.slice(cursor, match.index).trim(), 'turn-text'));
      const code = document.createElement('pre');
      code.append(text('code', match[1].trimEnd()));
      const box = document.createElement('div');
      box.className = 'code-output';
      const copy = button('Copy', async () => {
        try { await navigator.clipboard.writeText(match[1].trimEnd()); copy.textContent = 'Copied'; }
        catch { report('Select the code to copy it.', true); }
      }, 'quiet-button code-copy');
      copy.setAttribute('aria-label', 'Copy code');
      box.append(code, copy);
      body.append(box);
      cursor = match.index + match[0].length;
    }
    if (cursor < answer.length) body.append(text('p', answer.slice(cursor).trim(), 'turn-text'));
    return body;
  }

  function approvalCard(brief, approved) {
    const block = document.createElement('div');
    block.className = 'workspace-review';
    block.append(text('h3', approved ? 'Mission scope approved' : 'Review mission scope'));
    const fields = [['Work type', brief.mode], ['Objective', brief.objective], ['Deliverable', brief.deliverable],
      ['Acceptance checks', brief.acceptance.join(' · ')], ['Constraints', brief.constraints.join(' · ')],
      ['Assumptions', brief.assumptions.join(' · ')]];
    const summary = document.createElement('dl');
    summary.append(...fields.filter(([, value]) => value && value !== brief.request)
      .flatMap(([label, value]) => [text('dt', label), text('dd', value)]));
    block.append(summary);
    if (approved) block.append(button('Open missions', () => shell.show('missions')));
    else block.append(button('Approve intent', approve, 'primary'));
    return block;
  }

  function atLatest() {
    return scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 75;
  }

  function updateJump() {
    el('jump-latest').hidden = history.hidden || atLatest();
  }

  function latest() {
    scroller.scrollTop = scroller.scrollHeight;
    updateJump();
  }

  function updateMissionCards() {
    for (const { id, status, route, result, review, update } of missionCards) {
      const run = stationSnapshot?.runs.find((item) => item.id === id);
      const name = (pin) => {
        if (!pin) return '';
        return pin === stationSnapshot.identity.pin ? stationSnapshot.identity.label
          : stationSnapshot.profile.peers.find((station) => station.pin === pin)?.label ?? pin.slice(0, 10);
      };
      const state = run?.state ?? 'Queued';
      status.textContent = [state[0].toUpperCase() + state.slice(1), name(run?.holder), run?.error?.message].filter(Boolean).join(' · ');
      const lastRoute = run?.platform?.routes.at(-1)?.payload;
      route.textContent = lastRoute ? [lastRoute.event, name(lastRoute.detail.target), lastRoute.detail.reason].filter(Boolean).join(' · ') : '';
      result.hidden = !run?.platform?.output;
      if (!result.hidden) result.textContent = JSON.stringify(run.platform.output, null, 2).slice(0, 2500);
      if (review) {
        review.hidden = run?.state !== 'completed';
        if (update && !review.hidden) {
          const active = stationSnapshot.workspaceRevision?.active === run.platform?.output?.revision;
          review.textContent = active ? 'Update active' : 'Activate update';
          review.disabled = active;
        }
      }
    }
    updateActionInspector();
  }

  function updateActionInspector() {
    const entries = [...chatActions.values()].reverse().map((entry) => {
      const mission = entry.result?.missionId;
      const run = mission && stationSnapshot?.runs.find(({ id }) => id === mission);
      const state = run?.state ?? (mission ? 'queued' : entry.result ? 'saved' : 'review');
      return { entry, mission, state };
    });
    const next = JSON.stringify(entries.map(({ entry, state }) => [entry.id, entry.result, state]));
    if (next === actionSnapshot) return;
    actionSnapshot = next;
    el('chat-actions-empty').hidden = entries.length > 0;
    el('chat-actions-list').replaceChildren(...entries.map(({ entry, mission, state }) => {
      const row = text('li', '', 'chat-action-row');
      row.dataset.state = state;
      const label = entry.details.file ?? entry.details.name ?? entry.details.agent ?? entry.title;
      const status = state === 'review' ? 'Ready for review' : state[0].toUpperCase() + state.slice(1);
      const go = button(mission ? 'View mission' : state === 'saved' ? 'View in chat' : 'Review in chat', () => {
        if (mission) return openRun(mission);
        shell.show('chat');
        const card = el('chat-action-' + entry.id);
        card?.scrollIntoView({ block: 'center' });
        card?.focus({ preventScroll: true });
      }, 'quiet-button');
      row.append(text('strong', label), text('p', status, 'chat-action-state'), go);
      return row;
    }));
  }

  function actionCard(entry) {
    const card = text('section', '', 'workspace-review chat-action-card');
    card.id = 'chat-action-' + entry.id;
    card.tabIndex = -1;
    const scope = { projectId: project.id, chatId: chat, id: entry.id };
    const details = entry.details;
    card.append(text('h3', entry.title));
    if (entry.kind === 'edit-code' || entry.kind === 'update-workspace') {
      card.append(text('p', details.checkout));
      if (details.check) card.append(text('p', details.check, 'muted'));
      for (const { file, before, after } of details.edits ?? [details]) {
        const diff = text('details', '', 'source-change');
        diff.append(text('summary', file),
          text('pre', before.split('\n').map((line) => '− ' + line).join('\n'), 'source-removed'),
          text('pre', after.split('\n').map((line) => '+ ' + line).join('\n'), 'source-added'));
        diff.open = !entry.result;
        card.append(diff);
      }
    } else if (entry.kind === 'create-agent') {
      card.append(text('p', details.name + ' · ' + details.goal));
      const checks = text('details', '');
      checks.append(text('summary', 'Review recipe and ' + details.examples.length + ' checks'),
        text('pre', JSON.stringify({ recipe: details.recipe, cases: details.examples }, null, 2)));
      card.append(checks);
    } else {
      card.append(text('p', [details.name ?? details.agent, details.version, details.revision && 'Revision ' + details.revision,
        details.operation].filter(Boolean).join(' · ')));
      if (details.input) {
        const data = text('details', '');
        data.append(text('summary', 'Review input'), text('pre', JSON.stringify(details.input, null, 2)));
        card.append(data);
      }
    }
    if (!entry.result) {
      const labels = { 'create-agent': 'Approve and build', 'run-dot': 'Run Dot', 'save-dot': 'Approve and save Dot',
        'run-agent': 'Launch SuperAgent', 'edit-code': 'Apply with SuperAgent', 'update-workspace': 'Approve and stage' };
      const approve = button(labels[entry.kind], async () => {
        approve.disabled = true;
        try {
          const updated = await action('workspace-chat-confirm', scope, { quiet: true });
          if (updated && project?.id === scope.projectId && chat === scope.chatId) {
            chatActions.set(updated.id, updated);
            renderConversation(false);
          }
          if (updated?.result.dot) await refreshListing();
        } finally { approve.disabled = false; }
      });
      card.append(approve);
      return card;
    }
    if (entry.result.dot) {
      card.append(text('p', 'Saved Dot ' + entry.result.dot + ' · Revision ' + entry.result.revision));
      return card;
    }
    const { missionId, passport } = entry.result;
    const status = text('p', '', 'chat-run-status');
    const route = text('p', '', 'muted');
    const result = text('pre', '');
    const inspect = button('View mission', () => openRun(missionId));
    let review;
    const update = entry.kind === 'update-workspace';
    if (update) {
      review = button('Activate update', async () => {
        review.disabled = true;
        if (await action('workspace-chat-activate', scope, { quiet: true })) location.replace('/');
        else review.disabled = false;
      }, 'primary');
    } else if (entry.kind === 'create-agent') {
      review = button('Review built package', async () => {
        review.disabled = true;
        const found = await action('creator-review', { id: missionId }, { quiet: true });
        if (!found) { review.disabled = false; return; }
        const sources = text('details', '');
        sources.append(text('summary', found.ref.id + ' · ' + found.ref.version + ' · verified build'),
          text('pre', JSON.stringify(found.package.payload.manifest, null, 2)), text('pre', found.package.payload.source));
        sources.open = true;
        const install = button('Install in this project', async () => {
          install.disabled = true;
          const installed = await action('creator-install', { id: missionId, artifact: found.artifact, project: scope.projectId }, { quiet: true });
          if (installed) {
            install.replaceWith(text('p', 'Installed ' + installed.ref.id + ' · ' + installed.ref.version));
          } else install.disabled = false;
        });
        review.replaceWith(sources, install);
      });
    }
    missionCards.push({ id: missionId, status, route, result, review, update });
    card.append(status, text('p', 'Passport ' + passport, 'muted'), route, result, inspect);
    if (review) card.append(review);
    return card;
  }

  async function readChatActions() {
    const scope = { projectId: project?.id, chatId: chat };
    if (!scope.projectId || !chatIdPattern.test(chat)) return;
    const actions = await action('workspace-chat-actions', scope, { quiet: true });
    if (actions && project?.id === scope.projectId && chat === scope.chatId) {
      chatActions = new Map(actions.map((entry) => [entry.id, entry]));
      renderConversation(false);
    }
  }

  async function readChatFiles() {
    const scope = { projectId: project?.id, chatId: chat };
    const pane = el('chat-files-section');
    if (!scope.projectId || !chatIdPattern.test(chat)) {
      pane.hidden = true;
      return;
    }
    const files = await action('workspace-files', scope, { quiet: true });
    if (!files || project?.id !== scope.projectId || chat !== scope.chatId) return;
    pane.hidden = !files.length;
    el('chat-files').replaceChildren(...files.map(({ id, name, bytes }) => {
      const row = text('li', '', 'chat-file');
      const size = bytes < 1024 ? bytes + ' B' : (bytes / 1024).toFixed(1) + ' KiB';
      row.append(text('span', name), text('small', size, 'muted'), button('Download', async () => {
        const blob = await transferFile(scope, id);
        if (!blob) return;
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.download = name;
        link.href = url;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }, 'quiet-button'));
      return row;
    }));
  }

  function renderConversation(goToLatest) {
    const entries = project?.entries ?? [];
    const byId = new Map(entries.map((entry) => [entry.id, entry]));
    const related = chat && (chat === noThread ? entries.filter(legacyEntry) : entries.filter(({ links }) => links?.includes(chat)));
    const messages = [];
    missionCards = [];
    for (const entry of related || []) {
      if (entry.kind === 'intent') {
        messages.push(userMessage(entry.brief.request), agentMessage(approvalCard(entry.brief, true), 'Local plan'));
      }
      if (entry.id.startsWith('answer-') && entry.source.kind === 'tool' && entry.source.ref.startsWith('model:')) {
        const live = displayedAnswers.get(entry.id);
        const question = byId.get(entry.links?.[0]);
        if (question) messages.push(userMessage(question.text));
        const model = modelLabel(entry.source.ref.slice('model:'.length));
        const usage = live && Number.isSafeInteger(live.inputTokens) && Number.isSafeInteger(live.outputTokens)
          ? model + ' · ' + live.inputTokens + ' in / ' + live.outputTokens + ' out' : model;
        const body = answerBody(live?.output ?? entry.text);
        const proposed = chatActions.get(entry.id.slice('answer-'.length));
        if (proposed) body.append(actionCard(proposed));
        messages.push(agentMessage(body, usage));
      }
    }
    if (preview) {
      messages.push(userMessage(preview.payload.brief.request), agentMessage(approvalCard(preview.payload.brief, false), 'Local plan'));
    }
    if (pending) {
      messages.push(userMessage(pending.question), agentMessage(text('p', pending.status, 'turn-thinking'), pending.model));
    }
    history.replaceChildren(...messages);
    updateMissionCards();
    history.hidden = !messages.length;
    el('conversation-welcome').hidden = Boolean(messages.length);
    if (goToLatest) latest();
    else updateJump();
  }

  function updateContext() {
    el('inspector-project').textContent = project?.title ?? 'Personal';
    el('project-revision').textContent = project ? 'Revision ' + project.revision : 'Chats are saved here by default.';
    el('context-settings').disabled = !project;
    const intent = currentIntent();
    el('active-intent').hidden = !intent;
    el('approved-intent').textContent = intent?.brief.objective ?? '';
    const entries = (project?.entries ?? []).filter(({ kind, scope }) => scope.kind === 'project' && ['decision', 'file'].includes(kind));
    el('context-records-section').hidden = !entries.length;
    el('context-records').replaceChildren(...entries.slice(-12).reverse().map((entry) => {
      const row = document.createElement('li');
      const details = document.createElement('details');
      details.append(text('summary', headingFor(entry.text)), text('p', entry.text, 'turn-body'));
      row.append(details);
      return row;
    }));
    options(el('intent-prior'), (project?.entries ?? []).filter(({ kind }) => kind === 'intent')
      .map(({ id, revision, text }) => [revision + ' · ' + headingFor(text), id]), 'New intent');
  }

  function renderSelection() {
    renderSidebar();
    updateContext();
    const title = chat === noThread ? 'Earlier history' : chatEntries(project).find(({ id }) => id === chat)?.text ?? 'New chat';
    shell.setChat(project?.title ?? '', title);
    sessionStorage.setItem(navigationKey, JSON.stringify({ project: project?.id, chat }));
    renderConversation(true);
  }

  function updateComposer() {
    const develop = composer.elements.purpose.value === 'develop';
    const asking = composer.elements.purpose.value !== 'plan';
    const model = composer.elements.model;
    const connected = [...model.options].some(({ value, disabled }) => value && !disabled);
    el('model-select').hidden = !asking || !connected;
    el('connect-model').hidden = !asking || connected;
    el('compose-options').hidden = asking;
    el('compose-context').hidden = !asking;
    el('pick-files').hidden = !asking;
    el('pick-files').disabled = busy || !enabled;
    el('draft-file-row').hidden = !asking || !draftFiles.length;
    composer.elements.shareFileText.disabled = busy || !draftFiles.length;
    const submit = el('compose-send');
    submit.disabled = !enabled || busy || openingProject || (asking && !model.value);
    const label = asking ? 'Send message' : 'Review mission';
    submit.setAttribute('aria-label', label);
    submit.title = label;
    const codex = asking && isCodexModel(model.value);
    const kiro = asking && isKiroModel(model.value);
    el('compose-kiro-limit').hidden = !kiro;
    composer.elements.kiroLimit.disabled = !kiro;
    el('compose-code-file').hidden = develop || !(codex || kiro) || !development;
    prompt.placeholder = develop ? 'Describe a change to this workspace…'
      : asking ? (codex ? 'Message Codex…' : kiro ? 'Message Kiro…' : 'Message SuperAgent…') : 'Describe a mission…';
    const attached = (codex || kiro) && composer.elements.codeFile.value;
    let caption = 'Local planning · Scope is saved on approval';
    if (asking) caption = develop ? 'Reads workspace source · Review before activation'
      : attached ? 'Selected file goes to ' + (kiro ? 'Kiro' : 'Codex')
        : kiro ? 'Uses Kiro credits · Saved to this project' : codex ? 'Codex via ChatGPT · Saved to this project' : 'Saved to this project';
    el('compose-caption').textContent = caption;
    el('new-chat').disabled = busy || openingProject || !enabled;
    el('new-project').disabled = busy || openingProject || !enabled;
  }

  function resetDraft() {
    prompt.value = '';
    for (const name of draftFields) composer.elements[name].value = '';
    composer.elements.includeContext.checked = false;
    composer.elements.codeFile.value = '';
    draftFiles = [];
    composer.elements.shareFileText.checked = false;
    renderDraftFiles();
    pending = preview = askRetry = handoff = undefined;
    el('use-handoff').hidden = true;
    el('handoff-summary').textContent = '';
    el('handoff-context').replaceChildren();
    el('project-decision-ack').textContent = '';
  }

  function selectChat(id, show = true) {
    resetDraft();
    if (show) report('');
    chat = id;
    chatActions.clear();
    renderSelection();
    el('chat-files-section').hidden = true;
    void readChatActions();
    void readChatFiles();
    if (show) {
      shell.show('chat');
      prompt.focus();
    }
  }

  async function openProject(id, { thread = '', show = false } = {}) {
    if (busy || openingProject) return;
    openingProject = true;
    updateComposer();
    try {
      const next = await action('project-read', { projectId: id });
      if (!next) return;
      project = next;
      const valid = chatEntries(next).some(({ id }) => id === thread) ||
        (thread === noThread && next.entries.some(legacyEntry));
      selectChat(valid ? thread : '', show);
      return next;
    } finally {
      openingProject = false;
      updateComposer();
    }
  }

  async function reread(id) {
    const next = await action('project-read', { projectId: id });
    if (next && project?.id === id) {
      project = next;
      renderSelection();
      await Promise.all([readChatActions(), readChatFiles()]);
    }
  }

  async function requireProject() {
    if (project) return project.id;
    const personal = projects.find(({ id }) => id === 'workspace-personal');
    updatingPersonal = true;
    try {
      project = personal ? await action('project-read', { projectId: personal.id })
        : await action('project-create', { id: 'workspace-personal', title: 'Personal' }, { quiet: true });
      if (!project) return;
      if (!personal) await refreshListing();
      renderSelection();
      return project.id;
    } finally {
      updatingPersonal = false;
    }
  }

  let updatingPersonal = false;
  async function updateProjects(next) {
    projects = next;
    renderSidebar();
    if (!firstListing || updatingPersonal) return;
    firstListing = false;
    let saved;
    try { saved = JSON.parse(sessionStorage.getItem(navigationKey)); }
    catch { /* A new session can start with no saved selection. */ }
    const choice = projects.find(({ id }) => id === saved?.project) ?? projects[0];
    if (choice) await openProject(choice.id, { thread: choice.id === saved?.project ? saved.chat : '' });
  }

  async function requireChat(question) {
    const projectId = await requireProject();
    if (!projectId) return;
    if (chat && chat !== noThread) return chat;
    const id = 'chat-' + crypto.randomUUID();
    const entry = await action('project-entry', { projectId, expectedRevision: project.revision,
      entry: { id, kind: 'task', text: headingFor(question), scope: { kind: 'project' } } }, { quiet: true });
    if (!entry) { await reread(projectId); return; }
    chat = id;
    await reread(projectId);
    return chat;
  }

  function showBusy(value) {
    busy = value;
    updateComposer();
  }

  async function approve() {
    if (!preview || busy) return;
    showBusy(true);
    try {
      const approved = await action('intent-approve', { preview }, { quiet: true });
      if (!approved) return;
      resetDraft();
      await reread(project.id);
    } finally {
      showBusy(false);
    }
  }

  async function submit(event) {
    event.preventDefault();
    const { request, purpose, model, includeContext, codeFile, shareFileText, kiroLimit, mode, supersedes, objective, deliverable,
      acceptance, constraints, assumptions } = values(composer);
    const question = request.trim();
    if (!question || busy || openingProject || !enabled) return;
    const develop = purpose === 'develop';
    const asking = purpose !== 'plan';
    if (asking && !model) return;
    showBusy(true);
    preview = undefined;
    report('');
    try {
      const chatId = await requireChat(question);
      if (!chatId) return;
      const projectId = project.id;
      pending = { question, model: asking ? modelLabel(model) : 'Local plan', status: asking && draftFiles.length ? 'Saving files to this Station…' : develop ? 'Inspecting workspace source…'
        : asking ? 'Waiting for the model…' : 'Preparing a review…' };
      renderConversation(true);
      if (asking) {
        for (const record of draftFiles) {
          if (!record.saved) record.saved = await transferFile({ projectId, chatId }, record.id, record.file);
          if (!record.saved) { await readChatFiles(); return; }
        }
        const files = draftFiles.length ? { attachments: draftFiles.map(({ id }) => id), shareFileText: Boolean(shareFileText) } : {};
        pending.status = develop ? 'Inspecting workspace source…' : 'Waiting for the model…';
        renderConversation(true);
        const attachment = !develop && supportsCode(model) && codeFile ? { codeFile } : {};
        const credit = isKiroModel(model) ? { kiroCreditLimit: Math.round(Number(kiroLimit) * 100) } : {};
        const key = JSON.stringify([projectId, chatId, question, model, develop, Boolean(includeContext), attachment, files, credit]);
        if (askRetry?.key !== key) askRetry = { key, id: crypto.randomUUID() };
        const result = await action('workspace-consult', { id: askRetry.id, question, model, chatId,
          projectId, projectRevision: project.revision, develop, includeContext: Boolean(includeContext), ...attachment, ...files, ...credit }, { quiet: true });
        if (result) {
          if (result.saved && !result.replayed) displayedAnswers.set(result.saved.id, result);
          if (displayedAnswers.size > 12) displayedAnswers.delete(displayedAnswers.keys().next().value);
          resetDraft();
        }
        pending = undefined;
        await reread(projectId);
        if (result?.saved?.id && chatActions.has(result.saved.id.slice('answer-'.length))) {
          shell.inspect('actions', !matchMedia('(max-width: 55rem)').matches);
        }
      } else {
        const lines = (value) => value.split('\n').map((line) => line.trim()).filter(Boolean);
        preview = await action('intent-preview', { projectId, chatId, supersedes, intent: {
          request, ...(mode ? { mode } : {}), ...(objective.trim() ? { objective } : {}),
          ...(deliverable.trim() ? { deliverable } : {}), acceptance: lines(acceptance),
          constraints: lines(constraints), assumptions: lines(assumptions),
        } }, { quiet: true });
        if (preview) prompt.value = '';
      }
    } finally {
      pending = undefined;
      showBusy(false);
      renderConversation(true);
    }
  }

  function renderDraftFiles() {
    el('draft-file-row').hidden = !draftFiles.length || composer.elements.purpose.value === 'plan';
    el('draft-files').replaceChildren(...draftFiles.map(({ id, file }) => {
      const chip = text('li', '', 'file-chip');
      const name = text('span', file.name);
      name.title = file.name;
      const remove = button('×', () => {
        if (busy) return;
        draftFiles = draftFiles.filter((entry) => entry.id !== id);
        if (!draftFiles.length) composer.elements.shareFileText.checked = false;
        renderDraftFiles();
        updateComposer();
      }, 'quiet-button');
      remove.setAttribute('aria-label', 'Remove ' + file.name);
      chip.append(name, remove);
      return chip;
    }));
  }

  const filePicker = el('compose-files');
  el('pick-files').addEventListener('click', () => filePicker.click());
  filePicker.addEventListener('change', () => {
    const files = [...filePicker.files];
    filePicker.value = '';
    if (busy || !files.length) return;
    if (files.some(({ size }) => size > 32 * 1024 * 1024) || files.length + draftFiles.length > 4) {
      report('Attach up to four files, each 32 MiB or smaller.', true);
      return;
    }
    draftFiles.push(...files.map((file) => ({ id: crypto.randomUUID(), file })));
    renderDraftFiles();
    updateComposer();
  });
  el('new-chat').addEventListener('click', () => { if (!busy) selectChat(''); });
  el('new-project').addEventListener('click', () => el('project-new').showModal());
  el('workspace-rollback').addEventListener('click', async () => {
    const expected = stationSnapshot?.workspaceRevision?.active;
    if (expected && await action('workspace-live-rollback', { expected }, { quiet: true })) location.replace('/');
  });
  el('chat-filter').addEventListener('input', renderSidebar);
  el('jump-latest').addEventListener('click', latest);
  scroller.addEventListener('scroll', updateJump, { passive: true });
  new ResizeObserver(() => {
    el('jump-latest').style.setProperty('--dock-height', (dock.offsetHeight + 10) + 'px');
    updateJump();
  }).observe(dock);
  el('project-create').addEventListener('submit', async (event) => {
    event.preventDefault();
    const { id, title } = values(event.target);
    const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^[^a-z]+|-$/g, '').slice(0, 64);
    const next = await action('project-create', { id: id || slug || 'project-' + crypto.randomUUID().slice(0, 8), title: title.trim() }, { quiet: true });
    if (!next) return;
    event.target.reset();
    el('project-new').close();
    await refreshListing();
    project = next;
    selectChat('');
  });
  composer.addEventListener('submit', submit);
  composer.elements.purpose.addEventListener('change', updateComposer);
  composer.elements.model.addEventListener('change', updateComposer);
  composer.elements.codeFile.addEventListener('change', updateComposer);
  prompt.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    if (!el('compose-send').disabled) composer.requestSubmit();
  });

  function updateConnectionFields() {
    const local = connect.elements.provider.value === 'llama';
    el('model-local').hidden = !local;
    el('model-credential').hidden = local || connect.elements.remember.checked;
    el('model-credential-reference').hidden = local || !connect.elements.remember.checked;
    connect.elements.apiKey.value = '';
  }
  connect.elements.provider.addEventListener('change', updateConnectionFields);
  connect.elements.remember.addEventListener('change', updateConnectionFields);
  connect.addEventListener('submit', async (event) => {
    event.preventDefault();
    const { provider, id, model, endpoint, weights, apiKey, keyEnvironment } = values(connect);
    connect.elements.apiKey.value = '';
    const remember = connect.elements.remember.checked;
    const result = await action(remember ? 'model-save' : 'model-connect', { id, provider, model, ...(provider === 'llama'
      ? { endpoint, weights, chatTemplate: true } : remember && keyEnvironment ? { keyEnvironment } : !remember && apiKey ? { apiKey } : {}) });
    if (!result) return;
    if (![...composer.elements.model.options].some(({ value }) => value === result.id)) {
      composer.elements.model.add(new Option(result.id, result.id));
    }
    composer.elements.model.value = result.id;
    composer.elements.purpose.value = 'ask';
    el('model-settings').close();
    updateComposer();
    if (!document.querySelector('[data-page="connections"]').hidden) return;
    shell.show('chat');
    prompt.focus();
  });
  el('project-decision').addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!project || busy) return;
    const projectId = project.id;
    const result = await action('project-entry', { projectId, expectedRevision: project.revision, entry: {
      id: 'decision-' + crypto.randomUUID(), kind: 'decision', text: values(event.target).text, scope: { kind: 'project' },
    } }, { quiet: true });
    if (result) {
      event.target.reset();
      await reread(projectId);
      el('project-decision-ack').textContent = 'Decision saved.';
    }
  });
  el('project-handoff').addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!project || busy) return;
    const { task, profile } = values(event.target);
    handoff = await action('project-handoff', { projectId: project.id, selection: { task, profile } });
    if (!handoff || handoff.projectId !== project.id) return;
    el('handoff-summary').textContent = 'Project revision ' + handoff.revision + ' · ' + handoff.task;
    el('handoff-context').replaceChildren(...handoff.context.entries.map((entry) => {
      const record = entry.entry ?? entry;
      return text('li', record.kind + ' · ' + record.text);
    }));
    el('use-handoff').hidden = false;
  });
  el('use-handoff').addEventListener('click', async () => {
    if (!handoff || handoff.projectId !== project?.id || busy) return;
    const result = await action('project-continue', { projectId: project.id, record: handoff.record });
    if (!result) return;
    el('project-context').close();
    await openProject(result.projectId, { thread: result.sessionId, show: true });
    prompt.value = result.task;
    report('Continuation opened at project revision ' + result.fromRevision + '.');
  });


  const quick = el('quick-open');
  const quickFilter = el('quick-filter');
  const quickResults = el('quick-results');

  function quickItems() {
    const openView = (view) => () => shell.show(view);
    const items = [
      ['New chat', 'Command', () => selectChat('')],
      ['Open Dots', 'Command', openView('dots')],
      ['Open Missions', 'Command', openView('missions')],
      ['Open Airport', 'Command', openView('airport')],
      ['Open Activity', 'Command', openView('activity')],
      ['Model settings', 'Command', () => el('model-settings').showModal()],
    ];
    for (const { id, title } of projects) {
      items.push([title, 'Project', () => void openProject(id, { show: true })]);
      const chats = id === project?.id ? chatEntries(project) : [];
      for (const { id: chatId, text: name } of chats) items.push([name, title, () => selectChat(chatId)]);
    }
    return items;
  }

  function renderQuick() {
    const query = quickFilter.value.trim().toLowerCase();
    const matches = quickItems().filter(([label, type]) => (label + ' ' + type).toLowerCase().includes(query)).slice(0, 18);
    quickResults.replaceChildren(...matches.map(([name, type, run]) => {
      const row = document.createElement('li');
      const command = button(name, () => { quick.close(); run(); }, 'sidebar-item quick-item');
      command.replaceChildren(text('span', name, 'quick-name'), text('span', type, 'quick-kind'));
      row.append(command);
      return row;
    }));
    if (!matches.length) quickResults.append(text('li', 'No matching projects, chats or commands', 'sidebar-empty'));
  }

  function showQuick() {
    if (busy || openingProject || document.querySelector('dialog[open]')) return;
    quickFilter.value = '';
    renderQuick();
    quick.showModal();
  }

  quickFilter.addEventListener('input', renderQuick);
  quick.addEventListener('keydown', (event) => {
    const choices = [...quickResults.querySelectorAll('button')];
    if (!choices.length) return;
    const index = choices.indexOf(document.activeElement);
    if (event.key === 'Enter' && index === -1) { event.preventDefault(); choices[0].click(); }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const delta = event.key === 'ArrowDown' ? 1 : -1;
      const next = index + delta;
      if (next < 0 || next >= choices.length) quickFilter.focus();
      else choices[next].focus();
    }
  });
  el('open-quick').addEventListener('click', showQuick);
  document.addEventListener('keydown', (event) => {
    if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'k') return;
    if (document.querySelector('dialog[open]') && !quick.open) return;
    event.preventDefault();
    if (quick.open) quick.close();
    else showQuick();
  });

  updateComposer();
  return {
    openProject, updateProjects, currentIntent, requireProject,
    projectId: () => project?.id,
    updateStation(state) {
      stationSnapshot = state;
      const revision = state.workspaceRevision;
      const rollback = el('workspace-rollback');
      el('workspace-revision').hidden = !revision || revision.active === 'base';
      el('workspace-revision-label').textContent = revision?.active === 'base' ? '' : 'Revision ' + (revision?.active ?? '').slice(0, 12);
      rollback.disabled = !revision?.previous;
      if (JSON.stringify(state.development) !== JSON.stringify(development)) {
        development = state.development;
        options(composer.elements.codeFile, (development?.files ?? []).map((file) => [file, file]), 'Attach code file');
        updateComposer();
      }
      updateMissionCards();
    },
    updateModels(models, codexModels, kiroModels) {
      const key = JSON.stringify([models, codexModels, kiroModels]);
      if (key === modelKey) return;
      const initial = modelKey === undefined;
      modelKey = key;
      const select = composer.elements.model;
      const codex = codexModels.map(({ id }) => ({ value: 'codex:' + id, label: id }));
      const kiro = kiroModels.map(({ id }) => ({ value: 'kiro:' + id, label: id === 'auto' ? 'Auto' : id }));
      const entries = (models) => models.map(({ id, model }) => ({ value: id, label: model ?? id }));
      const local = entries(models.filter(({ provider }) => provider === 'llama'));
      const api = entries(models.filter(({ provider }) => ['openai', 'anthropic'].includes(provider)));
      const configured = entries(models.filter(({ provider }) => !['llama', 'openai', 'anthropic'].includes(provider)));
      const groups = [['ChatGPT', codex], ['Kiro', kiro], ['Local', local]];
      if (api.length) groups.push(['API', api]);
      if (configured.length) groups.push(['Configured', configured]);
      groupedModels(select, groups);
      const defaultCodex = codexModels.find(({ isDefault }) => isDefault);
      const defaultKiro = kiroModels.find(({ isDefault }) => isDefault);
      if (!select.value) select.value = (defaultCodex && 'codex:' + defaultCodex.id) ||
        codex[0]?.value || (defaultKiro && 'kiro:' + defaultKiro.id) || kiro[0]?.value || local[0]?.value ||
        api[0]?.value || configured[0]?.value || '';
      if (initial && select.value) composer.elements.purpose.value = 'ask';
      updateComposer();
    },
  };
}
