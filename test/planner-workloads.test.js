// Routine workload verification for the goal planner (hardening.md, "Routine workload verification").
// Each case publishes a reusable signed planner package with the public SDK, installs and approves it on a
// Station whose durable application and generated files live in a private temporary directory, saves and
// launches an ordinary procedure, and then verifies the persisted application data and the signed run record
// against the Station pin captured when its profile was generated. Measurements go to test diagnostics.
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomBytes, randomInt } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { compileAgentPlan, createDurableApplicationHost, defaultBudget, exportRun, openStationProfile, signAgentPackage,
  startStation, stationAction, stationHistory, stationIdentity, testAgentPackage, verifyAgentPackage, verifyRun } from '../sdk/index.js';

const publisher = generateKeyPairSync('ed25519').privateKey;
const object = (properties) => ({ type: 'object', properties, required: Object.keys(properties) });
const text = (maxLength) => ({ type: 'string', maxLength });
const integer = (max) => ({ type: 'integer', min: 0, max });
const list = (items, maxItems) => ({ type: 'array', items, maxItems });
const boolean = { type: 'boolean' };
const slug = text(32);
const digest = text(64);
const mission = text(36);
const size = integer(1 << 30);
const count = integer(100000);
const amount = integer(1000000000);
const command = (mode, input, output) => ({ mode, input, output });
const truth = (field) => ({ field, equals: true, expected: true });
const step = (id, name, cost, { requires = {}, input, observe, save = {} }) => ({ id, type: 'command', name, cost, requires, input, observe, save });
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const byId = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

// Compiles and signs one planner definition. The package names only its application contract and typed
// mission input, so any Station that hosts the same application version can install and reuse it.
function publish({ id, title, app, operation, input, output, commands, facts, slots, actions, goal, result, costLimit = 12 }) {
  const plan = {
    manifest: { id, version: '1.0.0', title, checkpoint: 1, operations: { [operation]: { input, output } },
      hosts: { app: { id: app, version: '1.0.0' }, data: [], cpu: 1, memoryMiB: 16, gpu: false, model: null },
      commands, delegates: {}, limits: { turns: 8, scriptMs: 200 } },
    operation, facts, slots, actions, goal, output: result, costLimit,
  };
  const { initialState, ...compiled } = compileAgentPlan(plan);
  const record = signAgentPackage({ ...compiled, privateKey: publisher });
  return { plan, operation, initialState, record, ...verifyAgentPackage(record) };
}

function application(id, { stateDir, project, data, dataSchema, contracts, reducers }) {
  return createDurableApplicationHost({ id, version: '1.0.0', stateDir, dataSchema, projects: { [project]: data },
    commands: Object.fromEntries(Object.entries(contracts).map(([name, spec]) => [name, { ...spec, apply: reducers[name] }])) });
}

function lab(t) {
  const temp = fs.realpathSync(os.tmpdir());
  const root = fs.realpathSync(fs.mkdtempSync(path.join(temp, 'superagent-workload-')));
  const nodes = [];
  const hosts = [];
  t.after(async () => {
    try {
      await Promise.allSettled(nodes.map((node) => node.stop()));
      for (const host of hosts) host.close();
    } finally {
      assert.equal(path.dirname(fs.realpathSync(root)), temp);
      assert.match(path.basename(root), /^superagent-workload-/);
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 80 });
    }
  });
  const file = (...parts) => path.join(root, ...parts);
  function write(relative, contents) {
    const target = file(...relative.split('/'));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, contents);
    return target;
  }
  // An unrelated identity, used to show that verification depends on the pinned Station.
  const stranger = openStationProfile(file('stranger'), { init: 'Stranger' }).pin;
  function station(label, openHost) {
    const state = file(label.toLowerCase());
    const op = openStationProfile(state, { init: label });
    const appDir = path.join(state, 'app');
    const calls = [];
    const open = () => {
      const host = openHost(appDir, calls);
      hosts.push(host);
      return host;
    };
    let running = null;
    const node = {
      state, op, calls, pin: op.pin, host: open(), interventions: 0, launched: false,
      async action(name, data) {
        if (node.launched) node.interventions += 1;
        return stationAction(state, name, data);
      },
      async start() {
        running = await startStation(state, { port: 0, applications: [node.host] });
        node.peer = stationIdentity(op, running.origin);
      },
      async stop() {
        const service = running;
        running = null;
        await service?.close();
      },
      // Stops the Station and opens a fresh host over the same SQLite store.
      async reopen() {
        await node.stop();
        node.host.close();
        return open();
      },
    };
    nodes.push(node);
    return node;
  }
  return { file, write, stranger, station };
}

