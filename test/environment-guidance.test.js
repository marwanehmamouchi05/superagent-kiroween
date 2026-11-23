import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { openStationProfile } from '../sdk/index.js';
import { approvedGuidance, guideAction } from '../src/environment/guidance.js';

test('repository guidance is bound to its approved source and remains disabled after reopening', async () => {
  const temp = fs.realpathSync(os.tmpdir());
  const root = fs.mkdtempSync(path.join(temp, 'superagent-guide-'));
  const op = openStationProfile(root, { init: 'Guidance verification' });
  const text = 'Prefer a small independently tested edit.\n';
  const sha256 = createHash('sha256').update(text).digest('hex');
  const config = { id: 'review', repository: 'https://github.com/example/review', commit: 'a'.repeat(40),
    file: 'guide.md', sha256, license: 'MIT' };
  const fetchImpl = (url, options) => {
    assert.equal(url, `https://raw.githubusercontent.com/example/review/${config.commit}/guide.md`);
    assert.equal(options.redirect, 'error');
    return new Response(text);
  };
  const action = (name, data) => guideAction(root, name, data, { fetchImpl });
  const ref = { id: config.id, sha256 };
  try {
    await assert.rejects(action('guide-preview', { ...config, file: '../guide.md' }), { code: 'GUIDANCE' });
    await assert.rejects(action('guide-preview', { ...config, sha256: '0'.repeat(64) }), { code: 'GUIDANCE' });
    const preview = await action('guide-preview', config);
    const changed = structuredClone(preview);
    changed.payload.guide.text = 'Changed content';
    await assert.rejects(action('guide-approve', { preview: changed }), { code: 'GUIDANCE' });
    await action('guide-approve', { preview });
    assert.equal(approvedGuidance(openStationProfile(root), ref).text, text);
    assert.equal((await action('guide-list', {}))[0].text, undefined);
    await action('guide-disable', ref);
    assert.throws(() => approvedGuidance(op, ref), { code: 'GUIDANCE' });
    assert.equal((await action('guide-list', {}))[0].enabled, false);
    await action('guide-approve', { preview });
    assert.equal(approvedGuidance(op, ref).text, text);
  } finally {
    const safe = fs.realpathSync(root);
    if (path.dirname(safe) === temp && path.basename(safe).startsWith('superagent-guide-')) {
      fs.rmSync(safe, { recursive: true, force: true, maxRetries: 3 });
    }
  }
});
