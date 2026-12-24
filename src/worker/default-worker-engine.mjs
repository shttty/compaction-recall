import { createIndex, parseAutoGate } from '../sqlite/sqlite-index.mjs';
import { measured } from '../observability/timing.mjs';
import { createQueryCheck } from '../sqlite/sqlite-deadline.mjs';
import { sqliteRecallPage } from '../sqlite/sqlite-page.mjs';
import { LOCATOR_HEADER, recallPageFromRows } from '../history/locator.mjs';

const renderPage = (rows, options, bounds) => sqliteRecallPage(rows, options, bounds, { LOCATOR_HEADER, recallPageFromRows });

export function createWorkerEngine({ autoGate = 280, snippetBudget = 240, jieba = true } = {}) {
  autoGate = parseAutoGate(autoGate);
  let index;
  let documents = [], boundary = 0;
  return {
    // The whole branch is indexed; entries from eligibleCount on are searched only when everything is asked for.
    commit(entries, { eligibleCount, append = false, timer }) {
      const next = entries.map(entry => ({
        id: entry.id, text: entry.message.content, sourcePosition: entry.sourcePosition,
        date: entry.timestamp.slice(0, 10), timestamp: entry.timestamp, role: entry.message.role,
      }));
      const same = (left, right) => left.id === right.id && left.text === right.text && left.sourcePosition === right.sourcePosition && left.timestamp === right.timestamp && left.role === right.role;
      // New entries and a boundary moving forward update the index; anything else rebuilds it.
      const kept = index && eligibleCount >= boundary && documents.length <= next.length && documents.every((entry, i) => same(entry, next[i]));
      const changed = !kept || next.length > documents.length || eligibleCount > boundary;
      const knownIds = new Set(documents.map(document => document.id));
      const additions = next.slice(documents.length);
      const appendable = changed && kept && append && additions.every(entry => !knownIds.has(entry.id) && knownIds.add(entry.id));
      if (appendable) {
        measured(timer, 'postings_append', () => index.update(additions, eligibleCount));
      } else if (changed) {
        const replacement = measured(timer, 'postings_activation', () => createIndex(next, { jieba, autoGate, snippetBudget, eligibleCount, measured, renderPage }));
        index?.close(); index = replacement;
      }
      documents = next; boundary = eligibleCount;
      timer?.mark('worker_maintenance', { kind: appendable ? 'incremental_update' : changed ? 'build_or_rebuild' : 'activation', entries: index.size, execution: 'worker_thread' });
      return { documents: index.size };
    },
    query(query, { mode, timer, options = {} }) {
      if (!index) throw new Error('SQLite worker has not committed a corpus');
      const check = mode === 'manual' ? createQueryCheck(options.queryDeadlineAt, options.queryTimeoutMs) : undefined;
      check?.();
      if (mode === 'manual' && options.page) return index.queryPage(query, options, { timer, check });
      const found = measured(timer, 'candidate_collection', () => index.queryRows(query, { mode, timer, check, ...options }));
      // Materialize full-rank callers here: deadline errors must remain engine
      // errors, not transport failures that would discard a healthy index.
      const results = found.results.map(row => { check?.(); return { ...row }; });
      check?.();
      return { ...found, results };
    },
    dispose() { index?.close(); index = undefined; documents = []; },
  };
}
