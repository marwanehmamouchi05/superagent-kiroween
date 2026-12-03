import fs from 'node:fs';
import { keysAre } from '../backup-records.js';
import { recordDigest } from '../custody.js';
import { openOperator } from '../operator-store.js';
import { isId } from '../platform/contracts.js';
import { StationError, writeAtomic } from '../station.js';
import { withStationLock } from '../station-lock.js';

export const WORKSPACE_VIEWS = Object.freeze({
  overview: 'Overview', library: 'Agents', creator: 'Creator', missions: 'Missions',
  airport: 'Stations', activity: 'Activity', projects: 'Projects', dots: 'Saved work',
  automation: 'Automation', connections: 'Connections', learn: 'Learn',
});

const widgets = ['links', 'missions', 'agents', 'stations'];
const layoutError = (message, code = 'WORKSPACE_LAYOUT') => new StationError(code, message);

function label(value, maximum) {
  return typeof value === 'string' && value.trim() === value && value.length > 0 && value.length <= maximum &&
    value.isWellFormed() && !/[\p{Cc}\p{Cf}]/u.test(value);
}

function linksAreValid(links, limit) {
  return Array.isArray(links) && links.length <= limit &&
    new Set(links.map((link) => link?.view)).size === links.length &&
    links.every((link) => keysAre(link, ['view', 'label']) && typeof link.view === 'string' &&
      Object.hasOwn(WORKSPACE_VIEWS, link.view) && label(link.label, 40));
}

export function validateWorkspaceLayout(layout) {
  if (!keysAre(layout, ['version', 'title', 'description', 'theme', 'columns', 'navigation', 'sections']) ||
      layout.version !== 1 || !label(layout.title, 80) || !label(layout.description, 220) ||
      !Number.isInteger(layout.columns) || layout.columns < 1 || layout.columns > 3) {
    throw layoutError('Use a title, short description, and one to three columns in a version 1 layout.');
  }
  const { theme, sections } = layout;
  if (!keysAre(theme, ['tone', 'accent']) || !['ink', 'paper'].includes(theme.tone) ||
      typeof theme.accent !== 'string' || !/^#[0-9a-f]{6}$/i.test(theme.accent)) {
    throw layoutError('Choose ink or paper and a six-digit accent color.');
  }
  if (!linksAreValid(layout.navigation, Object.keys(WORKSPACE_VIEWS).length)) {
    throw layoutError('Choose distinct Station views and give each a readable navigation label.');
  }
  if (!Array.isArray(sections) || sections.length < 1 || sections.length > 10 || !sections.every((section) =>
    keysAre(section, ['title', 'description', 'span', 'widget', 'actions']) &&
    label(section.title, 60) && label(section.description, 180) &&
    Number.isInteger(section.span) && section.span >= 1 && section.span <= layout.columns &&
    widgets.includes(section.widget) && linksAreValid(section.actions, 4))) {
    throw layoutError('Each section needs a title, readable description, column span, supported widget, and valid Station shortcuts.');
  }
  return layout;
}

const stateFile = (op) => op.identity.file('operator-workspace-layout.json');

function readState(op) {
  const file = stateFile(op);
  if (!fs.existsSync(file)) return { revision: 0, layout: null, previous: null };
  const state = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!keysAre(state, ['revision', 'layout', 'previous']) || !Number.isSafeInteger(state.revision) || state.revision < 1) {
    throw layoutError('This Station has an unreadable saved layout.');
  }
  if (state.layout !== null) validateWorkspaceLayout(state.layout);
  if (state.previous !== null) validateWorkspaceLayout(state.previous);
  return state;
}

export async function workspaceLayoutAction(root, action, data = {}) {
  const op = openOperator(root);
  if (action === 'layout-read') return readState(op);
  if (action === 'layout-preview') return { layout: validateWorkspaceLayout(data.layout) };
  if (!['layout-apply', 'layout-undo'].includes(action)) throw layoutError('Choose a workspace layout action.');
  return withStationLock(root, () => {
    const state = readState(op);
    if (data.revision !== state.revision) throw layoutError('Open the latest layout before applying a new design.', 'STALE');
    const layout = action === 'layout-undo' ? state.previous : data.layout;
    if (layout !== null) validateWorkspaceLayout(layout);
    const next = { revision: state.revision + 1, layout, previous: state.layout };
    writeAtomic(stateFile(op), JSON.stringify(next, null, 2) + '\n', 0o600);
    return next;
  });
}

const example = {
  version: 1,
  title: 'Workshop',
  description: 'Review project work and prepare the next job.',
  theme: { tone: 'ink', accent: '#9ee2b8' },
  columns: 2,
  navigation: [{ view: 'projects', label: 'Workshop projects' }],
  sections: [
    { title: 'Current work', description: 'See recent mission status.', span: 1, widget: 'missions',
      actions: [{ view: 'activity', label: 'Open activity' }] },
    { title: 'Get started', description: 'Create an agent or start a mission.', span: 1, widget: 'links',
      actions: [{ view: 'creator', label: 'Create an agent' }, { view: 'missions', label: 'Plan a job' }] },
  ],
};

export function workspaceLayoutPrompt(op, request) {
  const goal = typeof request === 'string' ? request.trim().replace(/\s+/g, ' ') : '';
  if (!label(goal, 1200)) throw layoutError('Describe the workspace you want in up to 1,200 characters.');
  return [
    'Design a version 1 SuperAgent Station workspace. Return one JSON object with exactly the fields shown in the example.',
    'Choose the title, wording, navigation order and names, sections, visual theme and column layout for the requested job.',
    'Use plain text. Tone is ink or paper. Accent is a six-digit hex color. Columns range from 1 to 3. Use 1 to 10 sections.',
    'Set each section span to 1 through the column count. Widgets are links, missions, agents, or stations. Use up to four distinct actions per section.',
    'Navigation and section actions reference only a view listed below. Navigation may be empty or use any distinct views. Each navigation or action label fits 40 characters.',
    'Title limit is 80, description 220, section title 60, and section description 180. Use no markup or executable code.',
    'Available view IDs and their purposes: ' + JSON.stringify(WORKSPACE_VIEWS),
    'Valid shape: ' + JSON.stringify(example),
    'Current workspace for editing: ' + JSON.stringify(readState(op).layout),
    'Requested design: ' + JSON.stringify(goal),
  ].join('\n');
}

export async function draftWorkspaceLayout(op, data) {
  const provider = op.platform?.models.get(data.model);
  if (!provider || !isId(data.requestId)) throw layoutError('Choose a connected model for this layout draft.');
  const prompt = workspaceLayoutPrompt(op, data.request);
  const inputTokens = await provider.countTokens(prompt);
  if (!Number.isSafeInteger(inputTokens) || inputTokens < 0 || inputTokens > 5500) {
    throw layoutError('Shorten the request or simplify the current workspace.');
  }
  const answer = await provider.invoke({
    key: recordDigest([op.pin, 'layout-draft', data.requestId]), prompt, maxOutputTokens: 2200,
  });
  let layout = answer.output;
  if (typeof layout === 'string') {
    try {
      layout = JSON.parse(layout.trim().replace(/^~~~(?:json)?\s*|^\u0060{3}(?:json)?\s*/i, '').replace(/\s*(?:~~~|\u0060{3})$/, ''));
    } catch {
      throw layoutError('The model returned an unreadable design. Revise the request or paste a corrected layout.');
    }
  }
  return { layout: validateWorkspaceLayout(layout), model: provider.id, inputTokens: answer.inputTokens, outputTokens: answer.outputTokens };
}
