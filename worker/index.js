import { clock } from './catalog.js';
import { feedPage, history, work, saveInsights } from './smart-feed.js';
import { webLink } from './public/thread-links.js';
import { validInteraction, normalizeAnswer, keyPattern } from './interaction.js';
import { preferences, readSettings, providers, saveSummary } from './preferences.js';
import { bearer, owner } from './auth.js';

const uuid = /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const json = (data, status = 200) =>
  Response.json(data, { status, headers: { 'cache-control': 'private, no-store' } });
function check(valid, status = 400) {
  if (!valid) throw json({ error: status }, status);
}
const validText = (s, max) => typeof s === 'string' && !!s.trim() && s.length <= max;
const statuses = ['turn_completed', 'pr_ready', 'pending_question', 'error'];

async function ingest(req, { DB, MEDIA }) {
  check(req.headers.get('content-type')?.startsWith('multipart/form-data'));
  const data = await req.formData().catch(() => null);
  check(data);
  const media = data.getAll('media');
  const e = JSON.parse(data.get('event'));
  check(
    e &&
      /^[a-f0-9]{64}$/.test(e.dedupe_key) &&
      validText(e.title, 256) &&
      validText(e.project, 180) &&
      typeof e.branch === 'string' &&
      e.branch.length <= 256 &&
      statuses.includes(e.status) &&
      (validText(e.summary, 2000) || (e.interaction?.source === 'mcp' && e.summary === '')) &&
      (e.subtitle == null || validText(e.subtitle, 700)) &&
      ((e.interaction?.source === 'mcp' && e.url === '') ||
        (validText(e.url, 2048) && webLink(e.url))) &&
      validText(e.created_at, 40) &&
      Number.isFinite(Date.parse(e.created_at)),
  );
  check(
    media.length >= 1 &&
      media.length <= 6 &&
      media.every(
        (file) =>
          file.size > 0 &&
          file.size <= 8 * 1024 * 1024 &&
          ['image/svg+xml', 'image/png', 'image/jpeg', 'image/webp'].includes(file.type),
      ),
  );
  check(!e.interaction || validInteraction(e.interaction, e.status, media.length));
  const interaction = e.interaction ? JSON.stringify(e.interaction) : null;
  const review = e.review ? JSON.stringify(e.review) : null;
  check(!review || review.length <= 4096);
  const threadKey = !interaction && e.status !== 'pending_question' ? webLink(e.url) : null;
  const find = () => DB.prepare('SELECT id FROM events WHERE dedupe_key=?').bind(e.dedupe_key).first();
  const old = await find();
  if (old) {
    // Refresh a question imported before structured choices existed. Never replace an answer.
    if (e.interaction?.source === 'native') {
      await DB.prepare(
        `UPDATE events SET interaction=?,summary=?,retired=0 WHERE id=? AND status='pending_question'
        AND (interaction IS NULL OR interaction=?) AND NOT EXISTS (SELECT 1 FROM actions WHERE event_id=?)`,
      )
        .bind(interaction, e.summary, old.id, interaction, old.id)
        .run();
    }
    return json(old);
  }
  const id = crypto.randomUUID();
  const key = 'covers/' + id;
  const keys = media.map((_, i) => (i ? key + '/' + i : key));
  try {
    for (const [i, file] of media.entries()) {
      await MEDIA.put(keys[i], await file.arrayBuffer(), { httpMetadata: { contentType: file.type } });
    }
  } catch (error) {
    await MEDIA.delete(keys);
    throw error;
  }
  const result = await DB.prepare(
    'INSERT INTO events (id,dedupe_key,project,title,branch,status,url,summary,created_at,media_key,subtitle,interaction,review,media_count,thread_key) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(dedupe_key) DO NOTHING',
  )
    .bind(
      id,
      e.dedupe_key,
      e.project,
      e.title,
      e.branch,
      e.status,
      webLink(e.url) || '',
      e.summary,
      new Date(e.created_at).toISOString(),
      key,
      e.subtitle ?? null,
      interaction,
      review,
      media.length,
      threadKey,
    )
    .run();
  if (result.meta.changes) return json({ id }, 201);
  await MEDIA.delete(keys);
  return json(await find());
}