async function settled(node, id, ms = 40000) {
  const deadline = Date.now() + ms;
  for (;;) {
    const [run] = stationHistory(node.op, id);
    if (run?.state === 'completed') return run;
    if (run?.state === 'paused') assert.fail('The mission paused: ' + JSON.stringify(run.error));
    if (Date.now() > deadline) assert.fail('Timed out waiting for mission ' + id + ' in state ' + (run?.state ?? 'unknown'));
    await delay(100);
  }
}

async function measured(t, workload, body) {
  const measure = { workload, actions: null, adapters: null, approvedAdapters: null, adapterCalls: null, turns: null,
    interventions: null, wallMs: null, signedWallMicros: null, modelCalls: null, inputTokens: null, outputTokens: null,
    paidTokens: null, verified: false,
    topology: { stations: 1, network: 'loopback', platform: process.platform, arch: process.arch, node: process.version,
      cpus: os.availableParallelism() } };
  try {
    await body(measure);
    measure.verified = true;
  } finally {
    t.diagnostic('planner-workload ' + JSON.stringify(measure));
  }
}

// Installs and approves the package, saves a procedure, launches it once and verifies the exported record offline.
async function runWorkload(work, node, pkg, { project, input, allow = Object.keys(pkg.manifest.commands), procedure, title }, measure) {
  const returns = Object.keys(pkg.manifest.operations[pkg.operation].output.properties);
  Object.assign(measure, { actions: pkg.plan.actions.length, adapters: Object.keys(pkg.manifest.commands).length, approvedAdapters: allow.length });
  const installed = await node.action('package-install', { record: pkg.record, publisherPin: pkg.publisherPin });
  assert.deepEqual(installed.ref, pkg.ref);
  await node.action('package-approve', { ref: pkg.ref, publisherPin: pkg.publisherPin, project, owners: [node.pin],
    operations: [pkg.operation], commands: allow, delegates: [], model: null, returns, snapshots: false, holdAfter: 0 });
  const saved = await node.action('procedure-save', { id: procedure, title, request: { kind: 'agent', protected: false,
    input: { ref: pkg.ref, project, operation: pkg.operation, input, initialState: pkg.initialState, budget: defaultBudget } } });
  assert.equal(saved.revision, 1);
  await node.start();
  assert.equal(node.peer.pin, node.pin);
  assert.equal(stationHistory(node.op).length, 0);

  const started = performance.now();
  const queued = await node.action('launch', { procedureId: saved.id, revision: saved.revision });
  node.launched = true;
  const run = await settled(node, queued.id);
  measure.wallMs = Math.round(performance.now() - started);
  measure.adapterCalls = node.calls.length;
  measure.interventions = node.interventions;
  assert.equal(node.interventions, 0);

  const exported = work.write(procedure + '-run.json', JSON.stringify(exportRun(node.op, queued.id)));
  const record = JSON.parse(fs.readFileSync(exported, 'utf8'));
  const verified = verifyRun(record, { stations: [node.pin], lighthouses: [] });
  assert.throws(() => verifyRun(record, { stations: [work.stranger], lighthouses: [] }), { code: 'TRUST' });
  assert.equal(verified.verified, true);
  assert.equal(verified.missionId, queued.id);
  assert.equal(verified.agentId, queued.agentId);
  assert.deepEqual(verified.package, pkg.ref);
  assert.equal(verified.outcome, 'completed');
  assert.equal(verified.delegations, 0);
  const signed = record.payload.run;
  assert.deepEqual(signed.result.output, run.platform.output);
  assert.deepEqual(signed.routes.map(({ payload }) => payload.event), ['stay']);
  const kinds = signed.journal.map(({ receipt }) => receipt.payload.kind);
  assert.deepEqual(kinds, [...kinds.slice(0, -1).map(() => 'command'), 'finish']);
  for (const { localGrant } of signed.journal) assert.deepEqual(localGrant.payload.scope.commands, allow);

  const { metrics } = verified;
  assert.equal(metrics.modelCalls, 0);
  assert.equal(metrics.inputTokens + metrics.outputTokens, 0);
  assert.equal(metrics.paidInputTokens + metrics.paidOutputTokens, 0);
  Object.assign(measure, { turns: verified.turns, signedWallMicros: metrics.wallMicros, modelCalls: metrics.modelCalls,
    inputTokens: metrics.inputTokens, outputTokens: metrics.outputTokens, paidTokens: metrics.paidInputTokens + metrics.paidOutputTokens });
  return { id: queued.id, record, verified, journal: signed.journal.map(({ receipt }) => receipt.payload.name) };
}

