import test from 'node:test';
import assert from 'node:assert/strict';
import { randomVerifier, challengeFor } from '../js/pkce.js';

test('challengeFor matches the RFC 7636 vector', async () => {
  assert.equal(
    await challengeFor('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk'),
    'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
  );
});

test('randomVerifier is 64 unreserved chars and random', () => {
  const a = randomVerifier();
  assert.equal(a.length, 64);
  assert.match(a, /^[A-Za-z0-9\-._~]+$/);
  assert.notEqual(a, randomVerifier());
});
