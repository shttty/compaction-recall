import { planConceptQuery } from './plan-concept-query.mjs';
import { createStore } from './sqlite-store.mjs';
import { createAutomaticQuery } from './automatic-query.mjs';
import { createMaterializer } from './sqlite-materialize.mjs';
import { createHanSegmentation } from './han-segmentation.mjs';

export function parseAutoGate(value = 280) {
  const gate = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
  if (!Number.isSafeInteger(gate) || gate <= 0) {
    throw new RangeError('COMPACTION_RECALL_AUTO_GATE must be a positive safe integer');
  }
  return gate;
}

export function createIndex(documents, {
  jieba = true, autoGate = 280, snippetBudget, measured = (_timer, _stage, work) => work(), renderPage, databasePath,
} = {}) {
  const han = createHanSegmentation(jieba);
  autoGate = parseAutoGate(autoGate);
  const budget = Number.isSafeInteger(snippetBudget) && snippetBudget > 0 ? snippetBudget : 240;
  const { tokenize, tokenizeSpans } = han.tokenizer;
  const { corpus, stem, match, count, autoFrequency, appendDocuments, close } = createStore(documents, tokenize, databasePath);

  const materialize = createMaterializer({ corpus, stem, tokenizeSpans, budget, measured });
  const automaticRows = createAutomaticQuery({ han, stem, autoFrequency, autoGate, collect });

  function collect(expression, snippetTerms, timer, check, { limit = -1, offset = 0, eligibleCount = -1 } = {}) {
    check?.();
    const eligible = Number.isSafeInteger(eligibleCount) && eligibleCount >= 0 ? eligibleCount : -1;
    const total = measured(timer, 'native_count', () => count.get(expression, eligible, eligible).total);
    check?.();
    const native = measured(timer, 'native_query', () => match.all(expression, eligible, eligible, limit, offset));
    check?.(); // SQLite is synchronous and cannot check a deadline inside MATCH.
    return { total, results: materialize(native, snippetTerms, timer, check) };
  }
  function conceptRows(query, timer, check, options) {
    const { match: expression, snippetTerms, warnings } = planConceptQuery(query, tokenizeSpans, {
      check, historyGrep: true, measureCompile: work => measured(timer, 'concept_query_compile', work),
    });
    const snippets = snippetTerms.map(term => ({ term }));
    return { ...collect(expression, snippets, timer, check, options), warnings };
  }
  return {
    get size() { return corpus.length; },
    append(documents) { appendDocuments(documents); },
    queryRows(query, { mode = 'manual', timer, check, limit, offset = 0, eligibleCount = -1, recentUserTexts = [] } = {}) {
      return mode === 'auto' ? automaticRows(query, timer, limit, offset, eligibleCount, recentUserTexts) : conceptRows(query, timer, check, { limit, offset, eligibleCount });
    },
    queryPage(query, options = {}, { timer, check } = {}) {
      const limit = options.limit ?? 50, offset = options.offset ?? 0;
      if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw new RangeError('limit must be an integer from 1 to 50');
      if (!Number.isSafeInteger(offset) || offset < 0) throw new RangeError('offset must be a nonnegative safe integer');
      const found = conceptRows(query, timer, check, { limit, offset, eligibleCount: options.eligibleCount });
      const page = renderPage(found.results, options, { total: found.total, baseOffset: offset, warnings: found.warnings });
      check?.();
      const ids = found.results.slice(0, page.details.returned).map(row => row.id);
      return { total: found.total, page, ids };
    },
    close() { close(); },
  };
}