test('a routine backup check falls back from a corrupt preferred copy to a matching archive', { timeout: 60000 }, (t) => measured(t, 'backup-digest', async (measure) => {
  const work = lab(t);
  const archive = randomBytes(256 * 1024);
  const expected = sha256(archive);
  const damaged = Buffer.from(archive);
  damaged[damaged.length >> 1] ^= 0x20;
  const copies = { primary: work.write('backups/primary/nightly.tar', damaged), replica: work.write('backups/replica/nightly.tar', archive) };
  const project = 'vault';
  const contracts = {
    'verify-copy': command('read', object({ archive: slug, copy: slug }), object({ intact: boolean, copy: slug, digest, bytes: size })),
    attest: command('write', object({ archive: slug, copy: slug, digest }), object({ recorded: boolean, copy: slug, digest })),
  };
  const readCopy = (copy) => {
    if (!Object.hasOwn(copies, copy)) throw new Error('Unknown backup copy');
    return fs.readFileSync(copies[copy]);
  };
  const openHost = (stateDir, calls) => application('backup-vault', { stateDir, project, contracts,
    dataSchema: object({ archive: slug, digest, bytes: size, attestations: list(object({ copy: slug, digest, bytes: size, mission }), 8) }),
    data: { archive: 'nightly', digest: expected, bytes: archive.length, attestations: [] },
    reducers: {
      'verify-copy': ({ data, input }) => {
        calls.push('verify-copy:' + input.copy);
        if (input.archive !== data.archive) throw new Error('Unknown archive');
        const bytes = readCopy(input.copy);
        const actual = sha256(bytes);
        return { data, output: { intact: actual === data.digest && bytes.length === data.bytes, copy: input.copy, digest: actual,
          bytes: bytes.length }, event: 'Checked the ' + input.copy + ' copy' };
      },
      attest: ({ data, input, actor }) => {
        calls.push('attest:' + input.copy);
        const bytes = readCopy(input.copy);
        if (input.archive !== data.archive || input.digest !== data.digest || sha256(bytes) !== data.digest) {
          throw new Error('The copy does not match the catalog digest');
        }
        const attestations = [...data.attestations, { copy: input.copy, digest: data.digest, bytes: bytes.length, mission: actor.missionId }];
        return { data: { ...data, attestations }, output: { recorded: true, copy: input.copy, digest: data.digest },
          event: 'Attested the ' + input.copy + ' copy' };
      },
    } });
  const verifyCopy = (copy, cost) => step(copy, 'verify-copy', cost, { input: { archive: { input: 'archive' }, copy: { value: copy } },
    observe: { intact: truth('intact') }, save: { copy: 'copy', digest: 'digest', bytes: 'bytes' } });
  const pkg = publish({ id: 'workload.backup-check', title: 'Verify a backup archive digest', app: 'backup-vault',
    operation: 'verify-backup', input: object({ archive: slug }), output: object({ archive: slug, copy: slug, digest, bytes: size }),
    commands: contracts, facts: { intact: 'host', recorded: 'mission' },
    slots: { copy: { scope: 'mission', schema: slug }, digest: { scope: 'mission', schema: digest }, bytes: { scope: 'mission', schema: size } },
    actions: [verifyCopy('primary', 1), verifyCopy('replica', 2), step('attest', 'attest', 1, { requires: { intact: true },
      input: { archive: { input: 'archive' }, copy: { slot: 'copy' }, digest: { slot: 'digest' } }, observe: { recorded: truth('recorded') } })],
    goal: { recorded: true },
    result: { archive: { input: 'archive' }, copy: { slot: 'copy' }, digest: { slot: 'digest' }, bytes: { slot: 'bytes' } } });

  const node = work.station('Vault', openHost);
  const { id, record, journal } = await runWorkload(work, node, pkg,
    { project, input: { archive: 'nightly' }, procedure: 'nightly-backup-check', title: 'Nightly backup check' }, measure);
  assert.notEqual(sha256(damaged), expected);
  assert.deepEqual(record.payload.run.result.output, { archive: 'nightly', copy: 'replica', digest: expected, bytes: archive.length });
  assert.deepEqual(node.calls, ['verify-copy:primary', 'verify-copy:replica', 'attest:replica']);
  assert.deepEqual(journal, ['verify-copy', 'verify-copy', 'attest', 'verify-backup']);

  const stored = (await node.reopen()).snapshot(project);
  assert.equal(stored.revision, 3);
  assert.deepEqual(stored.data.attestations, [{ copy: 'replica', digest: expected, bytes: archive.length, mission: id }]);
  assert.deepEqual(stored.receipts.map(({ command: name }) => name), ['verify-copy', 'verify-copy', 'attest']);
  assert.deepEqual(stored.receipts[0].output, { intact: false, copy: 'primary', digest: sha256(damaged), bytes: archive.length });
  assert.ok(stored.receipts.every(({ actor }) => actor.missionId === id && actor.packageDigest === pkg.ref.digest));
  assert.equal(sha256(fs.readFileSync(copies.primary)), sha256(damaged));
  assert.equal(sha256(fs.readFileSync(copies.replica)), expected);
}));