async function decision(req, DB) {
  const body = await req.json();
  check(
    body &&
      uuid.test(body.id) &&
      uuid.test(body.event_id) &&
      ['approve', 'skip', 'comment', 'answer'].includes(body.kind),
  );
  const { id, event_id, kind } = body;
  const text = kind === 'comment' ? typeof body.text === 'string' && body.text.trim() : '';
  check(kind !== 'comment' || validText(text, 2000));
  const event = await DB.prepare('SELECT status,interaction FROM events WHERE id=? AND retired=0')
    .bind(event_id)
    .first();
  check(event, 404);
  check(kind !== 'approve' || ['turn_completed', 'pr_ready'].includes(event.status));
  const interaction = event.interaction && JSON.parse(event.interaction);
  let answer = null;
  if (interaction?.type === 'info') check(kind === 'skip');
  else if (interaction) {
    check(kind === 'answer');
    const normalized = normalizeAnswer(interaction, body.answer);
    check(normalized);
    answer = JSON.stringify(normalized);
  } else check(kind !== 'answer');
  // The original actions table allows three kinds. An answer is a structured
  // reply distinguished by answer IS NOT NULL, never executable free text.
  const storedKind = kind === 'answer' ? 'comment' : kind;
  const result = await DB.prepare(
    'INSERT INTO actions(id,event_id,kind,text,answer) SELECT ?,?,?,?,? FROM events WHERE id=? AND retired=0 AND interaction IS ? ON CONFLICT DO NOTHING',
  )
    .bind(id, event_id, storedKind, text, answer, event_id, event.interaction)
    .run();
  const row = await DB.prepare('SELECT * FROM actions WHERE event_id=?').bind(event_id).first();
  check(row?.id === id && row.kind === storedKind && row.text === text && row.answer === answer, 409);
  return json({ delivery: row.delivery }, result.meta.changes ? 201 : 200);
}
// Recovery never accepts a replacement command. A failed request may be
// requeued once per attempt, only while it still belongs to the newest card.
async function recover(req, db) {
  const { event_id, attempt, operation } = (await req.json()) || {};
  check(uuid.test(event_id) && uuid.test(attempt) && ['retry', 'dismiss'].includes(operation));
  const row =
    operation === 'dismiss'
      ? await db
          .prepare(
            `UPDATE actions SET dismissed_at=CURRENT_TIMESTAMP
        WHERE event_id=? AND coalesce(retry_id,id)=? AND delivery IN ('failed','uncertain')
        AND dismissed_at IS NULL RETURNING event_id`,
          )
          .bind(event_id, attempt)
          .first()
      : await db
          .prepare(
            `UPDATE actions SET delivery='queued', retry_id=?, ack_at=NULL, failure_reason=NULL
        WHERE event_id=? AND coalesce(retry_id,id)=? AND delivery='failed'
        AND coalesce(failure_reason,'')!='stale' AND dismissed_at IS NULL
        AND EXISTS (SELECT 1 FROM events e WHERE e.id=actions.event_id AND e.retired=0
          AND NOT EXISTS (SELECT 1 FROM events newer WHERE newer.thread_key=e.thread_key
            AND newer.retired=0 AND (newer.created_at,newer.rowid)>(e.created_at,e.rowid)))
        RETURNING event_id`,
          )
          .bind(crypto.randomUUID(), event_id, attempt)
          .first();
  check(row, 409);
  return json({ delivery: operation === 'dismiss' ? 'skipped' : 'queued' });
}

