import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { createTermIndex, SCORED_TERMS } from './create-term-index.mjs';

export function createStore(documents, tokenize, databasePath = ':memory:') {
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
  const reuse = databasePath !== ':memory:';
  const db = new DatabaseSync(databasePath, { timeout: 5000 });
  let match, count, terms, insertMessage, autoFrequency;
  try {
    db.exec('PRAGMA temp_store = MEMORY');
    terms = createTermIndex(db, { tokenize, reuse });
    db.exec(`CREATE TEMP TABLE messages(
      rowid INTEGER PRIMARY KEY, term_id INTEGER NOT NULL, content_hash BLOB NOT NULL,
      timestamp TEXT NOT NULL, recency INTEGER NOT NULL
    );
    CREATE INDEX temp.messages_by_term ON messages(term_id)`);
    insertMessage = db.prepare('INSERT INTO messages VALUES (?, ?, ?, ?, ?)');
    insertDocuments(corpus, 0);

    const visible = `FROM (${SCORED_TERMS}) JOIN messages USING(term_id)
      WHERE (? < 0 OR messages.recency < ?)`;
    const order = 'score, timestamp DESC, recency DESC, rowid DESC';
    // MATERIALIZED keeps FTS5's bm25 auxiliary call inside its MATCH cursor.
    match = db.prepare(`WITH hits AS MATERIALIZED (
      SELECT messages.rowid AS rowid, score, content_hash, timestamp, recency ${visible}
    ), ranked AS (
      SELECT *, row_number() OVER (PARTITION BY content_hash ORDER BY ${order}) AS representative FROM hits
    ) SELECT rowid, score FROM ranked WHERE representative = 1
      ORDER BY ${order} LIMIT ? OFFSET ?`);
    count = db.prepare(`SELECT count(DISTINCT content_hash) AS total ${visible}`);
    autoFrequency = db.prepare(`SELECT count(*) AS total ${visible}`);
  } catch (error) { db.close(); throw error; }
  function appendDocuments(additions) {
    const seen = new Set(indexedIds);
    const normalized = additions.map((document, index) => {
      if (seen.has(document.id)) throw new Error('Cannot append duplicate index document id');
      seen.add(document.id);
      const recency = document.sourcePosition ?? document.recency ?? corpus.length + index;
      return { id: document.id, text: document.text.normalize('NFKC'), date: document.date, role: document.role, recency, timestamp: document.timestamp ?? document.date ?? '' };
    });
    const added = normalized.filter(document => document.text !== '');
    insertDocuments(added, corpus.length);
    for (const document of normalized) indexedIds.add(document.id);
    corpus.push(...added);
  }
  function prepareDocument(document) {
    // Results collapse whitespace, but postings reuse only exact NFKC text.
    const hash = createHash('sha256').update(document.text.replace(/\s+/g, ' ').trim()).digest();
    return { hash, prepared: terms.prepare(document.text) };
  }
  function insertDocuments(batch, offset) {
    // Prepare before taking the shared write lock; keep in-memory indexing streaming.
    const pending = reuse ? batch.map(prepareDocument) : undefined;
    db.exec('BEGIN');
    try {
      batch.forEach((document, index) => {
        const rowid = offset + index + 1;
        const { hash, prepared } = pending?.[index] ?? prepareDocument(document);
        const termId = terms.intern(prepared, rowid);
        insertMessage.run(rowid, termId, hash, document.timestamp, document.recency);
      });
      db.exec('COMMIT');
    } catch (error) {
      if (db.isTransaction) db.exec('ROLLBACK');
      throw error;
    }
  }
  return { corpus, stem: terms.stem, match, count, autoFrequency, appendDocuments, close: () => db.close() };
}
