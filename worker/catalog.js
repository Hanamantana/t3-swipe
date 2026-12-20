// SQL triggers atomically project changes into compact pages. One primary-key
// read is enough to validate a client snapshot, even across Worker isolates.
export function clock(db) {
  return db
    .prepare(
      'SELECT version,settings_version,providers,summary,unixepoch() AS now FROM feed_clock WHERE id=1',
    )
    .first();
}

export function compare(a, b) {
  return (
    a.tier - b.tier ||
    (a.date === b.date ? (a.id < b.id ? -1 : a.id > b.id ? 1 : 0) : a.date > b.date ? -1 : 1)
  );
}

export async function visible(db, grouping) {
  const { results } = await db.prepare('SELECT items FROM feed_pages').all();
  const rows = [];
  for (const page of results) {
    for (const [key, row] of Object.entries(JSON.parse(page.items))) {
      row.slot = Number(key);
      const { delivery, status } = row;
      row.tier = delivery
        ? delivery === 'failed' || delivery === 'uncertain'
          ? 1
          : 3
        : status === 'pending_question'
          ? 0
          : status === 'error'
            ? 1
            : 2;
      rows.push(row);
    }
  }
  // Walk oldest first: the history count excludes unresolved deliveries.
  rows.sort((a, b) => (a.date === b.date ? a.slot - b.slot : a.date < b.date ? -1 : 1));
  const latest = new Map();
  for (const row of rows) {
    const key = row.thread || row.id;
    const previous = latest.get(key);
    row.older = previous ? previous.older + Number(!previous.pending) : 0;
    row.pending = row.delivery === 'queued' || row.delivery === 'uncertain';
    if (previous) previous.superseded = true;
    latest.set(key, row);
  }
  return rows.filter((row) => !grouping || !row.superseded || row.pending);
}

// Parameterized point lookups only. The slot numbers come from D1, never
// from the ETag. A final version check detects concurrent writes.
export async function details(db, rows, columns, join = '') {
  const statements = [];
  for (let i = 0; i < rows.length; i += 75) {
    const ids = rows.slice(i, i + 75).map((row) => row.slot);
    statements.push(
      db
        .prepare(
          `SELECT ${columns} FROM events AS e NOT INDEXED ${join}
      WHERE e.retired=0 AND e.rowid IN (${ids.map(() => '?').join(',')})`,
        )
        .bind(...ids),
    );
  }
  statements.push(db.prepare('SELECT version FROM feed_clock WHERE id=1'));
  const result = await db.batch(statements);
  const { version } = result.pop().results[0];
  return { version, byId: new Map(result.flatMap((r) => r.results.map((row) => [row.id, row]))) };
}
