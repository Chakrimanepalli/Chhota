import { makeHandler, json, err, html, esc, now, readJson, v, currentUser, rateLimit, rid, HttpError, isAdmin, log } from './core.js';

const PLANS = {
  free: { name: 'Free', price: 0, limits: { links: 25, custom: false, expiry: false, csv: false }, features: ['25 short links', 'Click stats: day, country, device, source', 'QR code for every link', 'Bot clicks not counted'] },
  pro: { name: 'Pro', price: 149, popular: true, limits: { links: 1000, custom: true, expiry: true, csv: true }, features: ['1,000 short links', 'Choose your own short word', 'Links that expire on a date', 'Click CSV export', 'Everything in Free'] },
  business: { name: 'Business', price: 499, limits: { links: 10000, custom: true, expiry: true, csv: true }, features: ['10,000 short links', 'Everything in Pro', 'Best for agencies and shops'] },
};
const lim = (plan) => PLANS[plan]?.limits || PLANS.free.limits;
const RESERVED = new Set(['app', 'api', 'admin', 'login', 'signup', 'pricing', 'about', 'help', 'terms', 'privacy', 'qr', '404', 'index', 'static', 'assets']);
const BOT = /bot|crawl|spider|slurp|facebookexternalhit|whatsapp|telegram|preview|curl|wget|python-requests|headless/i;
const ALPHA = 'abcdefghjkmnpqrstuvwxyz23456789';

