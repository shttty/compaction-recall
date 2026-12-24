import '../../fixtures/isolated-agent-dir.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createStore } from '../../../src/sqlite/sqlite-store.mjs';
import { tokenize } from '../../../src/sqlite/sqlite-lexical.mjs';
import { createWorkerEngine } from '../../../src/worker/default-worker-engine.mjs';
import { SQLiteBackgroundIndex } from '../../../src/worker/sqlite-background-index.mjs';
import { StageTiming } from '../../../src/observability/timing.mjs';
import { registerIndexLifecycle } from '../../../src/extension/index-lifecycle.ts';
import { loadRecallConfig } from '../../../src/extension/recall-config.mjs';
import { compact, initialBranch, msg, stamp } from '../../fixtures/corpus.mjs';

const manual = surfaces => ({ concepts: [surfaces] });
const kinds = timer => timer.events.filter(event => event.stage === 'worker_maintenance').map(event => event.kind);
const document = (id, text, sourcePosition) => ({ id, text, sourcePosition, role: 'user', date: stamp.slice(0, 10), timestamp: stamp });
const documents = ['orchard harvest map', 'orchard bees and flowers', 'silver lake orchard', '杭州西湖 orchard 步道']
  .map((text, at) => document(`d${at}`, text, at));
const rows = store => store.match.all('tokens : "orchard"', -1, 0).map(row => [store.corpus[row.rowid - 1].id, row.score]);

test('new messages wait outside search until compaction moves them, without rebuilding the index', async () => {
  const timer = new StageTiming();
  const index = new SQLiteBackgroundIndex({ timer });
  const live = [...initialBranch([msg('a', 'needle compacted')]), msg('new', 'needle prewarmed')];
  try {
    await index.prepare(live, { preindexLive: true });
    const worker = index.worker;
    assert.deepEqual((await index.queryRanked('needle?????', live)).results.map(row => row.id), ['ma']);
    assert.deepEqual((await index.queryPage(manual(['needle']), live)).ids, ['ma']);
    assert.deepEqual((await index.queryPage(manual(['needle']), live, { includeUncompacted: true })).ids, ['mnew', 'ma']);
    const compacted = [...live, msg('tail', 'retained'), compact('c2', 'mtail')];
    assert.deepEqual((await index.queryPage(manual(['needle']), compacted)).ids.sort(), ['ma', 'mnew']);
    assert.deepEqual(kinds(timer).filter(kind => kind === 'build_or_rebuild').length, 2); // The first build only.
    assert.equal(index.worker, worker);
  } finally { await index.dispose(); }
});

test('nothing compacted means nothing to find, unless everything is asked for', async () => {
  const index = new SQLiteBackgroundIndex();
  const branch = [msg('a', 'needle only live')];
  try {
    await index.prepare(branch, { preindexLive: true });
    assert.deepEqual((await index.queryRanked('needle?????', branch)).results, []);
    assert.equal((await index.queryPage(manual(['needle']), branch)).total, 0);
    assert.deepEqual((await index.queryPage(manual(['needle']), branch, { includeUncompacted: true })).ids, ['ma']);
  } finally { await index.dispose(); }
});

test('a search of everything lists verbatim matches first, then newest first, one row per text', async () => {
  const index = new SQLiteBackgroundIndex();
  const branch = [
    msg('old', 'alpha beta gamma'), msg('swapped', 'beta alpha'), msg('twice-old', 'same alpha beta'),
    msg('apart', 'alpha and beta'), compact('c', 'mapart'), msg('twice-new', 'same alpha beta'),
  ];
  const search = async (query, options = {}) => index.queryPage(query, branch, options);
  try {
    await index.prepare(branch, { preindexLive: true });
    const query = manual(['alpha beta']);
    assert.deepEqual((await search(query)).ids.sort(), ['mold', 'mswapped', 'mtwice-old']);
    const all = await search(query, { includeUncompacted: true });
    assert.deepEqual([all.total, all.ids], [4, ['mtwice-new', 'mold', 'mapart', 'mswapped']]);
    const second = await search(query, { includeUncompacted: true, limit: 3, offset: 3 });
    assert.deepEqual([second.total, second.ids, second.page.details.nextOffset], [4, ['mswapped'], null]);
    assert.deepEqual((await search({ ...query, exclude: ['gamma'] }, { includeUncompacted: true })).ids, ['mtwice-new', 'mapart', 'mswapped']);
  } finally { await index.dispose(); }
});

