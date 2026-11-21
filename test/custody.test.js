import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { canonical } from '../src/station.js';
import { appendCustody, recordDigest, verifyCustody, MAX_HOPS } from '../src/custody.js';

const AGENT_ID = '11111111-2222-4333-8444-555555555555';
const PERMIT_1 = 'a'.repeat(64);
const PERMIT_2 = 'b'.repeat(64);

function station() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  return { privateKey, wire: publicKey.export({ type: 'spki', format: 'der' }).toString('base64') };
}

function sign(payload, privateKey) {
  const signature = crypto.sign(null, Buffer.from(canonical(payload)), privateKey).toString('base64');
  return { payload, signature };
}

function passportFor(a) {
  return sign({ type: 'passport', agentId: AGENT_ID, issuerPublicKey: a.wire }, a.privateKey);
}

test('empty root: holder is the issuer and head is the passport digest', () => {
  const a = station();
  const passport = passportFor(a);
  const result = verifyCustody(passport);
  assert.equal(result.passport.agentId, AGENT_ID);
  assert.equal(result.holder, a.wire);
  assert.equal(result.head, recordDigest(passport));
  assert.match(result.head, /^[0-9a-f]{64}$/);
  assert.deepEqual(verifyCustody(passport, []), result);
});

test('A to B to A returns custody to the issuer with a linked head', () => {
  const a = station();
  const b = station();
  const passport = passportFor(a);

  const hops1 = appendCustody(passport, [], { to: b.wire, permit: PERMIT_1, privateKey: a.privateKey });
  assert.equal(hops1.length, 1);
  const mid = verifyCustody(passport, hops1);
  assert.equal(mid.holder, b.wire);
  assert.equal(hops1[0].payload.prior, recordDigest(passport));

  const hops2 = appendCustody(passport, hops1, { to: a.wire, permit: PERMIT_2, privateKey: b.privateKey });
  assert.notEqual(hops2, hops1);
  assert.equal(hops1.length, 1, 'input array is not modified');
  assert.equal(hops2.length, 2);
  assert.equal(hops2[1].payload.prior, recordDigest(hops1[0]));

  const end = verifyCustody(passport, hops2);
  assert.equal(end.holder, a.wire);
  assert.equal(end.head, recordDigest(hops2[1]));
  assert.equal(end.passport.agentId, AGENT_ID);
});

test('missing hop is rejected', () => {
  const a = station();
  const b = station();
  const passport = passportFor(a);
  const hops1 = appendCustody(passport, [], { to: b.wire, permit: PERMIT_1, privateKey: a.privateKey });
  const hops2 = appendCustody(passport, hops1, { to: a.wire, permit: PERMIT_2, privateKey: b.privateKey });

  assert.throws(() => verifyCustody(passport, hops2.slice(1)), (e) => e.code === 'CUSTODY');
  // Dropping the first hop also breaks the holder signature check.
  assert.throws(() => verifyCustody(passport, [hops2[1], hops2[0]]), (e) => e.code === 'CUSTODY');
});

test('tampered hop is rejected', () => {
  const a = station();
  const b = station();
  const passport = passportFor(a);
  const hops = appendCustody(passport, [], { to: b.wire, permit: PERMIT_1, privateKey: a.privateKey });

  const changedPermit = structuredClone(hops);
  changedPermit[0].payload.permit = PERMIT_2;
  assert.throws(() => verifyCustody(passport, changedPermit), (e) => e.code === 'CUSTODY');

  const changedTarget = structuredClone(hops);
  changedTarget[0].payload.to = station().wire;
  assert.throws(() => verifyCustody(passport, changedTarget), (e) => e.code === 'CUSTODY');

  // A tampered passport fails as an identity error.
  const badPassport = structuredClone(passport);
  badPassport.payload.agentId = '00000000-0000-4000-8000-000000000000';
  assert.throws(() => verifyCustody(badPassport, []), (e) => e.code === 'IDENTITY');
});

test('wrong signer is rejected on append and on verify', () => {
  const a = station();
  const b = station();
  const c = station();
  const passport = passportFor(a);

  assert.throws(
    () => appendCustody(passport, [], { to: b.wire, permit: PERMIT_1, privateKey: c.privateKey }),
    (e) => e.code === 'CUSTODY',
  );

  // A hop correctly formed but signed by someone other than the holder.
  const forged = [
    sign(
      {
        type: 'custody',
        version: 1,
        agentId: AGENT_ID,
        index: 1,
        prior: recordDigest(passport),
        to: b.wire,
        permit: PERMIT_1,
      },
      c.privateKey,
    ),
  ];
  assert.throws(() => verifyCustody(passport, forged), (e) => e.code === 'CUSTODY');

  // After A hands to B, A can no longer sign the next hop.
  const hops = appendCustody(passport, [], { to: b.wire, permit: PERMIT_1, privateKey: a.privateKey });
  assert.throws(
    () => appendCustody(passport, hops, { to: c.wire, permit: PERMIT_2, privateKey: a.privateKey }),
    (e) => e.code === 'CUSTODY',
  );
});

test('same-key hop, invalid key, bad permit, and over-long chains are rejected', () => {
  const a = station();
  const b = station();
  const passport = passportFor(a);

  assert.throws(
    () => appendCustody(passport, [], { to: a.wire, permit: PERMIT_1, privateKey: a.privateKey }),
    (e) => e.code === 'CUSTODY',
  );
  assert.throws(
    () => appendCustody(passport, [], { to: 'not-a-key', permit: PERMIT_1, privateKey: a.privateKey }),
    (e) => e.code === 'CUSTODY',
  );
  assert.throws(
    () => appendCustody(passport, [], { to: b.wire, permit: 'A'.repeat(64), privateKey: a.privateKey }),
    (e) => e.code === 'CUSTODY',
  );

  // A hand-signed hop to the same key is rejected by verify too.
  const same = [
    sign(
      {
        type: 'custody',
        version: 1,
        agentId: AGENT_ID,
        index: 1,
        prior: recordDigest(passport),
        to: a.wire,
        permit: PERMIT_1,
      },
      a.privateKey,
    ),
  ];
  assert.throws(() => verifyCustody(passport, same), (e) => e.code === 'CUSTODY');

  assert.throws(() => verifyCustody(passport, new Array(MAX_HOPS + 1).fill({})), (e) => e.code === 'CUSTODY');
});
