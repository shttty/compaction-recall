import type { ExtensionAPI, SessionEntry } from "@earendil-works/pi-coding-agent";
import type { SQLiteBackgroundIndex } from "../worker/sqlite-background-index.mjs";
import { locatorText, formatLocatorRows } from "../history/locator.mjs";
import { branchMessageEntries, compactedEntries } from "../history/history.mjs";
import { recallTiming, measured } from "../observability/timing.mjs";
import { displayRows } from "../sqlite/sqlite-page.mjs";
import { branch, observe } from "./operations.ts";

const HINT_MESSAGE_TYPE = "compaction-recall";
const RECENT_USER_MESSAGES = 2;

/** Texts of the user messages still in context, oldest first. */
const userTexts = (entries: SessionEntry[]) => measured(recallTiming, "query_text_extraction", () =>
  branchMessageEntries(entries).slice(compactedEntries(entries).length)
    .flatMap(entry => entry.type === "message" && entry.message.role === "user" ? [locatorText(entry.message)] : []));

export function registerAutomaticContext(pi: ExtensionAPI, index: SQLiteBackgroundIndex) {
  // Hosts do not say where a started or queued message came from; the latest input event with its text does.
  const origins = new Map<string, "extension" | "steer" | "followUp" | undefined>();
  // A boundary can list a message again when a later steer overtook it.
  const lookedUp = new WeakSet<object>();
  pi.on("input", event => { origins.set(event.text, event.source === "extension" ? "extension" : event.streamingBehavior); });

  // One lookup per user message. A failed one costs that message its hint, never the turn.
  async function hint(query: string, entries: SessionEntry[], earlier: string[]) {
    // Text sent by other sessions or extensions gets no hint.
    if (origins.get(query) === "extension") return;
    try {
      index.recover();
      const recentUserTexts = earlier.slice(-RECENT_USER_MESSAGES).reverse();
      const found = await index.queryRanked(query, entries, { mode: "auto", options: { limit: 5, recentUserTexts } });
      const content = formatLocatorRows(displayRows(found.results));
      return content === undefined ? undefined : { customType: HINT_MESSAGE_TYPE, content, display: false };
    } catch (error) {
      const reason = (error instanceof Error ? error.message : String(error)).replaceAll("\n", " ");
      process.stderr.write(`${new Date().toISOString()} compaction-recall: automatic history hint failed: ${reason}\n`);
    }
  }

  // The hint is a hidden message appended next to the user's own, so earlier requests never change.
  pi.on("before_agent_start", (event, ctx) => observe("auto_context_total", async () => {
    if (event.messageType === "custom") return; // OMP sets no messageType.
    const entries = branch(ctx);
    const message = await hint(event.prompt, entries, userTexts(entries));
    return message && { message };
  }));

  // Pi starts queued messages without before_agent_start, so their hints are written at the boundary before them.
  // OMP calls before_agent_start for queued messages and has no boundary context.
  pi.on("turn_end", (event, ctx) => {
    const queued = event.context?.pendingMessages.filter(message => message.role === "user" && !lookedUp.has(message)) ?? [];
    // Failed and aborted turns count too: their queued messages can still be sent with the next request.
    if (!queued.length) return;
    return observe("auto_context_total", async () => {
      const entries = branch(ctx), earlier = userTexts(entries), drafts = [...event.entries];
      for (const message of queued) {
        const text = locatorText(message);
        // While tools run only a steer is sent next; a follow-up listed here waits for the loop to end.
        if (event.toolResults.length && origins.get(text) !== "steer") continue;
        lookedUp.add(message);
        const found = await hint(text, entries, earlier);
        if (found) drafts.push({ type: "custom_message", ...found });
        earlier.push(text);
      }
      if (drafts.length > event.entries.length) return { entries: drafts };
    });
  });
}
