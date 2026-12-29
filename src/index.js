import { makeHandler, json, err, html, esc, now, readJson, v, currentUser, rateLimit, rid, HttpError, isAdmin, log, sha256hex, hashPassword, verifyPassword, clientIp } from './core.js';

const PLANS = {
  free: { name: 'Free', price: 0, limits: { links: 25, custom: false, expiry: false, csv: false, password: false }, features: ['25 short links', 'Click stats: day, country, device, source', 'QR code for every link', 'Bot clicks not counted', 'Link-in-bio page', 'Bulk add up to 100 links', 'API with keys', 'UTM builder'] },
  pro: { name: 'Pro', price: 149, popular: true, limits: { links: 1000, custom: true, expiry: true, csv: true, password: true }, features: ['1,000 short links', 'Choose your own short word', 'Links that expire on a date', 'Password-protected links', 'Click CSV export', 'Everything in Free'] },
  business: { name: 'Business', price: 499, limits: { links: 10000, custom: true, expiry: true, csv: true, password: true }, features: ['10,000 short links', 'Everything in Pro', 'Best for agencies and shops'] },
};
const lim = (plan) => PLANS[plan]?.limits || PLANS.free.limits;
const RESERVED = new Set(['app', 'api', 'admin', 'login', 'signup', 'pricing', 'about', 'help', 'terms', 'privacy', 'qr', '404', 'index', 'static', 'assets']);
const BOT = /bot|crawl|spider|slurp|facebookexternalhit|whatsapp|telegram|preview|curl|wget|python-requests|headless/i;
const ALPHA = 'abcdefghjkmnpqrstuvwxyz23456789';

