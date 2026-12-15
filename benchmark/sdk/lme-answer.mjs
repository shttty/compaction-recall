import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, isAbsolute, join } from "node:path";
import { contentText, getCurrentTools } from "@earendil-works/pi-ai";
import { getLatestCompactionEntry, SessionManager } from "@earendil-works/pi-coding-agent";
import { hintRecords } from "../../src/history/locator.mjs";
import { withLiveSession } from "./lme-runtime.mjs";

const [, , configPath, caseDir, arm] = process.argv;
assert(process.argv.length === 5 && ["A", "B", "C"].includes(arm),
  "Usage: node lme-answer.mjs <pi.json> <caseDir> <A|B|C>");
const id = basename(caseDir);
const out = join(caseDir, arm);
const history = ["history_expand", "history_grep", "history_recall"];
const expected = { A: history, B: [], C: ["history_describe", ...history, "history_status", "session_expand", "session_search"] }[arm];
let stage = "inputs";
try {
  const result = await answerCase();
  stage = "write result";
  writeFileSync(join(out, "answer.json"), JSON.stringify(result, null, 2) + "\n", { flag: "wx" });
  console.error(`${new Date().toISOString()} answer ${arm} complete: ${result.calls} calls`);
} catch {
  // SDK errors can contain request data. Keep the private session for diagnosis.
  console.error(`${new Date().toISOString()} answer ${arm} failed: ${stage}`);
  process.exitCode = 1;
}

async function answerCase() {
  const { inputRoot, answer: phase, recallEntry, packageRoot } = JSON.parse(readFileSync(configPath, "utf8"));
  const input = join(inputRoot, id);
  const systemPrompt = readFileSync(join(input, "system.txt"), "utf8");
  const question = readFileSync(join(input, "prompt.txt"), "utf8").trim();
  assert(systemPrompt.trim() && question);
  const extension = { A: recallEntry, C: join(packageRoot, "src/lcm.ts") }[arm];
  const snapshot = readFileSync(arm === "A" ? join(input, "native.jsonl") : join(caseDir, "lcm.jsonl"));
  const snapshotSha256 = createHash("sha256").update(snapshot).digest("hex");

  stage = "fresh answer session";
  if (arm === "C") assert(isAbsolute(process.env.SESSION_SEARCH_DB) && !existsSync(process.env.SESSION_SEARCH_DB));
  assert(!existsSync(join(out, "answer.json")));
  mkdirSync(out, { recursive: true });
  const sessions = join(out, "sessions");
  mkdirSync(sessions);
  const file = join(sessions, "answer.jsonl");
  writeFileSync(file, snapshot, { flag: "wx" });
  const manager = SessionManager.open(file, sessions, process.env.HOME);
  const first = manager.getEntryCount();
  const summary = getLatestCompactionEntry(manager.getBranch());
  assert(summary?.summary.trim());
  if (arm === "A") assert(!summary.fromHook);
  else assert(summary.fromHook && summary.details?.lcm);

  stage = "live session setup";
  const compaction = { enabled: false, reserveTokens: 16384, keepRecentTokens: 20000 };
  const tools = await withLiveSession({
    manager, extension, contextWindow: 200000, compaction, systemPrompt, phase,
  }, async session => {
    stage = "active tools and compaction settings";
    assert.deepEqual(session.getActiveToolNames().sort(), expected);
    assert.equal(session.autoCompactionEnabled, false);
    stage = "prompt";
    await session.prompt(question);
    stage = "declared tools";
    const declared = getCurrentTools(session.messages).map(tool => tool.name).sort();
    assert.deepEqual(declared, expected);
    stage = "request checks and shutdown";
    return declared;
  });

  stage = "new session entries";
  const entries = manager.getEntries().slice(first);
  assert(!getLatestCompactionEntry(entries));
  const messages = entries.filter(entry => entry.type === "message").map(entry => entry.message);
  const users = messages.filter(message => message.role === "user");
  assert.equal(users.length, 1);
  assert(contentText(users[0].content) === question);
  stage = "automatic hint";
  const hints = hintRecords(entries);
  const hint = hints.get(users[0].timestamp);
  // A completed lookup with no match records null; a missing lookup is undefined.
  assert.equal(hints.size, arm === "B" ? 0 : 1);
  if (arm !== "B") assert.notEqual(hint, undefined);

  stage = "final answer";
  const last = messages.at(-1);
  assert(last?.role === "assistant" && last.stopReason === "stop");
  const answer = contentText(last.content).trim();
  assert(answer);
  const assistants = messages.filter(message => message.role === "assistant");
  const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  const responses = assistants.map(message => {
    stage = "response model and completion";
    assert(message.provider === phase.provider && message.model === phase.model);
    assert((message.responseModel ?? message.model) === phase.model);
    assert(["stop", "toolUse"].includes(message.stopReason));
    stage = "assistant token usage";
    for (const key of Object.keys(usage)) {
      const tokens = message.usage[key];
      assert(Number.isSafeInteger(tokens) && tokens >= 0);
      usage[key] += tokens;
    }
    return { provider: message.provider, model: message.model, responseModel: message.responseModel ?? null,
      stopReason: message.stopReason, usage: message.usage };
  });
  // Pi 1.4 omits durationMs for rejected calls that never reached execute().
  stage = "executed tools";
  const executed = messages.filter(message => message.role === "toolResult" && message.durationMs !== undefined);
  const toolCalls = executed.map(result => result.toolName);
  assert(toolCalls.every(name => tools.includes(name)));
  return { answer, arm, id, snapshotSha256, calls: responses.length, usage, responses, tools, toolCalls,
    toolErrors: executed.filter(result => result.isError).length, hintChars: hint?.length ?? 0 };
}
