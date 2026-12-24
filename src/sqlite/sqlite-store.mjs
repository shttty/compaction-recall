import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { createStemmer } from './sqlite-porter.mjs';

/**
 * Documents whose recency is below eligibleCount are compacted: they go into `terms`, which search and word
 * frequencies read. The rest wait in `recent` until eligibleCount passes them; only a search of everything reads it.
 */
export function createStore(documents, tokenize, eligibleCount = Infinity) {
  // Latest id wins before the empty check, so a latest empty edit hides older text.
  const byId = new Map();
  documents.forEach((document, i) => {
    const recency = document.sourcePosition ?? document.recency ?? i;
    const previous = byId.get(document.id);
    if (!previous || recency >= previous.recency) byId.set(document.id, {
      id: document.id, text: document.text.normalize('NFKC'), date: document.date, role: document.role, recency,
      timestamp: document.timestamp ?? document.date ?? '',
    });
  });
  const indexedIds = new Set(byId.keys());
  const corpus = [...byId.values()].filter(document => document.text !== '');
  const db = new DatabaseSync(':memory:');
  let match, count, stem, insert, insertMessage, insertRecent, autoFrequency, everything, moves;
  try {
    db.exec(`
      PRAGMA temp_store = MEMORY;
      CREATE VIRTUAL TABLE terms USING fts5(
        tokens, stems, content='', columnsize=1, detail=full,
        tokenize="ascii tokenchars '.'"
      );
      CREATE VIRTUAL TABLE vocabulary USING fts5vocab(terms, 'col');
      CREATE TABLE messages(rowid INTEGER PRIMARY KEY, content_hash BLOB NOT NULL, timestamp TEXT NOT NULL, recency INTEGER NOT NULL);
      -- Keeps its words (a plain FTS5 table), so compaction moves rows into terms without tokenizing again.
      CREATE VIRTUAL TABLE recent USING fts5(
        tokens, stems, content_hash UNINDEXED, timestamp UNINDEXED, recency UNINDEXED,
        tokenize="ascii tokenchars '.'"
      );
      BEGIN;
    `);
    stem = createStemmer(db);
    insert = db.prepare('INSERT INTO terms(rowid, tokens, stems) VALUES (?, ?, ?)');
    insertMessage = db.prepare('INSERT INTO messages VALUES (?, ?, ?, ?)');
    insertRecent = db.prepare('INSERT INTO recent(rowid, tokens, stems, content_hash, timestamp, recency) VALUES (?, ?, ?, ?, ?, ?)');
    moves = [
      'INSERT INTO terms(rowid, tokens, stems) SELECT rowid, tokens, stems FROM recent WHERE recency < ?',
      'INSERT INTO messages SELECT rowid, content_hash, timestamp, recency FROM recent WHERE recency < ?',
      'DELETE FROM recent WHERE recency < ?',
    ].map(sql => db.prepare(sql));
    corpus.forEach((document, i) => insertDocument(document, i + 1));
    db.exec('COMMIT');
    // MATERIALIZED keeps FTS5's bm25 auxiliary call inside its MATCH cursor.
    const scored = `SELECT terms.rowid, bm25(terms, 1.0, 0.5) AS score,
      messages.content_hash, messages.timestamp, messages.recency
      FROM terms JOIN messages ON messages.rowid = terms.rowid
      WHERE terms MATCH ?`;
    match = db.prepare(`WITH hits AS MATERIALIZED (${scored}), ranked AS (
      SELECT *, row_number() OVER (PARTITION BY content_hash ORDER BY score, timestamp DESC, recency DESC, rowid DESC) AS representative FROM hits
    ) SELECT rowid, score FROM ranked WHERE representative = 1
      ORDER BY score, timestamp DESC, recency DESC, rowid DESC LIMIT ? OFFSET ?`);
    count = db.prepare('SELECT count(DISTINCT content_hash) AS total FROM terms JOIN messages ON messages.rowid = terms.rowid WHERE terms MATCH ?');
    autoFrequency = db.prepare('SELECT count(*) AS total FROM terms JOIN messages ON messages.rowid = terms.rowid WHERE terms MATCH ?');
    // Both tables, one row per text, newest first. BM25 scores from different tables do not compare.
    everything = db.prepare(`WITH hits AS (
      SELECT terms.rowid AS rowid, content_hash, timestamp, recency FROM terms JOIN messages ON messages.rowid = terms.rowid WHERE terms MATCH ?1
      UNION ALL SELECT rowid, content_hash, timestamp, recency FROM recent WHERE recent MATCH ?1
    ), ranked AS (
      SELECT *, row_number() OVER (PARTITION BY content_hash ORDER BY timestamp DESC, recency DESC) AS representative FROM hits
    ) SELECT rowid FROM ranked WHERE representative = 1 ORDER BY timestamp DESC, recency DESC`);
  } catch (error) { db.close(); throw error; }
  /** Append new documents and move those a larger eligibleCount now covers, in one transaction. */
  function update(additions, nextEligibleCount) {
    const seen = new Set(indexedIds);
    const normalized = additions.map((document, index) => {
      if (seen.has(document.id)) throw new Error('Cannot append duplicate index document id');
      seen.add(document.id);
      const recency = document.sourcePosition ?? document.recency ?? corpus.length + index;
      return { id: document.id, text: document.text.normalize('NFKC'), date: document.date, role: document.role, recency, timestamp: document.timestamp ?? document.date ?? '' };
    });
    const added = normalized.filter(document => document.text !== '');
    const previous = eligibleCount;
    db.exec('BEGIN');
    try {
      eligibleCount = nextEligibleCount;
      // Rows keep their rowids, so ties order as they would in a single build.
      if (eligibleCount > previous) for (const move of moves) move.run(eligibleCount);
      added.forEach((document, index) => insertDocument(document, corpus.length + index + 1));
      db.exec('COMMIT');
    } catch (error) {
      eligibleCount = previous;
      db.exec('ROLLBACK');
      throw error;
    }
    for (const document of normalized) indexedIds.add(document.id);
    corpus.push(...added);
  }
  function insertDocument(document, rowid) {
    const tokens = tokenize(document.text);
    const words = [tokens.join(' '), tokens.map(stem).filter(Boolean).join(' ')];
    const hash = createHash('sha256').update(document.text.replace(/\s+/g, ' ').trim()).digest();
    if (document.recency >= eligibleCount) insertRecent.run(rowid, ...words, hash, document.timestamp, document.recency);
    else {
      insert.run(rowid, ...words);
      insertMessage.run(rowid, hash, document.timestamp, document.recency);
    }
  }
  return { corpus, stem, match, count, autoFrequency, everything, update, close: () => db.close() };
}