async function bridge(req, path, env) {
  const { DB } = env;
  check(await bearer(req, env.BRIDGE_TOKEN), 401);
  if (path === '/api/bridge/insights/jobs' && req.method === 'POST') {
    const { projects } = await req.json();
    check(Array.isArray(projects) && projects.every((p) => validText(p, 180)));
    return json(await work(DB, projects));
  }
  if (path === '/api/bridge/insights' && req.method === 'GET') return json(await work(DB));
  if (path === '/api/bridge/insights' && req.method === 'POST') {
    const receipt = await saveInsights(DB, await req.json());
    check(receipt);
    return json(receipt);
  }
  if (path === '/api/bridge/review' && req.method === 'POST') {
    const { id, key, review, created_at } = await req.json();
    check(
      uuid.test(id) &&
        keyPattern.test(key) &&
        review &&
        JSON.stringify(review).length <= 4096 &&
        Number.isFinite(Date.parse(created_at)),
    );
    const text = JSON.stringify(review);
    const result = await DB.prepare(
      `UPDATE events SET review=?,created_at=max(created_at,?),
      revision=revision+1,priority_key=NULL,summary_key=NULL,priority_json=NULL,subtitle=NULL
      WHERE id=? AND dedupe_key=? AND interaction IS NULL AND review IS NOT ?`,
    )
      .bind(text, new Date(created_at).toISOString(), id, key, text)
      .run();
    return json({ updated: Number(!!result.meta.changes) });
  }
  if (path === '/api/bridge/providers' && req.method === 'POST') {
    check(await providers(DB, await req.json()));
    return json({ ok: true });
  }
  if (path === '/api/bridge/questions/sync' && req.method === 'POST') {
    const keys = (await req.json())?.keys;
    check(Array.isArray(keys) && keys.every((k) => typeof k === 'string' && keyPattern.test(k)));
    // A temporarily archived project may return with the same open request.
    // The local journal already knows its card, so reconcile both directions.
    const encoded = JSON.stringify(keys);
    const [result] = await DB.batch([
      DB.prepare(
        `UPDATE events SET retired=1 WHERE status='pending_question'
        AND retired=0 AND COALESCE(json_extract(interaction,'$.source'),'native')='native'
        AND dedupe_key NOT IN (SELECT value FROM json_each(?))
        AND NOT EXISTS (SELECT 1 FROM actions WHERE event_id=events.id) RETURNING 1`,
      ).bind(encoded),
      DB.prepare(
        `UPDATE events SET retired=0 WHERE retired=1 AND status='pending_question'
        AND json_extract(interaction,'$.source')='native'
        AND dedupe_key IN (SELECT value FROM json_each(?))
        AND NOT EXISTS (SELECT 1 FROM actions WHERE event_id=events.id)`,
      ).bind(encoded),
    ]);
    return json({ retired: result.results.length });
  }
  if (path === '/api/bridge/events' && req.method === 'POST') return ingest(req, env);
  if (path === '/api/bridge/actions' && req.method === 'GET') {
    const { results } = await DB.prepare(
      `SELECT coalesce(a.retry_id,a.id) AS id,CASE WHEN a.answer IS NULL THEN a.kind ELSE 'answer' END AS kind,
       a.text,a.answer,a.event_id,e.dedupe_key,json_extract(e.interaction,'$.source') AS source FROM actions a JOIN events e ON e.id=a.event_id WHERE a.delivery='queued' ORDER BY a.created_at LIMIT 30`,
    ).all();
    const state = await clock(DB);
    return json({
      actions: results.map((row) => ({ ...row, answer: row.answer && JSON.parse(row.answer) })),
      settings: readSettings(state),
      version: state.version,
      workVersion: state.workVersion,
      actionVersion: state.actionVersion,
    });
  }
  const match = path.match(/^\/api\/bridge\/actions\/([a-f0-9-]+)\/ack$/);
  if (match && req.method === 'POST') {
    const { delivery, reason } = (await req.json()) || {};
    const failureReason = delivery === 'failed' && reason === 'stale' ? 'stale' : null;
    check(['delivered', 'dry_run', 'skipped', 'failed', 'uncertain'].includes(delivery));
    const row = await DB.prepare(
      "UPDATE actions SET delivery=?,failure_reason=coalesce(failure_reason,?),ack_at=COALESCE(ack_at,CURRENT_TIMESTAMP) WHERE ((retry_id IS NULL AND id=?3) OR retry_id=?3) AND delivery IN ('queued',?4) RETURNING delivery",
    )
      .bind(delivery, failureReason, match[1], delivery)
      .first();
    check(row, 409);
    return json(row);
  }
  return json({ error: 404 }, 404);
}
async function route(req, env) {
  const url = new URL(req.url),
    path = url.pathname;
  if (path === '/health' && req.method === 'GET') return json({ ok: true });
  if (req.method === 'POST') {
    const size = Number(req.headers.get('content-length') || 0);
    check(size > 0 && size <= (path === '/api/bridge/events' ? 9 * 1024 * 1024 : 128 * 1024), 413);
  }
  if (path.startsWith('/api/bridge/') || path === '/api/bridge') return bridge(req, path, env);
  if (path.startsWith('/api/') || env.AUTH_MODE !== 'passcode') check(await owner(req, env), 401);
  if (path === '/api/settings' && req.method === 'GET') return json(await preferences(env.DB));
  if (path === '/api/events' && req.method === 'GET') {
    const { events, etag } = await feedPage(
      env.DB,
      req.headers.get('if-none-match'),
      req.headers.get('x-t3-delta') === '1',
    );
    const headers = { etag, 'cache-control': 'private, no-store' };
    return events
      ? Response.json({ events }, { headers })
      : new Response(null, { status: 304, headers });
  }
  const historyPath = path.match(/^\/api\/events\/([a-f0-9-]+)\/history$/);
  if (historyPath && req.method === 'GET') {
    check(uuid.test(historyPath[1]), 404);
    return json({ events: await history(env.DB, historyPath[1]) });
  }
  if (
    ['/api/actions', '/api/actions/recover', '/api/settings'].includes(path) &&
    req.method === 'POST'
  ) {
    check(!req.headers.has('origin') || req.headers.get('origin') === url.origin, 403);
    check(req.headers.get('content-type')?.split(';')[0] === 'application/json', 415);
    if (path === '/api/settings') {
      check(await saveSummary(env.DB, await req.json()));
      return json(await preferences(env.DB));
    }
    if (path === '/api/actions/recover') return recover(req, env.DB);
    return decision(req, env.DB);
  }
  if (path.startsWith('/api/media/') && req.method === 'GET') {
    const match = path.match(/^\/api\/media\/([a-f0-9-]+)(?:\/([1-5]))?$/);
    check(match && uuid.test(match[1]), 404);
    const record = await env.DB.prepare(
      'SELECT media_key,media_count FROM events WHERE id=? AND retired=0',
    )
      .bind(match[1])
      .first();
    const index = Number(match[2] || 0);
    check(record && index < record.media_count, 404);
    const obj = await env.MEDIA.get(record.media_key + (index ? '/' + index : ''));
    check(obj, 404);
    return new Response(obj.body, {
      headers: {
        'content-type': obj.httpMetadata.contentType,
        'x-content-type-options': 'nosniff',
        'cache-control': 'private, no-store',
        'content-security-policy': "default-src 'none'; sandbox",
      },
    });
  }
  if (path.startsWith('/api/')) return json({ error: 404 }, 404);
  const asset = await env.ASSETS.fetch(req);
  const response = new Response(asset.body, asset);
  response.headers.set(
    'Content-Security-Policy',
    "default-src 'self'; img-src 'self' blob: data:; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'self'",
  );
  response.headers.set('Referrer-Policy', 'no-referrer');
  response.headers.set('X-Content-Type-Options', 'nosniff');
  return response;
}
export default {
  async fetch(req, env) {
    try {
      return await route(req, env);
    } catch (error) {
      if (error instanceof Response) return error;
      return json({ error: 'Request failed' }, error instanceof SyntaxError ? 400 : 500);
    }
  },
};