test('a routine document fetch retrieves the approved local file through the approved adapter', { timeout: 60000 }, (t) => measured(t, 'document-retrieval', async (measure) => {
  const work = lab(t);
  const lines = ['region,month,product,revenue_cents'];
  for (const region of ['north', 'south', 'east', 'west', 'central', 'coastal']) {
    for (const month of ['2024-07', '2024-08', '2024-09']) {
      for (const product of ['hardware', 'services', 'support']) lines.push([region, month, product, randomInt(10000, 5000000)].join(','));
    }
  }
  const report = lines.join('\n') + '\n';
  assert.ok(report.length < 4096);
  const documents = work.file('documents');
  const approvedFile = work.write('documents/q3-revenue.csv', report);
  work.write('documents/payroll.csv', 'employee,salary_cents\nalex,900000\n');
  const project = 'finance';
  const located = object({ listed: boolean, digest, bytes: size });
  const fetched = object({ fetched: boolean, digest, bytes: size });
  const contracts = {
    'direct-read': command('read', object({ document: slug }), fetched),
    locate: command('read', object({ document: slug }), located),
    retrieve: command('write', object({ document: slug, expected: digest }), fetched),
  };
  const inside = (name) => {
    const target = path.resolve(documents, name);
    const relative = path.relative(documents, target);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('The document is outside the library');
    return target;
  };
  const openHost = (stateDir, calls) => application('document-store', { stateDir, project, contracts,
    dataSchema: object({ catalog: list(object({ id: slug, file: text(64), digest, bytes: size }), 8),
      retrieved: list(object({ id: slug, digest, bytes: size, content: text(4096), mission }), 8) }),
    data: { catalog: [{ id: 'q3-revenue', file: 'q3-revenue.csv', digest: sha256(report), bytes: Buffer.byteLength(report) }], retrieved: [] },
    reducers: {
      // A shortcut that bypasses the catalog. The package declares it, and this Station does not approve it.
      'direct-read': ({ data, input }) => {
        calls.push('direct-read:' + input.document);
        const bytes = fs.readFileSync(inside(input.document + '.csv'));
        return { data, output: { fetched: true, digest: sha256(bytes), bytes: bytes.length }, event: 'Read ' + input.document + ' directly' };
      },
      locate: ({ data, input }) => {
        calls.push('locate:' + input.document);
        const entry = data.catalog.find(({ id }) => id === input.document);
        return { data, output: { listed: Boolean(entry), digest: entry?.digest ?? '', bytes: entry?.bytes ?? 0 }, event: 'Looked up ' + input.document };
      },
      retrieve: ({ data, input, actor }) => {
        calls.push('retrieve:' + input.document);
        const entry = data.catalog.find(({ id }) => id === input.document);
        if (!entry) throw new Error('The document is not approved');
        const bytes = fs.readFileSync(inside(entry.file));
        const actual = sha256(bytes);
        if (actual !== entry.digest || actual !== input.expected) throw new Error('The document changed after approval');
        const retrieved = [...data.retrieved.filter(({ id }) => id !== entry.id),
          { id: entry.id, digest: actual, bytes: bytes.length, content: bytes.toString('utf8'), mission: actor.missionId }];
        return { data: { ...data, retrieved }, output: { fetched: true, digest: actual, bytes: bytes.length }, event: 'Retrieved ' + entry.id };
      },
    } });
  const document = { document: { input: 'document' } };
  const pkg = publish({ id: 'workload.document-fetch', title: 'Retrieve an approved document', app: 'document-store',
    operation: 'fetch-document', input: object({ document: slug }), output: object({ document: slug, digest, bytes: size }),
    commands: contracts, facts: { listed: 'mission', fetched: 'mission' },
    slots: { expected: { scope: 'mission', schema: digest }, digest: { scope: 'mission', schema: digest }, bytes: { scope: 'mission', schema: size } },
    actions: [
      step('direct', 'direct-read', 1, { input: document, observe: { fetched: truth('fetched') }, save: { digest: 'digest', bytes: 'bytes' } }),
      step('locate', 'locate', 1, { input: document, observe: { listed: truth('listed') }, save: { expected: 'digest' } }),
      step('retrieve', 'retrieve', 2, { requires: { listed: true }, input: { ...document, expected: { slot: 'expected' } },
        observe: { fetched: truth('fetched') }, save: { digest: 'digest', bytes: 'bytes' } }),
    ],
    goal: { fetched: true }, result: { ...document, digest: { slot: 'digest' }, bytes: { slot: 'bytes' } } });
  const input = { document: 'q3-revenue' };
  // With every declared adapter approved, the planner would take the cheaper shortcut.
  assert.equal((await testAgentPackage(pkg.record, { project, operation: pkg.operation, input, state: {} })).action.name, 'direct-read');

  const node = work.station('Library', openHost);
  const { id, record, journal } = await runWorkload(work, node, pkg,
    { project, input, allow: ['locate', 'retrieve'], procedure: 'quarterly-report-fetch', title: 'Fetch the quarterly revenue report' }, measure);
  assert.deepEqual(record.payload.run.result.output, { document: 'q3-revenue', digest: sha256(report), bytes: Buffer.byteLength(report) });
  assert.deepEqual(node.calls, ['locate:q3-revenue', 'retrieve:q3-revenue']);
  assert.deepEqual(journal, ['locate', 'retrieve', 'fetch-document']);

  const stored = (await node.reopen()).snapshot(project);
  assert.equal(stored.revision, 2);
  assert.deepEqual(stored.receipts.map(({ command: name }) => name), ['locate', 'retrieve']);
  assert.deepEqual(stored.data.retrieved, [{ id: 'q3-revenue', digest: sha256(report), bytes: Buffer.byteLength(report), content: report, mission: id }]);
  assert.equal(stored.data.retrieved[0].content, fs.readFileSync(approvedFile, 'utf8'));
}));