async function auth(env, req) {
  const u = await currentUser(env, req);
  if (!u) throw new HttpError(401, 'Please log in');
  return u;
}
async function ownLink(env, u, id) {
  const l = await env.DB.prepare('SELECT * FROM links WHERE id = ? AND user_id = ?').bind(id, u.id).first();
  if (!l) throw new HttpError(404, 'Link not found');
  return l;
}
function randomSlug(n = 6) {
  const b = crypto.getRandomValues(new Uint8Array(n));
  return [...b].map((x) => ALPHA[x % ALPHA.length]).join('');
}
function checkSlug(s) {
  s = String(s || '').trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9_-]{2,39}$/.test(s)) throw new HttpError(400, 'Short word must be 3 to 40 letters, numbers, - or _');
  if (RESERVED.has(s)) throw new HttpError(409, 'That short word is reserved. Try another.');
  return s;
}
function targetUrl(raw, req) {
  const u = new URL(v.url(raw, 'Long link'));
  if (u.hostname === new URL(req.url).hostname) throw new HttpError(400, "A short link can't point back to this site");
  if (u.username || u.password) throw new HttpError(400, "Links with a username or password inside aren't allowed");
  if (u.toString().length > 2000) throw new HttpError(400, 'Long link is too long (max 2,000 characters)');
  return u.toString();
}
function device(ua) {
  if (/ipad|tablet/i.test(ua)) return 'Tablet';
  if (/mobi|android|iphone/i.test(ua)) return 'Mobile';
  return 'Desktop';
}
function refHost(req) {
  try { return new URL(req.headers.get('referer') || '').hostname.replace(/^www\./, '') || null; } catch { return null; }
}
const page = (title, msg, status) => html(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><meta name="robots" content="noindex"><link rel="stylesheet" href="/theme.css"><link rel="stylesheet" href="/app.css"></head>
<body><main style="min-height:100vh;display:grid;place-items:center;padding:20px;text-align:center"><div class="card" style="max-width:440px;padding:36px"><h1 style="font-size:26px">${esc(title)}</h1><p class="muted">${esc(msg)}</p><p class="small muted" style="margin-top:22px">Short links by <a href="/">Chhota</a></p></div></main></body></html>`, status, { 'cache-control': 'no-store' });

async function redirect(req, env, ctx, slug) {
  const l = await env.DB.prepare('SELECT id, url, expires_at, disabled FROM links WHERE slug = ?').bind(slug).first();
  if (!l) return null;
  if (l.disabled) return page('This link was turned off', 'It broke our rules, so it no longer opens.', 410);
  if (l.expires_at && l.expires_at < now()) return page('This link has expired', 'The owner set it to stop working after a date.', 410);
  const ua = req.headers.get('user-agent') || '';
  if (!BOT.test(ua) && req.method === 'GET') {
    const country = req.cf?.country || null;
    ctx.waitUntil(env.DB.batch([
      env.DB.prepare('INSERT INTO clicks (link_id, ts, country, referrer, device) VALUES (?, ?, ?, ?, ?)').bind(l.id, now(), country, refHost(req), device(ua)),
      env.DB.prepare('UPDATE links SET clicks = clicks + 1 WHERE id = ?').bind(l.id),
    ]).catch((e) => log({ level: 'warn', msg: 'click log failed', e: e.message })));
  }
  return new Response(null, { status: 302, headers: { location: l.url, 'cache-control': 'private, no-store', 'x-robots-tag': 'noindex' } });
}

function toCsv(rows) {
  const q = (s) => { s = String(s ?? ''); if (/^[=+\-@]/.test(s)) s = "'" + s; return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  return [['clicked_at', 'country', 'source', 'device'].join(','), ...rows.map((r) => [new Date(r.ts * 1000).toISOString(), r.country, r.referrer || 'direct', r.device].map(q).join(','))].join('\n');
}

// Static files: with the Worker in front of every path, ask the assets binding directly.
async function assets(env, req, url) {
  const r = await env.ASSETS.fetch(new Request(url.toString(), { method: req.method, headers: req.headers }));
  const body = await r.arrayBuffer();
  return new Response(req.method === 'HEAD' ? null : body, { status: r.status, headers: r.headers });
}

async function route(req, env, url, ctx) {
  // Free plan allows only 5 cron triggers per account, so housekeeping runs on about 1 in 100 requests.
  if (Math.random() < 0.01) ctx.waitUntil(product.cleanup(env).catch((e) => log({ level: 'warn', msg: 'cleanup failed', e: e.message })));
  const p = url.pathname, M = req.method;
  let m;
  if ((m = p.match(/^\/([A-Za-z0-9][A-Za-z0-9_-]{2,39})\/?$/)) && (M === 'GET' || M === 'HEAD') && !RESERVED.has(m[1].toLowerCase())) {
    const r = await redirect(req, env, ctx, m[1].toLowerCase());
    if (r) return r;
  }
  if (!p.startsWith('/api/')) return assets(env, req, url);

  if (p === '/api/overview' && M === 'GET') {
    const u = await auth(env, req);
    const t = await env.DB.prepare('SELECT COUNT(*) n, COALESCE(SUM(clicks),0) c FROM links WHERE user_id = ?').bind(u.id).first();
    const days = (await env.DB.prepare(`SELECT date(k.ts, 'unixepoch') d, COUNT(*) c FROM clicks k JOIN links l ON l.id = k.link_id WHERE l.user_id = ? AND k.ts > ? GROUP BY d ORDER BY d`).bind(u.id, now() - 14 * 86400).all()).results;
    const top = (await env.DB.prepare('SELECT id, slug, title, url, clicks FROM links WHERE user_id = ? ORDER BY clicks DESC, id DESC LIMIT 6').bind(u.id).all()).results;
    return json({ links: t.n, clicks: t.c, days, top });
  }
  if (p === '/api/links' && M === 'GET') {
    const u = await auth(env, req);
    const q = `%${String(url.searchParams.get('q') || '').slice(0, 80)}%`;
    const rows = (await env.DB.prepare('SELECT * FROM links WHERE user_id = ? AND (slug LIKE ? OR url LIKE ? OR COALESCE(title, \'\') LIKE ?) ORDER BY id DESC LIMIT 500').bind(u.id, q, q, q).all()).results;
    return json({ links: rows, limits: lim(u.plan) });
  }
  if (p === '/api/links' && M === 'POST') {
    const u = await auth(env, req);
    if (!(await rateLimit(env, `mk:${u.id}`, 60, 3600))) return err(429, 'Too many new links this hour. Try again later.');
    const c = await env.DB.prepare('SELECT COUNT(*) c FROM links WHERE user_id = ?').bind(u.id).first();
    if (c.c >= lim(u.plan).links) return err(402, `Your plan allows ${lim(u.plan).links} links. Upgrade to add more.`);
    const b = await readJson(req);
    const dest = targetUrl(b.url, req);
    const title = v.optStr(b.title, 100) || null;
    if (b.slug && !lim(u.plan).custom) return err(402, 'Choosing your own short word is on the Pro plan');
    if (b.expires_at && !lim(u.plan).expiry) return err(402, 'Links that expire are on the Pro plan');
    const exp = b.expires_at ? Math.floor(new Date(b.expires_at).getTime() / 1000) : null;
    if (b.expires_at && (!exp || exp < now())) return err(400, 'Expiry date must be in the future');
    let slug = b.slug ? checkSlug(b.slug) : null;
    if (slug && (await env.DB.prepare('SELECT 1 FROM links WHERE slug = ?').bind(slug).first())) return err(409, 'That short word is taken. Try another.');
    for (let i = 0; !slug && i < 6; i++) {
      const s = randomSlug(i < 3 ? 6 : 8);
      if (!(await env.DB.prepare('SELECT 1 FROM links WHERE slug = ?').bind(s).first())) slug = s;
    }
    const row = await env.DB.prepare('INSERT INTO links (user_id, slug, url, title, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?) RETURNING *').bind(u.id, slug, dest, title, exp, now()).first();
    return json({ link: row }, 201);
  }
  if ((m = p.match(/^\/api\/links\/(\d+)$/))) {
    const u = await auth(env, req);
    const l = await ownLink(env, u, Number(m[1]));
    if (M === 'GET') return json({ link: l });
    if (M === 'PATCH') {
      const b = await readJson(req);
      const dest = b.url === undefined ? l.url : targetUrl(b.url, req);
      const title = b.title === undefined ? l.title : v.optStr(b.title, 100) || null;
      let exp = l.expires_at;
      if (b.expires_at !== undefined) {
        if (b.expires_at && !lim(u.plan).expiry) return err(402, 'Links that expire are on the Pro plan');
        exp = b.expires_at ? Math.floor(new Date(b.expires_at).getTime() / 1000) : null;
        if (b.expires_at && !exp) return err(400, 'Expiry date is not valid');
      }
      await env.DB.prepare('UPDATE links SET url = ?, title = ?, expires_at = ? WHERE id = ?').bind(dest, title, exp, l.id).run();
      return json({ link: await ownLink(env, u, l.id) });
    }
    if (M === 'DELETE') {
      await env.DB.batch([env.DB.prepare('DELETE FROM clicks WHERE link_id = ?').bind(l.id), env.DB.prepare('DELETE FROM links WHERE id = ?').bind(l.id)]);
      return json({ ok: true });
    }
  }
  if ((m = p.match(/^\/api\/links\/(\d+)\/stats$/)) && M === 'GET') {
    const u = await auth(env, req);
    const l = await ownLink(env, u, Number(m[1]));
    const since = now() - 30 * 86400;
    const q = (col) => env.DB.prepare(`SELECT COALESCE(${col}, 'Unknown') k, COUNT(*) c FROM clicks WHERE link_id = ? AND ts > ? GROUP BY k ORDER BY c DESC LIMIT 10`).bind(l.id, since).all();
    const [days, countries, sources, devices] = await Promise.all([
      env.DB.prepare(`SELECT date(ts, 'unixepoch') d, COUNT(*) c FROM clicks WHERE link_id = ? AND ts > ? GROUP BY d ORDER BY d`).bind(l.id, since).all(),
      q('country'), env.DB.prepare(`SELECT COALESCE(referrer, 'Direct or app') k, COUNT(*) c FROM clicks WHERE link_id = ? AND ts > ? GROUP BY k ORDER BY c DESC LIMIT 10`).bind(l.id, since).all(), q('device'),
    ]);
    return json({ link: l, days: days.results, countries: countries.results, sources: sources.results, devices: devices.results });
  }
  if ((m = p.match(/^\/api\/links\/(\d+)\/clicks\.csv$/)) && M === 'GET') {
    const u = await auth(env, req);
    const l = await ownLink(env, u, Number(m[1]));
    if (!lim(u.plan).csv) return err(402, 'Click export is on the Pro plan');
    const rows = (await env.DB.prepare('SELECT * FROM clicks WHERE link_id = ? ORDER BY ts DESC LIMIT 50000').bind(l.id).all()).results;
    return new Response(toCsv(rows), { headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="${l.slug}-clicks.csv"` } });
  }
  // Admin: turn off a harmful link by its short word.
  if (p === '/api/moderate' && M === 'POST') {
    const u = await auth(env, req);
    if (!isAdmin(env, u)) return err(403, 'Admins only');
    const b = await readJson(req);
    const r = await env.DB.prepare('UPDATE links SET disabled = ? WHERE slug = ? RETURNING id, slug, url, user_id, disabled').bind(b.disabled === false ? 0 : 1, String(b.slug || '').toLowerCase()).first();
    if (!r) return err(404, 'No link with that short word');
    log({ msg: 'moderate link', admin: u.id, slug: r.slug, disabled: r.disabled });
    return json({ link: r });
  }
  return null;
}

