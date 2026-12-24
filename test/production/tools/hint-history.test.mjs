import '../../fixtures/isolated-agent-dir.mjs';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Worker } from 'node:worker_threads';
import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } from '@earendil-works/pi-coding-agent';
import register from '../../../src/index.ts';
import { formatLocatorRows } from '../../../src/history/locator.mjs';
import { startStub } from '../../fixtures/openai-stub.mjs';

const WORDS = ['quasar', 'nebula', 'orchard', 'harvest', 'saturn', 'jupiter'];
const FOLLOW_UP = '那这个怎么办呢'; // No usable word of its own: borrows from the previous user messages.
const textOf = message => typeof message.content === 'string' ? message.content : (message.content ?? []).map(block => block.text ?? '').join('');
const isHint = text => text.startsWith('<compacted-history-hints>');
const hintIds = text => [...text.matchAll(/"id":"([^"]+)"/g)].map(match => match[1]);
const userMessage = content => ({ role: 'user', content, timestamp: Date.now() });

/** A real SDK session over one compacted record per word, talking to the loopback stub. */
async function open(t, mode = 'one-at-a-time', { repeatInterval, records = WORDS.map(word => [word, `${word} evidence record`]) } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'compaction-recall-hint-'));
  const stub = await startStub();
  writeFileSync(join(root, 'models.json'), JSON.stringify({ providers: { stub: { baseUrl: `${stub.url}/v1`, api: 'openai-completions', apiKey: 'dummy',
    models: [{ id: 'stub', name: 'stub', contextWindow: 200000, maxTokens: 4096 }] } } }));
  const modelRuntime = await ModelRuntime.create({ authPath: join(root, 'auth.json'), modelsPath: join(root, 'models.json'), allowModelNetwork: false });
  const settingsManager = SettingsManager.inMemory({ compaction: { enabled: false }, cacheWarming: 'off', retry: { enabled: false }, packages: [] });
  const resourceLoader = new DefaultResourceLoader({ cwd: root, agentDir: root, settingsManager, noExtensions: true, noSkills: true,
    noPromptTemplates: true, noThemes: true, noContextFiles: true, extensionFactories: [register] });
  if (repeatInterval !== undefined) process.env.COMPACTION_RECALL_REPEAT_INTERVAL = repeatInterval;
  await resourceLoader.reload(); // The configuration is read here.
  delete process.env.COMPACTION_RECALL_REPEAT_INTERVAL;
  const manager = SessionManager.inMemory(root);
  const ids = Object.fromEntries(records.map(([key, text]) => [key, manager.appendMessage(userMessage(text))]));
  const kept = manager.appendMessage(userMessage('retained'));
  manager.appendCompaction('Earlier conversation compacted.', kept, 1000);
  const { session } = await createAgentSession({ cwd: root, agentDir: root, sessionManager: manager, settingsManager, modelRuntime, resourceLoader,
    model: modelRuntime.getModel('stub', 'stub') });
  session.setSteeringMode(mode);
  session.setFollowUpMode(mode);
  t.after(async () => {
    await session.extensionRunner.emit({ type: 'session_shutdown', reason: 'quit' });
    session.dispose();
    stub.close();
    rmSync(root, { recursive: true, force: true });
  });
  return {
    session, stub, manager, ids,
    hints: () => manager.getBranch().filter(entry => entry.type === 'custom_message' && entry.customType === 'compaction-recall'),
  };
}

/** Send `texts` as prompts, or queue them together behind one tool-calling 'ok' prompt. */
async function say(s, way, ...texts) {
  if (way === 'prompt') { for (const text of texts) await s.session.prompt(text); return; }
  const held = s.stub.hold({ tool: true });
  const run = s.session.prompt('ok');
  await held.arrived;
  for (const text of texts) {
    await s.session[way](text);
    await new Promise(resolve => setTimeout(resolve, 2)); // Queued messages are told apart by their timestamps.
  }
  held.release();
  await run;
}
/** Turns too short to be looked up. */
const pass = async (s, turns) => { for (let i = 0; i < turns; i++) await s.session.prompt('ok'); };

