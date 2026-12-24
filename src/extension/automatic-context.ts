import type { ExtensionAPI, SessionEntry } from "@earendil-works/pi-coding-agent";
import type { SQLiteBackgroundIndex } from "../worker/sqlite-background-index.mjs";
import { locatorText, formatLocatorRows } from "../history/locator.mjs";
import { branchMessageEntries, compactedEntries } from "../history/history.mjs";
import { recallTiming, measured } from "../observability/timing.mjs";
import { displayRows } from "../sqlite/sqlite-page.mjs";
import { branch, observe } from "./operations.ts";

const HINT_MESSAGE_TYPE = "compaction-recall";
const RECENT_USER_MESSAGES = 2;

/** History ids written into a hint, one JSON row per line. */
const hintedIds = (content: string): string[] => content.split("\n").filter(line => line.startsWith("{")).map(line => JSON.parse(line).id);

/**
 * The turn (user message number on the branch) that last got each history id in a hint written since the latest
 * compaction, and the turn the next user message opens.
 */
function hintedTurns(entries: SessionEntry[]) {
  const delivered = new Map<unknown, number>(); // User message timestamp to its turn.
  let hints: { content: string; turn: number; timestamp?: number }[] = [];
  let users = 0, afterUser = false;
  for (const entry of entries) {
    if (entry.type === "compaction") hints = [];
    else if (entry.type === "message") {
      const { role } = entry.message;
      if (role === "user") delivered.set(entry.message.timestamp, ++users);
      if (role === "user" || role === "assistant" || role === "toolResult") afterUser = role === "user";
    } else if (entry.type === "custom_message" && entry.customType === HINT_MESSAGE_TYPE) {
      // A hint follows its user message, except one written at a turn boundary: that one precedes it, and since
      // several queued messages can share a boundary, it names its message by timestamp.
      const { timestamp } = (entry.details ?? {}) as { timestamp?: number };
      hints.push({ content: entry.content as string, turn: afterUser ? users : users + 1, timestamp });
    }
  }
  const turns = new Map(hints.flatMap(hint => hintedIds(hint.content).map(id => [id, delivered.get(hint.timestamp) ?? hint.turn] as const)));
  return { turns, next: users + 1 };
}

/** Texts of the user messages still in context, oldest first. */
const userTexts = (entries: SessionEntry[]) => measured(recallTiming, "query_text_extraction", () =>
  branchMessageEntries(entries).slice(compactedEntries(entries).length)
    .flatMap(entry => entry.type === "message" && entry.message.role === "user" ? [locatorText(entry.message)] : []));

export function registerAutomaticContext(pi: ExtensionAPI, index: SQLiteBackgroundIndex, repeatInterval: number) {
  // Hosts do not say where a started or queued message came from; the latest input event with its text does.
  const origins = new Map<string, "extension" | "steer" | "followUp" | undefined>();
  // A boundary can list a message again when a later steer overtook it.
  const lookedUp = new WeakSet<object>();
  pi.on("input", event => { origins.set(event.text, event.source === "extension" ? "extension" : event.streamingBehavior); });

  // One lookup per user message. A failed one costs that message its hint, never the turn.
  async function hint(query: string, entries: SessionEntry[], earlier: string[], turn: number, turns: Map<string, number>) {
    // Text sent by other sessions or extensions gets no hint.
    if (origins.get(query) === "extension") return;
    try {
      index.recover();
      const recentUserTexts = earlier.slice(-RECENT_USER_MESSAGES).reverse();
      const found = await index.queryRanked(query, entries, { mode: "auto", options: { limit: 5, recentUserTexts } });
      // Recently hinted records leave the top five; lower-ranked ones do not take their place.
      const rows = found.results.filter((row: { id: string }) => repeatInterval === 0 || turn - (turns.get(row.id) ?? -Infinity) > repeatInterval);
      const content = formatLocatorRows(displayRows(rows));
      if (content === undefined) return;
      for (const id of hintedIds(content)) turns.set(id, turn); // Messages queued behind this one see them.
      return { customType: HINT_MESSAGE_TYPE, content, display: false };
    } catch (error) {
      const reason = (error instanceof Error ? error.message : String(error)).replaceAll("\n", " ");
      process.stderr.write(`${new Date().toISOString()} compaction-recall: automatic history hint failed: ${reason}\n`);
    }
  }

  // The hint is a hidden message appended next to the user's own, so earlier requests never change.
  pi.on("before_agent_start", (event, ctx) => observe("auto_context_total", async () => {
    if (event.messageType === "custom") return; // OMP sets no messageType.
    const entries = branch(ctx), { turns, next } = hintedTurns(entries);
    const message = await hint(event.prompt, entries, userTexts(entries), next, turns);
    return message && { message };
  }));

  // Pi starts queued messages without before_agent_start, so their hints are written at the boundary before them.
  // OMP calls before_agent_start for queued messages and has no boundary context.
  pi.on("turn_end", (event, ctx) => {
    const queued = event.context?.pendingMessages.filter(message => message.role === "user") ?? [];
    // Failed and aborted turns count too: their queued messages can still be sent with the next request.
    if (queued.every(message => lookedUp.has(message))) return;
    return observe("auto_context_total", async () => {
      const entries = branch(ctx), earlier = userTexts(entries), drafts = [...event.entries], { turns, next } = hintedTurns(entries);
      for (const [ahead, message] of queued.entries()) {
        if (lookedUp.has(message)) continue;
        const text = locatorText(message);
        // While tools run only a steer is sent next; a follow-up listed here waits for the loop to end.
        if (event.toolResults.length && origins.get(text) !== "steer") continue;
        lookedUp.add(message);
        const found = await hint(text, entries, earlier, next + ahead, turns);
        if (found) drafts.push({ type: "custom_message", ...found, details: { timestamp: message.timestamp } });
        earlier.push(text);
      }
      if (drafts.length > event.entries.length) return { entries: drafts };
    });
  });
}
