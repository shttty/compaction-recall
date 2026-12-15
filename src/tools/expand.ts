import { Type } from "typebox";
import type { ExtensionAPI, SessionEntry } from "@earendil-works/pi-coding-agent";
import type { SummaryHistory } from "../summary-history.ts";
import { MAX_EXPAND_CHARS, entryText, compactedEntries } from "../history/history.mjs";
import { recallTiming, measured } from "../observability/timing.mjs";
import { branch, observe } from "../extension/operations.ts";
import { codePointLength, codePointSlice } from "./unicode.ts";

function expandHeader(e: SessionEntry, requested: boolean): string {
  const role = e.type === "message" ? e.message.role : e.type;
  return `--- [${e.id}] ${e.timestamp} ${role}${requested ? " (requested)" : ""}\n`;
}

const statusReserve = codePointLength(`\n[page offset=${Number.MAX_SAFE_INTEGER} returned=${Number.MAX_SAFE_INTEGER} total=${Number.MAX_SAFE_INTEGER} nextOffset=${Number.MAX_SAFE_INTEGER} hasMore=true]`);

export function registerExpand(pi: ExtensionAPI, mode: "full" | "lite", summaries?: SummaryHistory) {
  const sources = mode === "full" ? "automatic hints, history_recall, history_grep or history_describe" : "history_grep or history_describe";
  pi.registerTool({
    name: "history_expand",
    label: "History expand",
    description: summaries ?
      `Read compacted history on the current branch using IDs from ${sources}. ` +
      'Use id="roots" for full root summaries, oldest first. A dag: ID opens one level of child summaries or, at D0, the visible source messages in order. ' +
      'A message ID opens that message first, then complete neighbors that fit (before/after apply only to message IDs). Messages honor context edits and include tool calls and readable tool results, not thinking or images. ' +
      'Pages are capped at 16000 Unicode codepoints. When hasMore is true, repeat with offset=nextOffset and the same other arguments.' :
      mode === "full" ? "Read branch-effective text (honoring context edits) of a compacted history entry by id from automatic locators, history_recall or history_grep. The requested entry is shown first; output is bounded to 16000 Unicode codepoints. Use offset (default 0), in Unicode codepoints of the requested entry, to continue a long entry; when hasMore is true, pass nextOffset with the same id and before/after values. Neighbor entries (before/after default 2, maximum 20) are included only when the full target is shown and each full neighbor fits. Includes tool-call names/arguments and readable toolResult text; excludes thinking and images. Only the current compacted branch is readable. If evidence remains insufficient after expanding, history_grep can supplement the search." :
      "Read branch-effective text (honoring context edits) of a compacted history entry by id from history_grep. The requested entry is shown first; output is bounded to 16000 Unicode codepoints. " +
      "Use offset (default 0), in Unicode codepoints of the requested entry, to continue a long entry; when hasMore is true, pass nextOffset with the same id and before/after values. Neighbor entries (before/after default 2, maximum 20) are included only when the full target is shown and each full neighbor fits. " +
      "Includes tool-call names/arguments and readable toolResult text; excludes thinking and images. Only the current compacted branch is readable.",
    parameters: Type.Object({
      id: Type.String({ description: summaries ? '"roots", a current-branch message ID or a dag: summary ID' :
        mode === "lite" ? "Entry id from history_grep" : "Entry id from automatic locators, history_recall or history_grep" }),
      before: Type.Optional(Type.Integer({ minimum: 0, maximum: 20, description: "Entries before (default 2)" })),
      after: Type.Optional(Type.Integer({ minimum: 0, maximum: 20, description: "Entries after (default 2)" })),
      offset: Type.Optional(Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER, description: summaries ?
        "Unicode codepoint offset in the expansion (default 0); use nextOffset to continue" :
        "Unicode codepoint offset within the requested entry (default 0); use nextOffset to continue" })),
    }),
    async execute(_id, params, _signal, _onUpdate, ctx) {
      return observe("tool_history_expand_total", () => measured(recallTiming, "expand", () => {
        if (summaries && (params.id === "roots" || params.id.startsWith("dag:"))) {
          const current = branch(ctx);
          const graph = measured(recallTiming, "branch_selection_projection", () => summaries(current));
          return measured(recallTiming, "text_extraction", () => expandSummary(current, graph, params.id, params.offset));
        }
        const entries = measured(recallTiming, "branch_selection_projection", () => compactedEntries(branch(ctx)));
        const at = entries.findIndex((e) => e.id === params.id);
        if (at < 0) return { content: [{ type: "text" as const, text: `No compacted entry with id ${params.id}.` }], details: {} };

        const target = entries[at];
        const targetText = measured(recallTiming, "text_extraction", () => entryText(target));
        const page = paginate(expandHeader(target, true), [targetText], params.offset);
        let out = page.text;
        let from = at;
        let to = at;

        if (!page.details.hasMore && page.details.offset === 0) {
          const neighbors = [
            ...entries.slice(Math.max(0, at - (params.before ?? 2)), at).reverse(),
            ...entries.slice(at + 1, Math.min(entries.length, at + (params.after ?? 2) + 1)),
          ];
          for (const neighbor of neighbors) {
            const section = `\n${expandHeader(neighbor, false)}${entryText(neighbor)}`;
            if (codePointLength(out) + codePointLength(section) + statusReserve > MAX_EXPAND_CHARS) break;
            out += section;
            from = Math.min(from, entries.indexOf(neighbor));
            to = Math.max(to, entries.indexOf(neighbor));
          }
        }
        return {
          content: [{ type: "text" as const, text: out + page.footer }],
          details: { from: entries[from].id, to: entries[to].id, ...page.details },
        };
      }));
    },
  });
}

