// Offline only. Each invocation owns a fresh case directory; never reuse answer sessions.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setImmediate } from "node:timers/promises";
import { fileURLToPath } from "node:url";

assert.equal(process.argv.length, 4, "Usage: node lme-paired.mjs <caseDir> <lcmPackageRoot>");
const caseDir = resolve(process.argv[2]);
const lcmRoot = resolve(process.argv[3]);
const home = join(caseDir, "offline");
const text = name => readFileSync(join(caseDir, name), "utf8");
const json = path => JSON.parse(readFileSync(path, "utf8"));
const hash = data => createHash("sha256").update(data).digest("hex");
const lcm = join(lcmRoot, "src/lcm.ts");
const recall = fileURLToPath(new URL("../../../src/index.ts", import.meta.url));
assert.deepEqual(json(join(lcmRoot, "package.json")).pi.extensions, ["./src/lcm.ts"]);
const config = json(join(lcmRoot, "src/lcm/lcm.json"));
assert(!("summarizer" in config), "LCM must use the faux session model");
mkdirSync(home);
for (const key of Object.keys(process.env)) if (key !== "PATH") delete process.env[key];
Object.assign(process.env, {
  HOME: home, PI_CODING_AGENT_DIR: join(home, "agent"), PI_OFFLINE: "1",
  XDG_CACHE_HOME: join(home, "cache"), XDG_CONFIG_HOME: join(home, "config"),
  XDG_DATA_HOME: join(home, "data"), XDG_STATE_HOME: join(home, "state"),
  SESSION_SEARCH_DB: join(home, "compression.db"),
});
process.chdir(home);
const { SessionManager, estimateTokens, getLatestCompactionEntry, VERSION } =
  await import("@earendil-works/pi-coding-agent");
const { contentText, fauxAssistantMessage, getCurrentTools, getCurrentSystemMessage, getSystemMessageText } =
  await import("@earendil-works/pi-ai");
const { withSession } = await import("./lme-session.mjs");
const { hintRecords } = await import("../../../src/history/locator.mjs");
const contextWindow = 200000;
const compressionWindow = 372000;
const compressionMaxTokens = 24000;
const compaction = { enabled: false, reserveTokens: 16384, keepRecentTokens: 20000 };
const estimate = messages => messages.reduce((sum, message) => sum + estimateTokens(message), 0);
const [header, ...rows] = text("source.jsonl").trimEnd().split("\n").map(line => JSON.parse(line));
assert.equal(header.type, "session");
assert(rows.every((row, i) => row.type === "message" && row.parentId === (rows[i - 1]?.id ?? null)));
const cuts = json(join(caseDir, "cuts.json"));
assert(Array.isArray(cuts) && cuts.length > 0 && cuts.every((cut, i) =>
  Number.isInteger(cut) && cut > (cuts[i - 1] ?? 0) && cut <= rows.length), "Invalid cuts.json");
const lossless = await snapshot();
const systemPrompt = text("system.txt");
const question = text("prompt.txt");
const history = ["history_expand", "history_grep", "history_recall"];
const A = await answer("A", join(caseDir, "native.jsonl"), recall, history);
const B = await answer("B", lossless.path, undefined, []);
const C = await answer("C", lossless.path, lcm, ["history_describe", ...history, "history_status", "session_expand", "session_search"]);
assert.equal(B.snapshotSha256, C.snapshotSha256);
assert.equal(B.summarySha256, C.summarySha256);
const observed = { sdk: VERSION, provider: "faux", contextWindow, compressionWindow,
  maxTokens: 16384, compressionMaxTokens, thinkingLevel: "high", compaction, messages: rows.length,
  cuts, native: { source: "native.jsonl", requests: 0 }, lcm: lossless, A, B, C };
writeFileSync(join(caseDir, "observed.json"), JSON.stringify(observed, null, 2) + "\n", { flag: "wx" });