const product = {
  name: 'Chhota',
  PLANS,
  route,
  async cleanup(env) {
    await env.DB.batch([
      env.DB.prepare('DELETE FROM rate_limits WHERE window_start < ?').bind(now() - 86400),
      env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(now()),
      env.DB.prepare('DELETE FROM clicks WHERE ts < ?').bind(now() - 400 * 86400),
    ]);
  },
  async usage(env, u) {
    const c = await env.DB.prepare('SELECT COUNT(*) c FROM links WHERE user_id = ?').bind(u.id).first();
    return [{ label: 'Links', used: c.c, limit: lim(u.plan).links }];
  },
  async adminStats(env) {
    const c = await env.DB.prepare('SELECT (SELECT COUNT(*) FROM links) l, (SELECT COUNT(*) FROM clicks WHERE ts > ?) k, (SELECT COUNT(*) FROM links WHERE disabled = 1) d').bind(now() - 86400).first();
    return [{ label: 'Links', value: c.l }, { label: 'Clicks 24h', value: c.k }, { label: 'Links turned off', value: c.d }];
  },
  async deleteUserData(env, uid) {
    await env.DB.batch([
      env.DB.prepare('DELETE FROM clicks WHERE link_id IN (SELECT id FROM links WHERE user_id = ?)').bind(uid),
      env.DB.prepare('DELETE FROM links WHERE user_id = ?').bind(uid),
    ]);
  },
};
export default makeHandler(product);