function stderrLines(t) {
  const lines = [], write = process.stderr.write.bind(process.stderr);
  t.mock.method(process.stderr, 'write', (chunk, ...rest) => {
    if (!String(chunk).includes('compaction-recall')) return write(chunk, ...rest);
    lines.push(String(chunk));
    return true;
  });
  return lines;
}

/** Each request appends to the previous one byte for byte, and whatever user messages it adds bring their own hints. */
function assertHintsArriveWithTheirMessages(requests, expected) {
  let seen = 0;
  for (const [at, request] of requests.entries()) {
    if (at) assert.ok(JSON.stringify(request).startsWith(JSON.stringify(requests[at - 1]).slice(0, -1)), `request ${at + 1} rewrote history`);
    const added = request.slice(at ? requests[at - 1].length : 0).filter(message => message.role === 'user').map(textOf);
    const wanted = added.filter(text => expected.has(text)).map(text => expected.get(text));
    assert.deepEqual(added.filter(isHint).flatMap(hintIds).sort(), wanted.sort(), `request ${at + 1}: ${JSON.stringify(added)}`);
    seen += wanted.length;
  }
  assert.equal(seen, expected.size);
}

for (const mode of ['one-at-a-time', 'all']) {
  test(`prompts, steers and follow-ups each get one hint, in the request that carries them (${mode})`, async t => {
    const s = await open(t, mode, { repeatInterval: '0' }); // Every lookup writes, so placement shows.
    // A follow-up queued while a tool runs waits for the loop to end, and so must its hint.
    let held = s.stub.hold({ tool: true });
    let run = s.session.prompt('look up quasar');
    await held.arrived;
    await s.session.followUp('look up harvest');
    held.release();
    await run;
    held = s.stub.hold({ tool: true });
    run = s.session.prompt('look up nebula');
    await held.arrived;
    await s.session.steer('look up orchard');
    await s.session.steer(FOLLOW_UP);
    await s.session.followUp('look up saturn');
    await s.session.followUp('look up jupiter');
    held.release();
    await run;

    const { ids } = s;
    assertHintsArriveWithTheirMessages(s.stub.requests, new Map([
      ['look up quasar', ids.quasar], ['look up harvest', ids.harvest], ['look up nebula', ids.nebula],
      ['look up orchard', ids.orchard], [FOLLOW_UP, ids.orchard], ['look up saturn', ids.saturn], ['look up jupiter', ids.jupiter],
    ]));
    assert.equal(s.hints().length, 7);
    assert.ok(s.hints().every(entry => entry.display === false));
  });
}

test('a steer queued during a failing request still arrives with its hint', async t => {
  const s = await open(t);
  const held = s.stub.hold({ error: true });
  const run = s.session.prompt('look up quasar');
  await held.arrived;
  await s.session.steer('look up nebula');
  held.release();
  await run;
  assertHintsArriveWithTheirMessages(s.stub.requests.slice(1), new Map([['look up quasar', s.ids.quasar], ['look up nebula', s.ids.nebula]]));
});

test('a steer left queued by abort() arrives with its hint on the next run', async t => {
  const s = await open(t);
  const held = s.stub.hold();
  const run = s.session.prompt('look up quasar');
  await held.arrived;
  await s.session.steer('look up nebula');
  const stopping = s.session.abort();
  held.release();
  await stopping;
  await run;
  await s.session.prompt('look up orchard');
  assertHintsArriveWithTheirMessages(s.stub.requests, new Map([
    ['look up quasar', s.ids.quasar], ['look up nebula', s.ids.nebula], ['look up orchard', s.ids.orchard],
  ]));
});