test('a routine sales reconciliation closes a missing-record gap without duplicate effects', { timeout: 60000 }, (t) => measured(t, 'sales-reconciliation', async (measure) => {
  const work = lab(t);
  const skus = ['anchor', 'beacon', 'cobalt', 'delta', 'ember'];
  const sales = Array.from({ length: 100 }, (_, index) => ({ id: 'txn-' + String(index + 1).padStart(4, '0'),
    sku: skus[index % skus.length], cents: randomInt(100, 250000) }));
  const missing = sales[41];
  // Re-sent rows, including the missing transaction twice and one transaction three times.
  const rows = [...sales, ...[3, 12, 17, 42, 42, 58, 64, 77, 77, 88, 99, 100].map((n) => sales[n - 1])];
  for (let i = rows.length - 1; i > 0; i -= 1) {
    const j = randomInt(i + 1);
    [rows[i], rows[j]] = [rows[j], rows[i]];
  }
  const csv = ['transaction_id,sku,amount_cents', ...rows.map(({ id: txn, sku, cents }) => [txn, sku, cents].join(','))].join('\n') + '\n';
  const batches = { 'sales-2024-06': work.write('exports/sales-2024-06.csv', csv) };
  const source = sha256(csv);
  const project = 'ledger';
  const pages = (records) => {
    const sorted = [...records].sort(byId);
    return Array.from({ length: Math.ceil(sorted.length / 50) }, (_, page) => sorted.slice(page * 50, page * 50 + 50));
  };
  const ledgerDigest = (records) => sha256(JSON.stringify([...records].sort(byId).map(({ id: txn, sku, cents }) => [txn, sku, cents])));
  function readBatch(batch) {
    if (!Object.hasOwn(batches, batch)) throw new Error('Unknown sales batch');
    const bytes = fs.readFileSync(batches[batch]);
    const [header, ...body] = bytes.toString('utf8').split('\n');
    if (header !== 'transaction_id,sku,amount_cents' || body.pop() !== '') throw new Error('Unexpected sales export format');
    const parsed = body.map((line) => {
      const match = /^(txn-\d{4}),([a-z]{1,16}),(\d{1,7})$/.exec(line);
      if (!match) throw new Error('Malformed sales row');
      return { id: match[1], sku: match[2], cents: Number(match[3]) };
    });
    const distinct = new Map();
    let consistent = true;
    for (const row of parsed) {
      const seen = distinct.get(row.id);
      if (!seen) distinct.set(row.id, row);
      else if (seen.sku !== row.sku || seen.cents !== row.cents) consistent = false;
    }
    return { digest: sha256(bytes), rows: parsed.length, distinct, consistent };
  }
  const contracts = {
    audit: command('read', object({ batch: slug }), object({ balanced: boolean, records: count, cents: amount, ledger: digest, reconciled: count })),
    scan: command('read', object({ batch: slug }), object({ consistent: boolean, digest, rows: count, distinct: count, missing: count })),
    backfill: command('write', object({ batch: slug, digest }), object({ applied: boolean, inserted: count, records: count })),
  };
  const sale = object({ id: text(16), sku: text(16), cents: integer(10000000) });
  const openHost = (stateDir, calls) => application('sales-ledger', { stateDir, project, contracts,
    dataSchema: object({ ledger: list(list(sale, 64), 8), reconciled: list(object({ id: text(16), source: digest, mission }), 64) }),
    data: { ledger: pages(sales.filter(({ id: txn }) => txn !== missing.id)), reconciled: [] },
    reducers: {
      audit: ({ data, input }) => {
        calls.push('audit');
        const { distinct } = readBatch(input.batch);
        const ledger = data.ledger.flat();
        const balanced = new Set(ledger.map(({ id: txn }) => txn)).size === ledger.length && ledger.length === distinct.size &&
          ledger.every(({ id: txn, sku, cents }) => distinct.get(txn)?.sku === sku && distinct.get(txn).cents === cents);
        return { data, output: { balanced, records: ledger.length, cents: ledger.reduce((sum, row) => sum + row.cents, 0),
          ledger: ledgerDigest(ledger), reconciled: data.reconciled.length },
        event: balanced ? 'The ledger matches the sales export' : 'The ledger differs from the sales export' };
      },
      scan: ({ data, input }) => {
        calls.push('scan');
        const batch = readBatch(input.batch);
        const held = new Set(data.ledger.flat().map(({ id: txn }) => txn));
        return { data, output: { consistent: batch.consistent, digest: batch.digest, rows: batch.rows, distinct: batch.distinct.size,
          missing: [...batch.distinct.keys()].filter((txn) => !held.has(txn)).length }, event: 'Scanned the sales export' };
      },
      backfill: ({ data, input, actor }) => {
        calls.push('backfill');
        const batch = readBatch(input.batch);
        if (batch.digest !== input.digest || !batch.consistent) throw new Error('The sales export changed or conflicts with itself');
        const ledger = data.ledger.flat();
        const held = new Set(ledger.map(({ id: txn }) => txn));
        const added = [...batch.distinct.values()].filter(({ id: txn }) => !held.has(txn));
        const reconciled = [...data.reconciled, ...added.map(({ id: txn }) => ({ id: txn, source: batch.digest, mission: actor.missionId }))];
        return { data: { ledger: pages([...ledger, ...added]), reconciled },
          output: { applied: true, inserted: added.length, records: ledger.length + added.length }, event: 'Backfilled ' + added.length + ' sales records' };
      },
    } });
  const batch = { batch: { input: 'batch' } };
  const totals = { records: 'records', cents: 'cents', ledger: 'ledger', reconciled: 'reconciled' };
  const pkg = publish({ id: 'workload.sales-reconcile', title: 'Reconcile a sales export with the ledger', app: 'sales-ledger',
    operation: 'reconcile-sales', input: object({ batch: slug }),
    output: object({ source: digest, records: count, cents: amount, ledger: digest, reconciled: count }),
    commands: contracts, facts: { balanced: 'host', consistent: 'host', backfilled: 'mission' },
    slots: { source: { scope: 'mission', schema: digest }, records: { scope: 'mission', schema: count }, cents: { scope: 'mission', schema: amount },
      ledger: { scope: 'mission', schema: digest }, reconciled: { scope: 'mission', schema: count } },
    actions: [
      step('check', 'audit', 1, { input: batch, observe: { balanced: truth('balanced') }, save: totals }),
      step('scan', 'scan', 1, { input: batch, observe: { consistent: truth('consistent') }, save: { source: 'digest' } }),
      step('backfill', 'backfill', 2, { requires: { consistent: true }, input: { ...batch, digest: { slot: 'source' } },
        observe: { backfilled: truth('applied') } }),
      step('verify', 'audit', 1, { requires: { backfilled: true }, input: batch, observe: { balanced: truth('balanced') }, save: totals }),
    ],
    goal: { balanced: true },
    result: { source: { slot: 'source' }, records: { slot: 'records' }, cents: { slot: 'cents' }, ledger: { slot: 'ledger' },
      reconciled: { slot: 'reconciled' } } });

  const node = work.station('Ledger', openHost);
  const { id, record, journal } = await runWorkload(work, node, pkg,
    { project, input: { batch: 'sales-2024-06' }, procedure: 'monthly-sales-reconcile', title: 'Reconcile the monthly sales export' }, measure);
  const total = sales.reduce((sum, row) => sum + row.cents, 0);
  assert.deepEqual(record.payload.run.result.output, { source, records: 100, cents: total, ledger: ledgerDigest(sales), reconciled: 1 });
  assert.deepEqual(node.calls, ['audit', 'scan', 'backfill', 'audit']);
  assert.deepEqual(journal, ['audit', 'scan', 'backfill', 'audit', 'reconcile-sales']);

  const reopened = await node.reopen();
  const stored = reopened.snapshot(project);
  assert.equal(stored.revision, 4);
  assert.deepEqual(stored.receipts.map(({ command: name }) => name), ['audit', 'scan', 'backfill', 'audit']);
  assert.equal(stored.receipts[0].output.balanced, false);
  assert.equal(stored.receipts[0].output.records, 99);
  assert.deepEqual(stored.receipts[1].output, { consistent: true, digest: source, rows: 112, distinct: 100, missing: 1 });
  assert.deepEqual(stored.receipts[2].output, { applied: true, inserted: 1, records: 100 });
  const ledger = stored.data.ledger.flat();
  assert.equal(new Set(ledger.map(({ id: txn }) => txn)).size, 100);
  assert.deepEqual(ledger, sales);
  assert.deepEqual(stored.data.reconciled, [{ id: missing.id, source, mission: id }]);

  // Replaying the committed write under its operation ID returns the saved receipt and changes nothing.
  const write = stored.receipts[2];
  const replay = await reopened.execute({ project, command: 'backfill', key: write.key, input: { batch: 'sales-2024-06', digest: source }, actor: write.actor });
  assert.equal(replay.cached, true);
  assert.deepEqual(replay.output, write.output);
  assert.equal(node.calls.length, 4);
  const after = reopened.snapshot(project);
  assert.equal(after.revision, 4);
  assert.deepEqual(after.data, stored.data);
  assert.equal(sha256(fs.readFileSync(batches['sales-2024-06'])), source);
}));
