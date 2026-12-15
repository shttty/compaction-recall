import { createHash } from 'node:crypto';
import { FTS5_TOKENIZE, tokenize as indexWords } from './fts5-contract.mjs';
import { createStemmer } from './sqlite-porter.mjs';

export const SCORED_TERMS = `SELECT rowid AS term_id, bm25(recall_terms, 1.0, 0.5) AS score FROM recall_terms WHERE recall_terms MATCH ?`;

export function createTermIndex(db, { tokenize = indexWords, reuse = true } = {}) {
  db.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS recall_terms USING fts5(
    tokens, stems, content='', columnsize=1, detail=full, tokenize="${FTS5_TOKENIZE}"
  )`);
  const insert = db.prepare('INSERT INTO recall_terms(rowid, tokens, stems) VALUES (?, ?, ?)');
  const stem = createStemmer(db);
  let lookup, claim;
  if (reuse) {
    db.exec(`CREATE TABLE IF NOT EXISTS recall_hashes(term_id INTEGER PRIMARY KEY, hash BLOB NOT NULL UNIQUE)`);
    lookup = db.prepare('SELECT term_id FROM recall_hashes WHERE hash = ?');
    claim = db.prepare('INSERT INTO recall_hashes(hash) VALUES (?) ON CONFLICT(hash) DO NOTHING');
  }

  function prepare(text) {
    const normalized = text.normalize('NFKC');
    const hash = reuse ? createHash('sha256').update(normalized).digest() : undefined;
    const known = lookup?.get(hash);
    if (known) return known;
    const words = tokenize(normalized);
    return { hash, tokens: words.join(' '), stems: words.map(stem).filter(Boolean).join(' ') };
  }

  // Claim and postings commit together. Another writer or an earlier item in this batch may have won.
  function intern(prepared, rowid) {
    if (prepared.term_id !== undefined) return prepared.term_id;
    if (!db.isTransaction) throw new Error('Interning terms requires a write transaction');
    if (reuse) {
      const result = claim.run(prepared.hash);
      if (!result.changes) return lookup.get(prepared.hash).term_id;
      rowid = result.lastInsertRowid;
    }
    insert.run(rowid, prepared.tokens, prepared.stems);
    return rowid;
  }
  return { prepare, intern, stem };
}