test('no match writes nothing; extension, custom and legacy records add none; hints are not searchable', async t => {
  const s = await open(t);
  const stamped = userMessage('an earlier legacy turn'); // Nothing here to borrow.
  s.manager.appendMessage(stamped);
  s.manager.appendCustomEntry('compaction-recall:hint:v1', { timestamp: stamped.timestamp, content: 'LEGACY-HINT' });
  s.session.agent.state.messages = s.manager.buildSessionContext().messages;

  await s.session.prompt('look up zeppelin');
  await s.session.sendUserMessage('look up nebula');
  await s.session.sendCustomMessage({ customType: 'other', content: 'look up orchard', display: true }, { triggerTurn: true });
  const held = s.stub.hold({ tool: true });
  const run = s.session.sendUserMessage('look up harvest');
  await held.arrived;
  await s.session.sendUserMessage('look up jupiter', { deliverAs: 'steer' });
  held.release();
  await run;
  assert.deepEqual(s.hints(), []);
  assert.doesNotMatch(JSON.stringify(s.stub.requests), /LEGACY-HINT/);

  // The same text typed by the user afterwards is not mistaken for the extension's.
  await s.session.prompt('look up jupiter');
  assert.deepEqual(s.hints().map(entry => hintIds(entry.content)), [[s.ids.jupiter]]);

  const [hint] = s.hints();
  s.manager.appendCompaction('Again.', s.manager.getLeafId(), 1000);
  const call = (name, params) => s.session.agent.state.tools.find(tool => tool.name === name).execute('hint', params);
  assert.equal((await call('history_grep', { pattern: 'compacted-history-hints' })).details.total, 0);
  assert.equal((await call('history_recall', { concepts: [['untrusted']] })).details.total, 0);
  const expanded = await call('history_expand', { id: s.manager.getEntry(hint.parentId).id, before: 0, after: 5 });
  assert.doesNotMatch(expanded.content[0].text, /compacted-history-hints/); // Not as a neighbour of its own message.
  assert.match((await call('history_expand', { id: hint.id })).content[0].text, /^No compacted entry/);
});

test('borrowed topics come from earlier user messages in context, never the current one or a hint', async t => {
  const s = await open(t, 'one-at-a-time', { repeatInterval: '0' });
  await s.session.prompt('look up quasar');
  await s.session.prompt('好的');
  await s.session.prompt(FOLLOW_UP);
  assert.deepEqual(s.hints().map(entry => hintIds(entry.content)), [[s.ids.quasar], [s.ids.quasar]]);
});

test('a dead index worker costs one message its hint, is reported, and the next message has one again', async t => {
  let kill = false;
  const post = Worker.prototype.postMessage;
  t.mock.method(Worker.prototype, 'postMessage', function (message, ...rest) {
    if (kill && message.type === 'query') { kill = false; void this.terminate(); return; }
    return post.call(this, message, ...rest);
  });
  const lines = stderrLines(t);
  const s = await open(t);
  await s.session.prompt('look up quasar');
  kill = true;
  await s.session.prompt('look up nebula');
  assert.equal(s.stub.requests.length, 2);
  assert.equal(s.stub.requests[1].map(textOf).filter(isHint).length, 1); // The earlier hint is history.
  await s.session.prompt('look up orchard');
  assert.deepEqual(s.hints().map(entry => hintIds(entry.content)), [[s.ids.quasar], [s.ids.orchard]]);
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^\d{4}-\d\d-\d\dT[\d:.]+Z compaction-recall: .*Index worker unavailable.*\n$/);
  assert.doesNotMatch(lines[0], /nebula/);
});

test('a worker that dies at startup is started at most once per user message', async t => {
  const started = new Set();
  t.mock.method(Worker.prototype, 'postMessage', function () { started.add(this); void this.terminate(); });
  const lines = stderrLines(t);
  const s = await open(t);
  for (const [at, text] of ['look up quasar', 'look up nebula'].entries()) {
    s.stub.script({ tool: true }); // Two requests in one turn.
    await s.session.prompt(text);
    assert.equal(started.size, at + 1);
    assert.equal(lines.length, at + 1);
  }
  assert.deepEqual(s.hints(), []);
});

for (const way of ['prompt', 'steer', 'followUp']) {
  for (const after of [7, 8]) {
    test(`${way}: a record hinted at turn N is ${after < 8 ? 'left out' : 'hinted again'} at turn N+${after}`, async t => {
      const s = await open(t);
      await s.session.prompt('look up quasar'); // Turn 1.
      await pass(s, way === 'prompt' ? after - 1 : after - 2); // A queued message follows one more 'ok'.
      await say(s, way, 'look up quasar'); // Turn 1 + after.
      assert.equal(s.hints().length, after < 8 ? 1 : 2);
      if (after < 8) return;
      // The repeat counts from its own message, wherever its hint was written.
      await pass(s, 6);
      await s.session.prompt('look up quasar');
      assert.equal(s.hints().length, 2);
      await s.session.prompt('look up quasar');
      assert.equal(s.hints().length, 3);
    });
  }
}

