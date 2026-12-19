import { preferences, providers, saveSummary } from './preferences.js';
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
  const media = data.get('media');
  const e = JSON.parse(data.get('event'));
  check(
    e &&
      /^[a-f0-9]{64}$/.test(e.dedupe_key) &&
      validText(e.title, 256) &&
      validText(e.project, 180) &&
      typeof e.branch === 'string' &&
      e.branch.length <= 256 &&
      statuses.includes(e.status) &&
      validText(e.summary, 2000) &&
      (e.subtitle == null || validText(e.subtitle, 700)) &&
      validText(e.url, 2048) &&
      URL.canParse(e.url) &&
      ['https:', 't3-thread:'].includes(new URL(e.url).protocol) &&
      validText(e.created_at, 40) &&
      Number.isFinite(Date.parse(e.created_at)),
  );
  check(
    media?.size > 0 &&
      media.size <= 8 * 1024 * 1024 &&
      ['image/svg+xml', 'image/png', 'image/jpeg', 'image/webp'].includes(media.type),
  );
  const find = () => DB.prepare('SELECT id FROM events WHERE dedupe_key=?').bind(e.dedupe_key).first();
  const old = await find();
  if (old) return json(old);
  const id = crypto.randomUUID();
  const key = 'covers/' + id;
  await MEDIA.put(key, await media.arrayBuffer(), { httpMetadata: { contentType: media.type } });
  const result = await DB.prepare(
    'INSERT INTO events (id,dedupe_key,project,title,branch,status,url,summary,created_at,media_key,subtitle) VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(dedupe_key) DO NOTHING',
  )
    .bind(
      id,
      e.dedupe_key,
      e.project,
      e.title,
      e.branch,
      e.status,
      e.url,
      e.summary,
      new Date(e.created_at).toISOString(),
      key,
      e.subtitle ?? null,
    )
    .run();
  if (result.meta.changes) return json({ id }, 201);
  await MEDIA.delete(key);
  return json(await find());
}

async function decision(req, DB) {
  const body = await req.json();
  check(
    body &&
      uuid.test(body.id) &&
      uuid.test(body.event_id) &&
      ['approve', 'skip', 'comment'].includes(body.kind),
  );
  const { id, event_id, kind } = body;
  const text = kind === 'comment' ? typeof body.text === 'string' && body.text.trim() : '';
  check(kind !== 'comment' || validText(text, 2000));
  const event = await DB.prepare('SELECT status FROM events WHERE id=?').bind(event_id).first();
  check(event, 404);
  check(kind !== 'approve' || ['turn_completed', 'pr_ready'].includes(event.status));
  const result = await DB.prepare(
    'INSERT INTO actions(id,event_id,kind,text) VALUES(?,?,?,?) ON CONFLICT DO NOTHING',
  )
    .bind(id, event_id, kind, text)
    .run();
  const row = await DB.prepare('SELECT * FROM actions WHERE event_id=?').bind(event_id).first();
  check(row?.id === id && row.kind === kind && row.text === text, 409);
  return json({ delivery: row.delivery }, result.meta.changes ? 201 : 200);
}
async function bridge(req, path, env) {
  const { DB } = env;
  check(await bearer(req, env.BRIDGE_TOKEN), 401);
  if (path === '/api/bridge/providers' && req.method === 'POST') {
    check(await providers(DB, await req.json()));
    return json({ ok: true });
  }
  if (path === '/api/bridge/events' && req.method === 'POST') return ingest(req, env);
  if (path === '/api/bridge/actions' && req.method === 'GET') {
    const { results } = await DB.prepare(
      `SELECT a.id,a.kind,a.text,a.event_id,e.dedupe_key FROM actions a JOIN events e ON e.id=a.event_id WHERE a.delivery='queued' ORDER BY a.created_at LIMIT 30`,
    ).all();
    return json({ actions: results, settings: await preferences(DB) });
  }
  const match = path.match(/^\/api\/bridge\/actions\/([a-f0-9-]+)\/ack$/);
  if (match && req.method === 'POST') {
    const delivery = (await req.json())?.delivery;
    check(['delivered', 'dry_run', 'skipped', 'failed', 'uncertain'].includes(delivery));
    const row = await DB.prepare(
      "UPDATE actions SET delivery=?,ack_at=COALESCE(ack_at,CURRENT_TIMESTAMP) WHERE id=? AND delivery IN ('queued',?) RETURNING delivery",
    )
      .bind(delivery, match[1], delivery)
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
    check(size > 0 && size <= (path === '/api/bridge/events' ? 9 * 1024 * 1024 : 16384), 413);
  }
  if (path.startsWith('/api/bridge/') || path === '/api/bridge') return bridge(req, path, env);
  if (path.startsWith('/api/') || env.AUTH_MODE !== 'passcode') check(await owner(req, env), 401);
  if (path === '/api/settings' && req.method === 'GET') return json(await preferences(env.DB));
  if (path === '/api/events' && req.method === 'GET') {
    const { results } = await env.DB.prepare(
      `SELECT e.id,e.title,e.project,e.branch,e.status,e.url,e.summary,e.subtitle,e.created_at,a.delivery,a.kind AS decision_kind,'/api/media/'||e.id AS media_url
 FROM events e LEFT JOIN actions a ON a.event_id=e.id
 ORDER BY e.created_at DESC LIMIT 150`,
    ).all();
    return json({ events: results });
  }
  if (['/api/actions', '/api/settings'].includes(path) && req.method === 'POST') {
    check(!req.headers.has('origin') || req.headers.get('origin') === url.origin, 403);
    check(req.headers.get('content-type')?.split(';')[0] === 'application/json', 415);
    if (path === '/api/settings') {
      check(await saveSummary(env.DB, await req.json()));
      return json(await preferences(env.DB));
    }
    return decision(req, env.DB);
  }
  if (path.startsWith('/api/media/') && req.method === 'GET') {
    const key = await env.DB.prepare('SELECT media_key FROM events WHERE id=?')
      .bind(path.slice(11))
      .first('media_key');
    const obj = key && (await env.MEDIA.get(key));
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