test('moving the boundary reuses the words and gives the rows a fresh build gives', () => {
  let calls = 0;
  const counting = text => { calls++; return tokenize(text); };
  const store = createStore(documents, counting, 1);
  for (const boundary of [1, 3, 4]) {
    store.update([], boundary);
    const fresh = createStore(documents.slice(0, boundary), tokenize, boundary);
    assert.deepEqual(rows(store), rows(fresh));
    assert.equal(store.count.get('tokens : "orchard"').total, boundary);
    fresh.close();
  }
  assert.equal(calls, documents.length);
  store.close();
});

test('a failed update leaves both tables as they were', () => {
  const failing = text => { if (text === 'boom') throw new Error('synthetic failure'); return tokenize(text); };
  const store = createStore(documents, failing, 1);
  const before = rows(store);
  assert.throws(() => store.update([document('boom', 'boom', 4)], 3), /synthetic failure/);
  assert.deepEqual(rows(store), before);
  const late = document('late', 'orchard late', 4);
  store.update([late], 3);
  const fresh = createStore([...documents, late], tokenize, 3);
  assert.deepEqual(rows(store), rows(fresh));
  assert.equal(store.count.get('tokens : "orchard"').total, 3);
  store.close(); fresh.close();
});

test('the index survives a forward boundary only; moving it back, editing or another branch rebuilds', () => {
  const engine = createWorkerEngine({ jieba: false });
  const timer = new StageTiming();
  const entry = (id, text, sourcePosition) => ({ type: 'message', id, sourcePosition, timestamp: stamp, message: { role: 'user', content: text } });
  const entries = [entry('a', 'needle one', 0), entry('b', 'needle two', 1), entry('c', 'needle three', 2)];
  const commit = (next, eligibleCount) => {
    engine.commit(next, { eligibleCount, append: true, timer });
    return [kinds(timer).at(-1), engine.query(manual(['needle']), { mode: 'manual', options: { queryDeadlineAt: Infinity } }).results.map(row => row.id).sort()];
  };
  assert.deepEqual(commit(entries, 1), ['build_or_rebuild', ['a']]);
  assert.deepEqual(commit(entries, 3), ['incremental_update', ['a', 'b', 'c']]);
  assert.deepEqual(commit(entries, 3), ['activation', ['a', 'b', 'c']]);
  assert.deepEqual(commit(entries, 2), ['build_or_rebuild', ['a', 'b']]);
  assert.deepEqual(commit([entry('a', 'needle edited', 0), ...entries.slice(1)], 2), ['build_or_rebuild', ['a', 'b']]);
  assert.deepEqual(commit([entry('other', 'needle branch', 0)], 1), ['build_or_rebuild', ['other']]);
  engine.dispose();
});

const writes = rpc => rpc.mock.calls.map(call => call.arguments[0]).filter(type => type !== 'query');