// API keys: "Authorization: Bearer ck_..." works for every /api/links route.
async function keyUser(env, req) {
  const h = req.headers.get('authorization') || '';
  const m = h.match(/^Bearer (ck_[A-Za-z0-9]{32})$/);
  if (!m) return null;
  const hash = await sha256hex(m[1]);
  const k = await env.DB.prepare('SELECT user_id FROM api_keys WHERE key_hash = ?').bind(hash).first();
  if (!k) throw new HttpError(401, 'API key not recognised');
  const u = await env.DB.prepare('SELECT id, email, name, plan, plan_expires FROM users WHERE id = ?').bind(k.user_id).first();
  if (!u) throw new HttpError(401, 'API key not recognised');
  if (u.plan !== 'free' && (!u.plan_expires || u.plan_expires < now())) u.plan = 'free';
  await env.DB.prepare('UPDATE api_keys SET last_used = ? WHERE key_hash = ?').bind(now(), hash).run();
  return u;
}
async function auth(env, req) {
  const u = (await keyUser(env, req)) || (await currentUser(env, req));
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
  const l = await env.DB.prepare('SELECT id, slug, url, expires_at, disabled, password_hash FROM links WHERE slug = ?').bind(slug).first();
  if (!l) return null;
  if (l.disabled) return page('This link was turned off', 'It broke our rules, so it no longer opens.', 410);
  if (l.expires_at && l.expires_at < now()) return page('This link has expired', 'The owner set it to stop working after a date.', 410);
  if (l.password_hash) {
    let bad = false;
    if (req.method === 'POST') {
      if (!(await rateLimit(env, `lpw:${l.id}:${clientIp(req)}`, 10, 900))) return page('Too many tries', 'Wait 15 minutes and try again.', 429);
      const f = await req.formData().catch(() => null);
      if (f && (await verifyPassword(String(f.get('password') || ''), l.password_hash))) return go(req, env, ctx, l, true);
      bad = true;
    }
    return html(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Protected link</title><meta name="robots" content="noindex"><link rel="stylesheet" href="/theme.css"><link rel="stylesheet" href="/app.css"></head>
<body><main style="min-height:100vh;display:grid;place-items:center;padding:20px"><form method="post" class="card" style="max-width:400px;width:100%;padding:32px"><h1 style="font-size:24px">This link is protected</h1><p class="muted">Enter the password the sender gave you.</p>
${bad ? '<div class="alert" role="alert">That password is wrong.</div>' : ''}<div class="field"><label for="pw">Password</label><input id="pw" name="password" type="password" required autofocus autocomplete="off"></div><button class="btn btn-primary" style="width:100%">Open link</button><p class="small muted" style="text-align:center;margin-top:18px">Short links by <a href="/">Chhota</a></p></form></main></body></html>`, bad ? 401 : 200, { 'cache-control': 'no-store' });
  }
  return go(req, env, ctx, l, req.method === 'GET');
}
function go(req, env, ctx, l, count) {
  const ua = req.headers.get('user-agent') || '';
  if (!BOT.test(ua) && count) {
    const country = req.cf?.country || null;
    ctx.waitUntil(env.DB.batch([
      env.DB.prepare('INSERT INTO clicks (link_id, ts, country, referrer, device) VALUES (?, ?, ?, ?, ?)').bind(l.id, now(), country, refHost(req), device(ua)),
      env.DB.prepare('UPDATE links SET clicks = clicks + 1 WHERE id = ?').bind(l.id),
    ]).catch((e) => log({ level: 'warn', msg: 'click log failed', e: e.message })));
  }
  return new Response(null, { status: req.method === 'POST' ? 303 : 302, headers: { location: l.url, 'cache-control': 'private, no-store', 'x-robots-tag': 'noindex' } });
}

function bioPage(b, links, origin, branding) {
  const c = /^#[0-9a-f]{6}$/i.test(b.color) ? b.color : '#6366f1';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(b.name)}</title><meta name="description" content="${esc(b.about || `Links from ${b.name}`)}">
<meta property="og:title" content="${esc(b.name)}"><link rel="icon" href="/favicon.svg"><link rel="stylesheet" href="/theme.css"><style>
body{margin:0;min-height:100vh;background:linear-gradient(160deg,${c}22,#fff 60%);font:16px/1.5 Inter,system-ui,sans-serif;color:#18181b}main{max-width:520px;margin:0 auto;padding:56px 18px}
.av{width:84px;height:84px;border-radius:50%;background:${c};color:#fff;display:grid;place-items:center;font:700 32px system-ui;margin:0 auto 14px}h1{text-align:center;margin:0;font-size:24px}.ab{text-align:center;color:#52525b;margin:8px 0 28px;white-space:pre-line}
a.l{display:block;text-align:center;padding:16px 18px;margin:0 0 12px;border-radius:14px;background:#fff;border:1px solid #e4e4e7;color:#18181b;text-decoration:none;font-weight:600;box-shadow:0 1px 2px rgba(0,0,0,.04);transition:transform .15s,border-color .15s}
a.l:hover,a.l:focus-visible{transform:translateY(-2px);border-color:${c};outline:none}.f{text-align:center;font-size:12px;margin-top:30px}.f a{color:#71717a}</style></head>
<body><main><div class="av" aria-hidden="true">${esc(b.name.trim().charAt(0).toUpperCase())}</div><h1>${esc(b.name)}</h1>${b.about ? `<p class="ab">${esc(b.about)}</p>` : '<div style="height:24px"></div>'}
${links.length ? links.map((l) => `<a class="l" href="${origin}/${esc(l.slug)}" rel="noopener">${esc(l.title || l.url.replace(/^https?:\/\//, '').slice(0, 60))}</a>`).join('') : '<p class="ab">No links yet.</p>'}
${branding ? '<p class="f"><a href="/">Make your own free page with Chhota</a></p>' : ''}</main></body></html>`;
}

async function makeLink(env, req, u, b) {
  const dest = targetUrl(b.url, req);
  const title = v.optStr(b.title, 100) || null;
  if (b.slug && !lim(u.plan).custom) throw new HttpError(402, 'Choosing your own short word is on the Pro plan');
  if (b.expires_at && !lim(u.plan).expiry) throw new HttpError(402, 'Links that expire are on the Pro plan');
  if (b.password && !lim(u.plan).password) throw new HttpError(402, 'Password-protected links are on the Pro plan');
  const exp = b.expires_at ? Math.floor(new Date(b.expires_at).getTime() / 1000) : null;
  if (b.expires_at && (!exp || exp < now())) throw new HttpError(400, 'Expiry date must be in the future');
  if (b.password && String(b.password).length < 4) throw new HttpError(400, 'Password must be at least 4 characters');
  let slug = b.slug ? checkSlug(b.slug) : null;
  if (slug && (await env.DB.prepare('SELECT 1 FROM links WHERE slug = ?').bind(slug).first())) throw new HttpError(409, 'That short word is taken. Try another.');
  for (let i = 0; !slug && i < 6; i++) {
    const s = randomSlug(i < 3 ? 6 : 8);
    if (!(await env.DB.prepare('SELECT 1 FROM links WHERE slug = ?').bind(s).first())) slug = s;
  }
  const pw = b.password ? await hashPassword(String(b.password).slice(0, 200)) : null;
  return env.DB.prepare('INSERT INTO links (user_id, slug, url, title, expires_at, password_hash, in_bio, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING *').bind(u.id, slug, dest, title, exp, pw, b.in_bio ? 1 : 0, now()).first();
}
const pub = (l) => { if (!l) return l; const { password_hash, ...r } = l; return { ...r, has_password: !!password_hash }; };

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
  if ((m = p.match(/^\/@([a-z0-9_-]{3,30})\/?$/i)) && M === 'GET') {
    const b = await env.DB.prepare('SELECT * FROM bio_pages WHERE handle = ?').bind(m[1].toLowerCase()).first();
    if (!b) return page('Page not found', 'No bio page has this name.', 404);
    const links = (await env.DB.prepare("SELECT slug, url, title FROM links WHERE user_id = ? AND in_bio = 1 AND disabled = 0 AND (expires_at IS NULL OR expires_at > ?) ORDER BY id DESC LIMIT 50").bind(b.user_id, now()).all()).results;
    const owner = await env.DB.prepare('SELECT plan, plan_expires FROM users WHERE id = ?').bind(b.user_id).first();
    const paid = owner && owner.plan !== 'free' && owner.plan_expires > now();
    return html(bioPage(b, links, url.origin, !paid), 200, { 'cache-control': 'no-cache' });
  }
  if ((m = p.match(/^\/([A-Za-z0-9][A-Za-z0-9_-]{2,39})\/?$/)) && (M === 'GET' || M === 'HEAD' || M === 'POST') && !RESERVED.has(m[1].toLowerCase())) {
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
    return json({ links: rows.map(pub), limits: lim(u.plan) });
  }
  if (p === '/api/links' && M === 'POST') {
    const u = await auth(env, req);
    if (!(await rateLimit(env, `mk:${u.id}`, 60, 3600))) return err(429, 'Too many new links this hour. Try again later.');
    const c = await env.DB.prepare('SELECT COUNT(*) c FROM links WHERE user_id = ?').bind(u.id).first();
    if (c.c >= lim(u.plan).links) return err(402, `Your plan allows ${lim(u.plan).links} links. Upgrade to add more.`);
    const row = await makeLink(env, req, u, await readJson(req));
    return json({ link: pub(row), short_url: `${url.origin}/${row.slug}` }, 201);
  }
  if (p === '/api/links/bulk' && M === 'POST') {
    const u = await auth(env, req);
    if (!(await rateLimit(env, `bulk:${u.id}`, 10, 3600))) return err(429, 'Too many bulk uploads this hour. Try again later.');
    const b = await readJson(req, 200000);
    const lines = String(b.text || '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean).slice(0, 100);
    if (!lines.length) return err(400, 'Paste at least one link');
    const c = await env.DB.prepare('SELECT COUNT(*) c FROM links WHERE user_id = ?').bind(u.id).first();
    let room = lim(u.plan).links - c.c;
    const made = [], failed = [];
    for (const [i, line] of lines.entries()) {
      const [rawUrl, ...rest] = line.split(',');
      if (room <= 0) { failed.push({ line: i + 1, error: 'Plan limit reached' }); continue; }
      try { const r = await makeLink(env, req, u, { url: rawUrl.trim(), title: rest.join(',').trim() }); made.push({ slug: r.slug, url: r.url, short_url: `${url.origin}/${r.slug}` }); room--; }
      catch (e) { failed.push({ line: i + 1, error: e.message }); }
    }
    return json({ made, failed }, 201);
  }
  if (p === '/api/keys' && M === 'GET') {
    const u = await currentUser(env, req); if (!u) return err(401, 'Please log in');
    return json({ keys: (await env.DB.prepare('SELECT prefix, created_at, last_used FROM api_keys WHERE user_id = ? ORDER BY created_at DESC').bind(u.id).all()).results });
  }
  if (p === '/api/keys' && M === 'POST') {
    const u = await currentUser(env, req); if (!u) return err(401, 'Please log in');
    const n = await env.DB.prepare('SELECT COUNT(*) c FROM api_keys WHERE user_id = ?').bind(u.id).first();
    if (n.c >= 5) return err(400, 'You can have 5 keys. Delete one first.');
    const b = crypto.getRandomValues(new Uint8Array(32)), A62 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    const key = 'ck_' + [...b].map((x) => A62[x % 62]).join('');
    await env.DB.prepare('INSERT INTO api_keys (key_hash, user_id, prefix, created_at) VALUES (?, ?, ?, ?)').bind(await sha256hex(key), u.id, key.slice(0, 9), now()).run();
    return json({ key, prefix: key.slice(0, 9) }, 201);
  }
  if ((m = p.match(/^\/api\/keys\/(ck_[A-Za-z0-9]{6})$/)) && M === 'DELETE') {
    const u = await currentUser(env, req); if (!u) return err(401, 'Please log in');
    await env.DB.prepare('DELETE FROM api_keys WHERE user_id = ? AND prefix = ?').bind(u.id, m[1]).run();
    return json({ ok: true });
  }
  if (p === '/api/bio' && M === 'GET') {
    const u = await auth(env, req);
    const b = await env.DB.prepare('SELECT * FROM bio_pages WHERE user_id = ?').bind(u.id).first();
    const links = (await env.DB.prepare('SELECT id, slug, title, url, in_bio FROM links WHERE user_id = ? AND disabled = 0 ORDER BY id DESC LIMIT 500').bind(u.id).all()).results;
    return json({ bio: b, links });
  }
  if (p === '/api/bio' && M === 'PUT') {
    const u = await auth(env, req);
    const b = await readJson(req);
    const handle = String(b.handle || '').trim().toLowerCase();
    if (!/^[a-z0-9_-]{3,30}$/.test(handle)) return err(400, 'Page name must be 3 to 30 letters, numbers, - or _');
    const name = v.str(b.name, 'Display name', 1, 60), about = v.optStr(b.about, 300) || null;
    const color = /^#[0-9a-f]{6}$/i.test(b.color || '') ? b.color : '#6366f1';
    const taken = await env.DB.prepare('SELECT user_id FROM bio_pages WHERE handle = ?').bind(handle).first();
    if (taken && taken.user_id !== u.id) return err(409, 'That page name is taken. Try another.');
    await env.DB.prepare('INSERT INTO bio_pages (user_id, handle, name, about, color, created_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET handle = excluded.handle, name = excluded.name, about = excluded.about, color = excluded.color').bind(u.id, handle, name, about, color, now()).run();
    if (Array.isArray(b.link_ids)) {
      const ids = b.link_ids.map(Number).filter(Number.isInteger).slice(0, 50);
      await env.DB.batch([env.DB.prepare('UPDATE links SET in_bio = 0 WHERE user_id = ?').bind(u.id), ...ids.map((id) => env.DB.prepare('UPDATE links SET in_bio = 1 WHERE id = ? AND user_id = ?').bind(id, u.id))]);
    }
    return json({ ok: true, url: `${url.origin}/@${handle}` });
  }
  if ((m = p.match(/^\/api\/links\/(\d+)$/))) {
    const u = await auth(env, req);
    const l = await ownLink(env, u, Number(m[1]));
    if (M === 'GET') return json({ link: pub(l) });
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
      let pw = l.password_hash;
      if (b.password !== undefined) {
        if (b.password && !lim(u.plan).password) return err(402, 'Password-protected links are on the Pro plan');
        if (b.password && String(b.password).length < 4) return err(400, 'Password must be at least 4 characters');
        pw = b.password ? await hashPassword(String(b.password).slice(0, 200)) : null;
      }
      const inBio = b.in_bio === undefined ? l.in_bio : b.in_bio ? 1 : 0;
      await env.DB.prepare('UPDATE links SET url = ?, title = ?, expires_at = ?, password_hash = ?, in_bio = ? WHERE id = ?').bind(dest, title, exp, pw, inBio, l.id).run();
      return json({ link: pub(await ownLink(env, u, l.id)) });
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
    return json({ link: pub(l), days: days.results, countries: countries.results, sources: sources.results, devices: devices.results });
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
      env.DB.prepare('DELETE FROM bio_pages WHERE user_id = ?').bind(uid),
      env.DB.prepare('DELETE FROM api_keys WHERE user_id = ?').bind(uid),
    ]);
  },
};
export default makeHandler(product);
