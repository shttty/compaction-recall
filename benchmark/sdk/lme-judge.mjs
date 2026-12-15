import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { contentText } from "@earendil-works/pi-ai";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { withLiveSession } from "./lme-runtime.mjs";

const { phase, systemPrompt, label, prompt } = JSON.parse(readFileSync(0, "utf8"));
const contextWindow = { luna: 200000, sol: 500000 }[label];
assert(contextWindow && systemPrompt.trim() && prompt.trim());
const manager = SessionManager.inMemory(process.env.HOME);
await withLiveSession({ manager, contextWindow, phase, systemPrompt }, async session => {
  assert.equal(session.getActiveToolNames().length, 0);
  assert.equal(session.getCallableToolNames().length, 0);

  // Save the unparsed text before stop, identity, disposal or verdict checks can fail.
  const unsubscribe = session.subscribe(event => {
    if (event.type !== "message_end" || event.message.role !== "assistant") return;
    const message = event.message;
    const { provider, model, responseModel, thinkingLevel: effort, stopReason, usage } = message;
    const rawVerdict = contentText(message.content, "");
    writeFileSync(process.argv[2], JSON.stringify({
      at: new Date().toISOString(), provider, model, responseModel, effort, stopReason, usage, rawVerdict,
    }) + "\n", { flag: "wx", mode: 0o600 });
    // Even an undeclared tool call can cause Pi to continue with its error result.
    if (message.content.some(block => block.type === "toolCall")) void session.abort();
  });
  try {
    await session.prompt(prompt, { expandPromptTemplates: false });
  } finally {
    unsubscribe();
  }
  const turns = session.messages.filter(message => message.role !== "system");
  assert.deepEqual(turns.map(message => message.role), ["user", "assistant"]);
  const [user, reply] = turns;
  assert(contentText(user.content, "") === prompt);
  assert.equal(reply.provider, phase.provider);
  assert.equal(reply.model, phase.model);
  assert.equal(reply.thinkingLevel, phase.effort);
  assert.equal(reply.stopReason, "stop");
  assert(!reply.content.some(block => block.type === "toolCall"));
});