test('by default each exchange and tool batch reaches the index at once, and tool-only rounds write nothing', async t => {
  const hooks = new Map();
  const index = registerIndexLifecycle({ on: (name, hook) => hooks.set(name, hook) }, loadRecallConfig());
  const rpc = t.mock.method(index, 'rpc');
  let branch = initialBranch([msg('old', 'needle old')]);
  const ctx = { sessionManager: { getBranch: () => branch } };
  const say = (id, role, ...content) => ({ ...msg(id, '', role), message: { role, content, stopReason: 'stop', timestamp: 0 } });
  const text = value => ({ type: 'text', text: value });
  const call = { type: 'toolCall', id: 'call', name: 'read', arguments: {} };
  const add = (...entries) => { branch = [...branch, ...entries]; return entries; };
  /** Run a hook, then whatever prewarm it scheduled. */
  const emit = async (type, fields = {}) => {
    hooks.get(type)({ type, ...fields }, ctx);
    await new Promise(resolve => setImmediate(resolve));
    await index.preparation;
  };
  const toolBatch = entries => emit('turn_end', { message: entries[0].message, messageEntryId: entries[0].id, toolResults: [entries[1].message], outcome: 'completed' });
  const indexed = async () => (await index.queryPage(manual(['needle']), branch, { includeUncompacted: true })).ids.sort();
  try {
    await emit('session_start', { reason: 'startup' });
    const [ask, answer] = add(say('ask', 'user', text('needle question')), say('answer', 'assistant', text('needle answer')));
    await emit('message_end', { message: ask.message });
    await emit('agent_end', { messages: [ask.message, answer.message] });
    assert.deepEqual(await indexed(), ['manswer', 'mask', 'mold']);

    await toolBatch(add(say('batch', 'assistant', text('needle before the tool'), call), say('result', 'toolResult', text('needle output'))));
    assert.deepEqual(await indexed(), ['manswer', 'mask', 'mbatch', 'mold']);

    const worker = index.worker;
    rpc.mock.resetCalls();
    await toolBatch(add(say('silent', 'assistant', call), say('silent-result', 'toolResult', text('needle output'))));
    assert.deepEqual(writes(rpc), []);

    add(say('after', 'assistant', text('needle after the tool')));
    await emit('message_end', { message: ask.message });
    await emit('agent_end', { messages: branch.slice(-1).map(entry => entry.message) });
    assert.deepEqual(writes(rpc), ['begin', 'batch', 'commit']);
    assert.equal(rpc.mock.calls[0].arguments[1].append, true);
    assert.equal(index.worker, worker);
    assert.deepEqual(await indexed(), ['mafter', 'manswer', 'mask', 'mbatch', 'mold']);

    // A boundary that moves over tool-only entries is still written.
    rpc.mock.resetCalls();
    add(say('quiet', 'assistant', call), msg('tail', 'retained'), compact('c2', 'mtail'));
    await emit('session_compact');
    assert.deepEqual((await index.queryPage(manual(['needle']), branch)).ids.sort(), ['mafter', 'manswer', 'mask', 'mbatch', 'mold']);
  } finally { await hooks.get('session_shutdown')(); }
});

test('a tool-only round during a build neither writes nor restarts it', async t => {
  const index = new SQLiteBackgroundIndex();
  const rpc = t.mock.method(index, 'rpc');
  const base = initialBranch([msg('a', 'needle first')]);
  const silent = { ...msg('silent', '', 'assistant'), message: { role: 'assistant', content: [{ type: 'toolCall', id: 'c', name: 'read', arguments: {} }], timestamp: 0 } };
  try {
    const building = index.prepare(base, { preindexLive: true });
    await Promise.all([building, index.prepare([...base, silent], { preindexLive: true })]);
    assert.deepEqual(writes(rpc), ['begin', 'batch', 'commit']);
  } finally { await index.dispose(); }
});

test('a search of everything waits for the append in flight', async () => {
  const index = new SQLiteBackgroundIndex();
  const first = initialBranch([msg('a', 'needle first')]);
  const next = [...first, msg('new', 'needle second')];
  try {
    await index.prepare(first, { preindexLive: true });
    void index.prepare(next, { preindexLive: true });
    assert.deepEqual((await index.queryPage(manual(['needle']), next, { includeUncompacted: true })).ids, ['mnew', 'ma']);
  } finally { await index.dispose(); }
});