async function snapshot() {
  const path = join(home, "lcm.jsonl");
  const manager = SessionManager.inMemory(home, undefined, [{ ...header, cwd: home }]);
  const inputs = [], firstKept = [], nodes = [], leafIds = [];
  const { fanIn } = config.merge;
  let firstMerged = false;
  await withSession({ manager, extension: lcm, contextWindow: compressionWindow, maxTokens: compressionMaxTokens, compaction }, async (session, faux) => {
    const respond = ({ messages }) => {
      inputs.push(estimate(messages));
      return fauxAssistantMessage(`Offline LCM summary ${inputs.length}`);
    };
    let start = 0, removed = 0;
    for (const end of cuts) {
      // appendMessage allocates new IDs. Resume a longer corpus prefix instead, attaching
      // its first row to Pi's actual leaf, so previous compactions and source IDs survive.
      const chunk = rows.slice(start, end);
      chunk[0] = { ...chunk[0], parentId: manager.getLeafId() };
      save([...manager.getEntries(), ...chunk]);
      manager.setSessionFile(path);
      start = end;
      // Each D0 consumes at least one source row; allow one additional merge.
      faux.setResponses(Array(end - removed + 1).fill(respond));
      const before = inputs.length;
      await session.compact();
      await setImmediate(); // the undelayed faux stream completes its merge in microtasks
      const entry = getLatestCompactionEntry(manager.getBranch());
      assert.equal(entry.fromHook, true);
      firstKept.push(entry.firstKeptEntryId);
      const { leaves, parent } = entry.details.lcm;
      const kept = rows.findIndex(row => row.id === entry.firstKeptEntryId);
      assert(kept > removed);
      assert(leaves.length && leaves.every(leaf => leaf.depth === 0 && leaf.sources.length && leaf.text.trim()));
      assert.deepEqual(leaves.flatMap(leaf => leaf.sources), rows.slice(removed, kept).map(row => row.id));
      if (!firstMerged && leafIds.length >= fanIn) {
        assert.equal(parent.depth, 1);
        assert.deepEqual(parent.sources, leafIds.slice(0, fanIn));
        firstMerged = true;
      } else if (!firstMerged) assert.equal(parent, undefined);
      const ids = leaves.map(leaf => leaf.id);
      const mergeRequests = inputs.length - before - ids.length;
      assert(mergeRequests === 0 || mergeRequests === 1);
      assert.equal(Boolean(parent), nodes.at(-1)?.mergeRequests === 1);
      leafIds.push(...ids);
      nodes.push({ leaves: ids, sources: kept - removed, parent: parent?.id, mergeRequests });
      removed = kept;
    }
    assert.equal(faux.state.callCount, inputs.length);
    const tail = rows.slice(start);
    if (tail.length) tail[0] = { ...tail[0], parentId: manager.getLeafId() };
    save([...manager.getEntries(), ...tail]);
  });
  return { path, firstKept, requests: inputs.length, inputs, inputEstimate: inputs.reduce((a, b) => a + b, 0),
    mergeRequests: inputs.length - leafIds.length, nodes };

  function save(entries) {
    writeFileSync(path, [manager.getHeader(), ...entries].map(row => JSON.stringify(row)).join("\n") + "\n");
  }
}

async function answer(arm, source, extension, expected) {
  const bytes = readFileSync(source);
  const dir = join(home, arm, "sessions");
  mkdirSync(dir, { recursive: true });
  process.env.SESSION_SEARCH_DB = join(home, arm, "search.db");
  const file = join(dir, "answer.jsonl");
  writeFileSync(file, bytes, { flag: "wx" });
  const manager = SessionManager.open(file, dir, home);
  const branch = manager.getBranch();
  assert.deepEqual(branch.filter(e => e.type === "message").map(e => e.id), rows.map(e => e.id));
  const entry = getLatestCompactionEntry(branch);
  const compactions = branch.filter(e => e.type === "compaction");
  assert.deepEqual(compactions.map(e => e.firstKeptEntryId), lossless.firstKept);
  assert.deepEqual(compactions.map(e => e.parentId), cuts.map(cut => rows[cut - 1].id));
  return withSession({ manager, extension, contextWindow, compaction, systemPrompt }, async (session, faux) => {
    let sent;
    faux.setResponses([({ messages }) => {
      sent = messages;
      return fauxAssistantMessage("Offline answer");
    }]);
    await session.prompt(question);
    assert.equal(faux.state.callCount, 1);
    assert.equal(session.messages.at(-1).stopReason, "stop");
    const tools = getCurrentTools(sent).map(tool => tool.name).sort();
    assert.deepEqual(tools, expected);
    assert.equal(getSystemMessageText(getCurrentSystemMessage(sent)), systemPrompt);
    assert(sent.some(m => m.role === "user" && contentText(m.content).includes(entry.summary)));
    const last = sent.at(-1);
    assert.equal(last.role, "user");
    const records = hintRecords(manager.getBranch());
    assert.equal(records.size, extension ? 1 : 0);
    const hint = records.get(last.timestamp);
    if (extension) assert.notEqual(hint, undefined);
    assert.equal(contentText(last.content, ""), question.trim() + (hint ?? ""));
    return { tools, hint: Boolean(hint), hintChars: hint?.length ?? 0, inputEstimate: estimate(sent),
      snapshotSha256: hash(bytes), summaryId: entry.id, summarySha256: hash(entry.summary) };
  });
}
