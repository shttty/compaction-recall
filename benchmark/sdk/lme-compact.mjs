import assert from "node:assert/strict";
import { readFileSync, writeFileSync, renameSync, appendFileSync } from "node:fs";
import { join, basename } from "node:path";
import { SessionManager, getLatestCompactionEntry } from "@earendil-works/pi-coding-agent";
import { withLiveSession } from "./lme-runtime.mjs";

const [configPath, dir] = process.argv.slice(2);
const json = path => JSON.parse(readFileSync(path, "utf8"));
const transcript = path => readFileSync(path, "utf8").trimEnd().split("\n").map(line => JSON.parse(line));
const config = json(configPath);
const id = basename(dir);
const input = join(config.inputRoot, id);
const home = process.env.HOME;
const path = join(home, "replay.jsonl");
const [header, ...rows] = transcript(join(input, "source.jsonl"));
const cuts = json(join(input, "cuts.json"));
const native = transcript(join(input, "native.jsonl")).filter(e => e.type === "compaction");
assert.deepEqual(native.map(e => e.parentId), cuts.map(end => rows[end - 1].id));
const lcmConfig = json(join(config.packageRoot, "src/lcm/lcm.json"));
assert(!lcmConfig.summarizer && cuts.length === 7 && lcmConfig.merge.fanIn === 4);
const manager = SessionManager.inMemory(home, undefined, [{ ...header, cwd: home }]);
const roots = [];
const save = entries => writeFileSync(path, [manager.getHeader(), ...entries].map(e => JSON.stringify(e)).join("\n") + "\n");
const opts = { manager, extension: join(config.packageRoot, "src/lcm.ts"),
  compaction: { reserveTokens: 16384, keepRecentTokens: 20000 }, contextWindow: 372000, phase: config.compression };
writeFileSync(join(dir, "compression.jsonl"), "", { flag: "wx" });
await withLiveSession(opts, async session => {
  let start = 0, removed = 0;
  for (const [index, end] of cuts.entries()) {
    const chunk = rows.slice(start, end);
    chunk[0] = { ...chunk[0], parentId: manager.getLeafId() };
    save([...manager.getEntries(), ...chunk]);
    manager.setSessionFile(path);
    const began = Date.now();
    await session.compact();
    const entry = getLatestCompactionEntry(manager.getBranch());
    assert.equal(entry.fromHook, true);
    assert.equal(entry.firstKeptEntryId, native[index].firstKeptEntryId);
    assert.equal(entry.parentId, rows[end - 1].id);
    const { leaves, parent } = entry.details.lcm;
    const kept = rows.findIndex(row => row.id === entry.firstKeptEntryId);
    assert(kept > removed);
    const { fanIn } = lcmConfig.merge;
    assert(leaves.length && leaves.every(leaf => leaf.depth === 0 && leaf.sources.length && leaf.text.trim()));
    assert.deepEqual(leaves.flatMap(leaf => leaf.sources), rows.slice(removed, kept).map(row => row.id));
    // Only the previous frontier can contribute a parent to this commit.
    const mergeAt = roots.findIndex(({ depth }, i) => i + fanIn <= roots.length &&
      roots.slice(i, i + fanIn).every(node => node.depth === depth));
    if (mergeAt < 0) assert.equal(parent, undefined);
    else {
      assert.equal(parent.depth, roots[mergeAt].depth + 1);
      assert.deepEqual(parent.sources, roots.slice(mergeAt, mergeAt + fanIn).map(node => node.id));
      roots.splice(mergeAt, fanIn, parent);
    }
    roots.push(...leaves);
    const record = { at: new Date().toISOString(), cut: end, firstKept: entry.firstKeptEntryId,
      leaves: leaves.map(leaf => leaf.id), parent: parent?.id, ms: Date.now() - began, usage: entry.usage };
    appendFileSync(join(dir, "compression.jsonl"), JSON.stringify(record) + "\n");
    removed = kept;
    start = end;
  }
  const tail = rows.slice(start);
  if (tail.length) tail[0] = { ...tail[0], parentId: manager.getLeafId() };
  save([...manager.getEntries(), ...tail]);
});
renameSync(path, join(dir, "lcm.jsonl"));
