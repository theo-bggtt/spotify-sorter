import test from 'node:test';
import assert from 'node:assert/strict';
import { createToggler } from '../js/toggle.js';

const T = 'spotify:track:1';

function deferred() {
  let resolve, reject;
  const promise = new Promise((a, b) => { resolve = a; reject = b; });
  return { promise, resolve, reject };
}

function setup(initial = {}) {
  const state = new Map(Object.entries(initial).map(([k, v]) => [k, new Set(v)]));
  const snapshots = [];
  const library = {
    has: (p, u) => state.get(p)?.has(u) ?? false,
    setMember: (p, u, m) => { if (!state.has(p)) state.set(p, new Set()); m ? state.get(p).add(u) : state.get(p).delete(u); },
    confirmSnapshot: (p, s) => snapshots.push([p, s]),
  };
  const calls = [];
  const gates = [];
  const mk = (kind) => (_api, p, u) => { calls.push([kind, p, u]); const d = deferred(); gates.push(d); return d.promise; };
  const spotify = { addToPlaylist: mk('add'), removeFromPlaylist: mk('remove') };
  const changes = { n: 0 };
  const errors = [];
  const toggler = createToggler({ api: {}, library, spotify, onChange: () => changes.n++, onError: (e, ctx) => errors.push([e, ctx]) });
  return { toggler, library, calls, gates, changes, errors, snapshots };
}

test('toggling a non-member adds it, optimistically', async () => {
  const { toggler, library, calls, gates, snapshots } = setup();
  const p = toggler.toggle('A', T);
  assert.equal(library.has('A', T), true);
  assert.equal(toggler.isPending('A', T), true);
  gates[0].resolve({ snapshot_id: 'S2' });
  await p;
  assert.deepEqual(calls, [['add', 'A', T]]);
  assert.equal(toggler.isPending('A', T), false);
  assert.equal(library.has('A', T), true);
  assert.deepEqual(snapshots, [['A', 'S2']]);
});

test('toggling a member removes it', async () => {
  const { toggler, library, calls, gates } = setup({ A: [T] });
  const p = toggler.toggle('A', T);
  assert.equal(library.has('A', T), false);
  gates[0].resolve(null);
  await p;
  assert.deepEqual(calls, [['remove', 'A', T]]);
});

test('a second toggle on the same pair while pending is ignored', async () => {
  const { toggler, library, calls, gates } = setup();
  const p = toggler.toggle('A', T);
  await toggler.toggle('A', T);
  assert.equal(calls.length, 1);
  assert.equal(library.has('A', T), true);
  gates[0].resolve(null);
  await p;
});

test('a failed call rolls back and reports the error', async () => {
  const { toggler, library, gates, errors, changes } = setup({ A: [T] });
  const p = toggler.toggle('A', T);
  const boom = new Error('boom');
  gates[0].reject(boom);
  await p;
  assert.equal(library.has('A', T), true);
  assert.equal(toggler.isPending('A', T), false);
  assert.equal(errors[0][0], boom);
  assert.deepEqual(errors[0][1], { playlistId: 'A', uri: T, wasMember: true });
  assert.ok(changes.n >= 2);
});

test('non-track URIs are refused without any call', async () => {
  const { toggler, library, calls } = setup();
  await toggler.toggle('A', 'spotify:episode:9');
  await toggler.toggle('A', 'spotify:local:x');
  await toggler.toggle('A', undefined);
  assert.equal(calls.length, 0);
  assert.equal(library.has('A', 'spotify:episode:9'), false);
});

test('pending on one playlist does not block another', async () => {
  const { toggler, calls, gates } = setup();
  const a = toggler.toggle('A', T);
  const b = toggler.toggle('B', T);
  assert.equal(calls.length, 2);
  gates.forEach((g) => g.resolve(null));
  await Promise.all([a, b]);
});