for (const way of ['steer', 'followUp']) {
  for (const mode of ['one-at-a-time', 'all']) {
    test(`messages queued together count each other, each from its own turn (${way}, ${mode})`, async t => {
      const s = await open(t, mode);
      await say(s, way, 'look up nebula', 'look up quasar', 'look up nebula'); // Turns 2 to 4.
      assert.deepEqual(s.hints().map(entry => hintIds(entry.content)), [[s.ids.nebula], [s.ids.quasar]]);
      await pass(s, 5);
      await s.session.prompt('look up quasar'); // Turn 3 + 7.
      assert.equal(s.hints().length, 2);
      await s.session.prompt('look up quasar');
      assert.equal(s.hints().length, 3);
    });
  }
}

test('a zero interval hints a record every time', async t => {
  const s = await open(t, 'one-at-a-time', { repeatInterval: '0' });
  await s.session.prompt('look up quasar');
  await s.session.prompt('look up quasar');
  assert.deepEqual(s.hints().map(entry => hintIds(entry.content)), [[s.ids.quasar], [s.ids.quasar]]);
});

test('compaction starts the count again', async t => {
  const s = await open(t);
  await s.session.prompt('look up quasar');
  await s.session.prompt('look up quasar');
  assert.equal(s.hints().length, 1);
  s.manager.appendCompaction('Again.', s.manager.getLeafId(), 1000);
  await s.session.prompt('look up quasar');
  assert.equal(s.hints().length, 2);
  assert.ok(hintIds(s.hints()[1].content).includes(s.ids.quasar));
});

test('recent records leave the top five without backfill, and an empty hint is not written', async t => {
  const words = ['amber', 'birch', 'coral', 'delta', 'ember', 'lantern']; // Equal ranks, so the newest come first.
  const s = await open(t, 'one-at-a-time', { records: words.map(word => [word, `comet evidence ${word}`]) });
  await s.session.prompt('look up lantern');
  await s.session.prompt('look up comet');
  await s.session.prompt('look up comet');
  const { ids } = s;
  assert.deepEqual(s.hints().map(entry => hintIds(entry.content)), [[ids.lantern], [ids.ember, ids.delta, ids.coral, ids.birch]]);
  const recall = s.session.agent.state.tools.find(tool => tool.name === 'history_recall');
  assert.match((await recall.execute('hint', { concepts: [['lantern']] })).content[0].text, new RegExp(ids.lantern));
});

// Releases before the repeat interval wrote no details, and OMP appends one hint after the messages it delivers together.
const LAYOUTS = {
  'after its message': (s, user, hint) => { user('look up quasar'); hint(); },
  'before its message': (s, user, hint) => {
    s.manager.appendMessage({ role: 'assistant', content: [{ type: 'text', text: 'reply' }], api: 'openai-completions', provider: 'stub', model: 'stub',
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      stopReason: 'stop', timestamp: Date.now() });
    hint();
    user('look up quasar');
  },
  'after a delivered batch': (s, user, hint) => { user('first of two'); user('look up quasar'); hint(); },
};
for (const [name, write] of Object.entries(LAYOUTS)) {
  for (const after of [7, 8]) {
    test(`a hint without details ${name} counts from that message (N+${after})`, async t => {
      const s = await open(t);
      const user = content => s.manager.appendMessage(userMessage(content));
      const content = formatLocatorRows([{ id: s.ids.quasar, date: '2026-10-06', role: 'user', snippet: 'quasar evidence record' }]);
      write(s, user, () => s.manager.appendCustomMessageEntry('compaction-recall', content, false));
      for (let i = 1; i < after; i++) user('ok');
      await s.session.prompt('look up quasar');
      assert.equal(s.hints().length, after < 8 ? 1 : 2);
    });
  }
}