function expandSummary(current: SessionEntry[], graph: ReturnType<SummaryHistory>, id: string, offset?: number) {
  const byId = new Map(graph.nodes.map(node => [node.id, node]));
  const target = byId.get(id);
  if (id !== "roots" && !target) {
    return { content: [{ type: "text" as const, text: "No such summary on the current branch." }], details: {} };
  }

  function* parts() {
    let separator = "";
    if (target?.depth === 0) {
      const visible = new Map(compactedEntries(current).map(entry => [entry.id, entry]));
      for (const source of target.sources) {
        const entry = visible.get(source);
        if (!entry) continue;
        yield separator + expandHeader(entry, false);
        yield entryText(entry);
        separator = "\n\n";
      }
    } else {
      for (const source of target?.sources ?? graph.roots) {
        const child = byId.get(source)!;
        yield `${separator}[${child.id} D${child.depth}]\n`;
        yield child.text;
        separator = "\n\n";
      }
    }
  }

  const header = !target ? "Root summaries" : target.depth === 0 ? "Source messages" : "Child summaries";
  const page = paginate(`${header}\n`, parts(), offset);
  return { content: [{ type: "text" as const, text: page.text + page.footer }], details: page.details };
}

function paginate(header: string, parts: Iterable<string>, requestedOffset = 0) {
  const available = MAX_EXPAND_CHARS - codePointLength(header) - statusReserve;
  let text = header;
  let total = 0;
  let returned = 0;
  // Count the full expansion for the cursor, but retain only this page's text.
  for (const part of parts) {
    const start = Math.max(0, requestedOffset - total);
    total += codePointLength(part);
    if (total <= requestedOffset || returned >= available) continue;
    const slice = codePointSlice(part, start, available - returned);
    text += slice;
    returned += codePointLength(slice);
  }
  const offset = Math.min(requestedOffset, total);
  const nextOffset = offset + returned;
  const hasMore = nextOffset < total;
  const footer = `\n[page offset=${offset} returned=${returned} total=${total} nextOffset=${nextOffset} hasMore=${hasMore}]`;
  return { text, footer, details: { offset, total, returned, nextOffset, hasMore } };
}
