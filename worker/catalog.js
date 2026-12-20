// SQL triggers atomically project changes into compact pages. One primary-key
// read is enough to validate a client snapshot, even across Worker isolates.
export function clock(db) {
  return db
    .prepare(
      'SELECT version,version-action_updates AS workVersion,action_version AS actionVersion,settings_version,providers,summary,unixepoch() AS now FROM feed_clock WHERE id=1',
    )
    .first();
}

export function compare(a, b) {
  return (
    a.tier - b.tier ||
    (a.date === b.date ? (a.id < b.id ? -1 : a.id > b.id ? 1 : 0) : a.date > b.date ? -1 : 1)
  );
}

function unpack(results, rows) {
  for (const page of results) {
    for (const [key, row] of Object.entries(JSON.parse(page.items))) {
      row.slot ??= Number(key);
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
}

// Pages made up entirely of handled cards can only contribute to the tail.
// Their high-water dates can overestimate recency but never hide a newer card.
async function fillTail(db, rows) {
  const active = rows.filter((r) => r.tier !== 3).length;
  if (active >= 150) return;
  let cursor;
  for (;;) {
    const result = cursor
      ? await db
          .prepare(
            'SELECT page,items,newest FROM feed_heads WHERE active=0 AND (newest,page)<(?,?) ORDER BY newest DESC,page DESC LIMIT 8',
          )
          .bind(cursor.newest, cursor.page)
          .all()
      : await db
          .prepare(
            'SELECT page,items,newest FROM feed_heads WHERE active=0 ORDER BY newest DESC,page DESC LIMIT 2',
          )
          .all();
    unpack(result.results, rows);
    if (result.results.length < (cursor ? 8 : 2)) return;
    cursor = result.results.at(-1);
    if (rows.filter((r) => r.tier !== 3 || r.date > cursor.newest).length >= 150) return;
  }
}

export async function visible(db, grouping, jobsOnly = false) {
  const sql = grouping
    ? 'SELECT items FROM feed_heads INDEXED BY head_active WHERE active>0'
    : 'SELECT items FROM feed_pages';
  const rows = [];
  unpack((await db.prepare(sql).all()).results, rows);
  if (jobsOnly) return rows;
  if (grouping) {
    await fillTail(db, rows);
    // Only an unresolved delivery can outlive a newer card in its thread.
    // Count it once, exclude it from history, and keep its recovery controls.
    const { results: unresolved } = await db
      .prepare(
        `
      SELECT e.rowid AS slot, e.id, e.created_at AS date, e.status, e.project, a.delivery,
        (SELECT rowid FROM events INDEXED BY events_latest WHERE retired=0
          AND coalesce(thread_key,id)=(e.thread_key||'') ORDER BY created_at DESC,rowid DESC LIMIT 1) AS head
      FROM actions a INDEXED BY actions_unresolved CROSS JOIN events e ON e.id=a.event_id
      WHERE a.delivery IN ('queued','uncertain') AND a.dismissed_at IS NULL
        AND e.thread_key IS NOT NULL AND e.retired=0`,
      )
      .all();
    const heads = new Map(rows.map((row) => [row.slot, row]));
    for (const row of rows) row.older = row.members - 1;
    for (const pending of unresolved) {
      if (pending.head === pending.slot) continue;
      const head = heads.get(pending.head);
      if (head) head.older--;
      rows.push({ ...pending, superseded: true, tier: pending.delivery === 'queued' ? 3 : 1 });
    }
    return rows;
  }
  // In flat mode all rows are visible but older failures are still stale.
  const latest = new Map();
  for (const row of rows) {
    const key = row.thread || row.id;
    const previous = latest.get(key);
    if (
      !previous ||
      previous.date < row.date ||
      (previous.date === row.date && previous.slot < row.slot)
    ) {
      if (previous) previous.superseded = true;
      latest.set(key, row);
    } else row.superseded = true;
  }
  return rows;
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
