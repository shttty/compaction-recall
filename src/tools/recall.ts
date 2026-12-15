import { Type, type Static } from "typebox";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { SQLiteBackgroundIndex } from "../worker/sqlite-background-index.mjs";
import { SummaryUnavailable } from "../worker/sqlite-background-build.mjs";
import type { createRecallTrace } from "../observability/recall-trace.mjs";
import { branch, observe } from "../extension/operations.ts";

export function registerRecall(pi: ExtensionAPI, index: SQLiteBackgroundIndex, recallTrace: ReturnType<typeof createRecallTrace>, summaries = false) {
  const fields = {
    concepts: Type.Array(Type.Array(Type.String({ description: "Literal text, ≤256 characters" }), { minItems: 1, description: "One concept: 1–8 alternative wordings" }), { minItems: 1, description: 'Required. 1–5 groups, each 1–8 alternative surfaces. Example: [["dnf","yum"],["EL8","Rocky 8"]]' }),
    match: Type.Optional(Type.Union([Type.Literal("any"), Type.Literal("all")], { description: "any (default): any group matches. all: every group in the same entry." })),
    exclude: Type.Optional(Type.Array(Type.String({ description: "Literal text, ≤256 characters" }), { description: "Up to 5 surfaces; any match drops the whole entry" })),
    limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 50, description: "Results per page, 1–50, default 50" })),
    offset: Type.Optional(Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER, description: "Pass nextOffset from the previous page; keep the query unchanged" })),
  };
  const scoped = Type.Object({
    ...fields,
    scope: Type.Optional(Type.Union([Type.Literal("messages"), Type.Literal("summaries"), Type.Literal("both")], {
      description: 'Default "both". Each scope has its own limit and nextOffset. To continue, set scope to "messages" or "summaries" and offset to its nextOffset.',
    })),
  });
  pi.registerTool({
    name: "history_recall",
    label: "History recall",
    description: `Lexical search over this branch's compacted history (not semantic). Returns ids + snippets as hints; use history_expand to verify exact details before relying on them. Covers user/assistant messages and tool-call arguments, not tool results.${summaries ? " Also searches branch summaries separately. Summaries are leads, not evidence; follow dag: ids with history_expand to check source messages. Summary dates are commit dates." : ""}

Minimal: {"concepts": [["dnf"]]}

Each group = one concept. Search is lexical, so fill the group with the concept's wordings yourself: names, identifiers, synonyms, aliases, abbreviations, Chinese and English forms, broader/narrower terms. Any one matches the group.
Between groups: match="any" (default) needs any group; "all" needs every group in the same entry. Use "all" only when results are too broad.
exclude: any match drops the entry.
Surfaces: single words or short terms; literal text, not regex or query syntax. Skip filler like "earlier" or "you said". Run two or three differently worded calls in parallel.

Counts/totals/lists: find each item and its evidence before aggregating; one page is not everything.
Warnings, timeouts or few results: rephrase or use history_grep. No match ≠ never said.`,
    parameters: summaries ? scoped : Type.Object(fields),
    async execute(_id, params, _signal, _onUpdate, ctx) {
      const token = recallTrace?.begin(ctx.sessionManager.getSessionId(), _id, params);
      try {
        return await observe("tool_history_recall_total", async () => {
          const { limit, offset, ...input } = params;
          const entries = branch(ctx);
          if (!summaries) {
            const found = await index.queryPage(input, entries, { limit, offset });
            recallTrace?.complete(token, tracePage(found));
            return { content: [{ type: "text" as const, text: found.page.text }], details: found.page.details };
          }

          const { scope = "both", ...query }: Static<typeof scoped> = input;
          if (scope === "both" && offset) throw new RangeError('Continue each page separately with scope="messages" or scope="summaries" and its nextOffset');
          const scopes = scope === "both" ? ["messages", "summaries"] : [scope];
          const pages = await Promise.all(scopes.map(async source => {
            const options = source === "summaries" ? { limit, offset, summaries: true } : { limit, offset };
            try {
              const found = await index.queryPage(query, entries, options);
              return { source, ...found.page, trace: tracePage(found) };
            } catch (error) {
              if (scope !== "both" || source !== "summaries" || !(error instanceof SummaryUnavailable)) throw error;
              const details = { error: error.message };
              return { source, text: error.message, details, trace: details };
            }
          }));
          recallTrace?.complete(token, Object.fromEntries(pages.map(({ source, trace }) => [source, trace])));
          const text = pages.map(page => `scope="${page.source}"\n${page.text}`).join("\n\n");
          const details = Object.fromEntries(pages.map(page => [page.source, page.details]));
          return { content: [{ type: "text" as const, text }], details };
        });
      } catch (error) {
        if (recallTrace) recallTrace.fail(token, error);
        throw error;
      }
    },
  });
}

function tracePage({ ids, page }: Awaited<ReturnType<SQLiteBackgroundIndex["queryPage"]>>) {
  const { total, offset, returned, nextOffset } = page.details;
  return { ids, total, offset, returned, nextOffset };
}
