window.PRODUCT = {
  name: 'Chhota',
  logo: '<svg width="28" height="28" viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="9" fill="#6366f1"/><path d="M13.5 18.5l5-5M12 15l-2 2a3.5 3.5 0 0 0 5 5l2-2M20 17l2-2a3.5 3.5 0 0 0-5-5l-2 2" stroke="#fff" stroke-width="2.4" fill="none" stroke-linecap="round"/></svg>',
  authArt: { title: 'Short links your customers trust, with clicks you can count.', points: ['Turn long links into short ones in a second', 'See clicks by day, country, device and source', 'A QR code for every link, ready to print'] },
  nav: [
    { id: 'overview', label: 'Overview', icon: 'home' },
    { id: 'links', label: 'Links', icon: 'list' },
  ],
  views: {},
};
(() => {
  const V = window.PRODUCT.views;
  const short = (l) => `${location.origin}/${l.slug}`;
  let qrLib;
  const loadQr = () => qrLib || (qrLib = new Promise((res, rej) => { const s = document.createElement('script'); s.src = 'https://cdnjs.cloudflare.com/ajax/libs/qrcode-generator/1.4.4/qrcode.min.js'; s.onload = res; s.onerror = () => rej(new Error('Could not load the QR maker')); document.head.append(s); }));
  const fill = (rows, n) => Array.from({ length: n }, (_, i) => { const dt = new Date(Date.now() - (n - 1 - i) * 86400000).toISOString().slice(0, 10); return { d: dt, c: rows.find((x) => x.d === dt)?.c || 0 }; });
  const bars = (rows, label) => { const max = Math.max(1, ...rows.map((x) => x.c)); const w = 280 / rows.length;
    return `<svg viewBox="0 0 280 110" width="100%" height="140" role="img" aria-label="${label}">${rows.map((x, i) => `<rect x="${i * w + 1}" y="${100 - (x.c / max) * 90}" width="${Math.max(2, w - 3)}" height="${Math.max(2, (x.c / max) * 90)}" rx="2" fill="${x.c ? 'var(--brand)' : 'var(--line)'}"><title>${x.d}: ${x.c}</title></rect>`).join('')}</svg>`; };
  const list = (A, rows) => rows.length ? `<table class="t"><tbody>${rows.map((r) => `<tr><td>${A.esc(r.k)}</td><td style="text-align:right"><strong>${r.c}</strong></td></tr>`).join('')}</tbody></table>` : '<p class="small muted">No clicks yet.</p>';

  V.overview = async (el, A) => {
    el.innerHTML = `<div class="topbar"><h1>Overview</h1></div>${A.skeleton(4)}`;
    const d = await A.api('/api/overview');
    el.innerHTML = `<div class="topbar"><h1>Hi ${A.esc(A.me.name.split(' ')[0])}</h1><div class="spacer"></div><a class="btn btn-primary" href="#/app/links/new">+ New link</a></div>
      ${d.links ? '' : `<div class="card" style="margin-bottom:18px"><h3>Make your first short link</h3><p class="muted">Paste any long link, get a short one and a QR code. Share it anywhere and watch the clicks come in here.</p><a class="btn btn-primary" href="#/app/links/new">Shorten a link</a></div>`}
      <div class="grid g4" style="margin-bottom:18px"><div class="card stat"><div class="k">Links</div><div class="v">${d.links}</div></div><div class="card stat"><div class="k">Total clicks</div><div class="v">${d.clicks}</div></div>
        <div class="card stat"><div class="k">Clicks, 14 days</div><div class="v">${d.days.reduce((a, x) => a + x.c, 0)}</div></div><div class="card stat"><div class="k">Plan</div><div class="v" style="font-size:20px">${A.esc(A.me.plan_name)}</div></div></div>
      <div class="grid g2"><div class="card"><h3>Clicks, last 14 days</h3>${bars(fill(d.days, 14), 'Clicks per day')}</div>
      <div class="card"><h3>Top links</h3>${d.top.length ? `<table class="t"><tbody>${d.top.map((l) => `<tr><td><a href="#/app/link/${l.id}"><strong>/${A.esc(l.slug)}</strong></a><div class="small muted" style="max-width:260px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${A.esc(l.title || l.url)}</div></td><td style="text-align:right"><strong>${l.clicks}</strong></td></tr>`).join('')}</tbody></table>` : '<p class="muted">No links yet.</p>'}</div></div>
      ${A.me.is_admin ? `<form class="card" id="mod" style="margin-top:18px"><h3>Turn off a harmful link (admin)</h3><div class="row"><input name="slug" placeholder="short word" required style="max-width:240px"><button class="btn btn-danger">Turn off</button><button type="button" class="btn btn-ghost" id="mod-on">Turn back on</button></div></form>` : ''}`;
    const mod = el.querySelector('#mod');
    if (mod) {
      const go = async (disabled) => { try { const r = await A.api('/api/moderate', { method: 'POST', body: { slug: mod.slug.value, disabled } }); A.toast(`/${r.link.slug} is ${r.link.disabled ? 'off' : 'on'}`); } catch (e) { A.toast(e.message); } };
      mod.onsubmit = (e) => { e.preventDefault(); go(true); };
      mod.querySelector('#mod-on').onclick = () => go(false);
    }
  };

  function openLink(A, l) {
    const pro = A.me.plan !== 'free';
    const exp = l?.expires_at ? new Date(l.expires_at * 1000).toISOString().slice(0, 10) : '';
    A.modal(`<h3>${l ? 'Edit link' : 'New short link'}</h3><div id="lm"></div><form id="lf">
      <div class="field"><label for="lu">Long link</label><input id="lu" name="url" type="url" required value="${A.esc(l?.url || '')}" placeholder="https://example.com/a/very/long/page?ref=insta"></div>
      <div class="field"><label for="lt">Name (only you see it)</label><input id="lt" name="title" maxlength="100" value="${A.esc(l?.title || '')}" placeholder="Diwali sale post"></div>
      ${l ? '' : `<div class="field"><label for="ls">Short word${pro ? '' : ' (Pro)'}</label><input id="ls" name="slug" maxlength="40" ${pro ? '' : 'disabled'} placeholder="${pro ? 'diwali' : 'We pick a random one on Free'}"><div class="hint">${location.origin}/<em>word</em></div></div>`}
      <div class="field"><label for="le">Stop working after${pro ? '' : ' (Pro)'}</label><input id="le" name="expires_at" type="date" value="${exp}" ${pro ? '' : 'disabled'}></div>
      <div class="row" style="margin-top:16px">${l ? '<button type="button" class="btn btn-danger" id="dl">Delete link</button>' : ''}<span class="spacer"></span><button type="button" class="btn btn-ghost" data-close>Cancel</button><button class="btn btn-primary">${l ? 'Save' : 'Shorten'}</button></div></form>`, (m, close) => {
      m.querySelector('#lf').onsubmit = async (e) => {
        e.preventDefault(); const b = A.formData(e.target);
        if (b.expires_at) b.expires_at = `${b.expires_at}T23:59:59+05:30`; else if (l && pro) b.expires_at = '';
        if (!b.slug) delete b.slug; if (!pro) delete b.expires_at;
        try { const r = await A.api(l ? `/api/links/${l.id}` : '/api/links', { method: l ? 'PATCH' : 'POST', body: b }); close(); A.toast(l ? 'Saved' : 'Short link ready'); A.go(`#/app/link/${r.link.id}`); if (l) window.dispatchEvent(new HashChangeEvent('hashchange')); }
        catch (er) { m.querySelector('#lm').innerHTML = A.errorBox(er); }
      };
      m.querySelector('#dl')?.addEventListener('click', async () => { if (!confirm(`Delete /${l.slug}? It will stop working.`)) return; await A.api(`/api/links/${l.id}`, { method: 'DELETE' }); close(); A.toast('Link deleted'); A.go('#/app/links'); });
    });
  }

  V.links = async (el, A, param) => {
    el.innerHTML = `<div class="topbar"><h1>Links</h1></div>${A.skeleton()}`;
    const q = el.dataset.q || '';
    const d = await A.api(`/api/links?q=${encodeURIComponent(q)}`);
    el.innerHTML = `<div class="topbar"><h1>Links</h1><span class="badge">${d.links.length} of ${d.limits.links}</span><div class="spacer"></div><form id="sf" class="row"><input name="q" value="${A.esc(q)}" placeholder="Search" aria-label="Search links" style="width:200px"></form><button class="btn btn-primary" id="nl">+ New link</button></div>
      ${d.links.length ? `<div class="card" style="padding:0"><div class="table-wrap"><table class="t"><thead><tr><th>Short link</th><th>Goes to</th><th style="text-align:right">Clicks</th><th></th></tr></thead><tbody>${d.links.map((l) => `<tr><td><a href="#/app/link/${l.id}"><strong class="mono">/${A.esc(l.slug)}</strong></a>${l.title ? `<div class="small muted">${A.esc(l.title)}</div>` : ''}${l.disabled ? ' <span class="badge">Turned off</span>' : l.expires_at && l.expires_at * 1000 < Date.now() ? ' <span class="badge">Expired</span>' : ''}</td>
        <td class="small muted" style="max-width:340px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${A.esc(l.url)}</td><td style="text-align:right"><strong>${l.clicks}</strong></td><td style="text-align:right"><button class="btn btn-ghost btn-sm" data-copy="${A.esc(short(l))}">Copy</button></td></tr>`).join('')}</tbody></table></div></div>`
        : q ? '<div class="empty"><h3>No links match</h3></div>' : `<div class="empty"><h3>No links yet</h3><p>Paste a long link and get a short one with click stats and a QR code.</p><button class="btn btn-primary" id="nl2">Shorten your first link</button></div>`}`;
    el.querySelector('#nl').onclick = () => openLink(A);
    el.querySelector('#nl2')?.addEventListener('click', () => openLink(A));
    el.querySelector('#sf').onsubmit = (e) => { e.preventDefault(); el.dataset.q = e.target.q.value; V.links(el, A); };
    el.querySelectorAll('[data-copy]').forEach((b) => b.onclick = async () => { await navigator.clipboard.writeText(b.dataset.copy); A.toast('Copied'); });
    if (param === 'new') openLink(A);
  };

  V.link = async (el, A, id) => {
    el.innerHTML = A.skeleton(5);
    const d = await A.api(`/api/links/${id}/stats`), l = d.link;
    const total30 = d.days.reduce((a, x) => a + x.c, 0);
    el.innerHTML = `<div class="topbar"><div><a class="small muted" href="#/app/links">← Links</a><h1 class="mono" style="font-size:26px">/${A.esc(l.slug)}</h1></div><div class="spacer"></div><button class="btn btn-ghost btn-sm" id="ed">Edit</button>${A.me.plan !== 'free' ? `<a class="btn btn-ghost btn-sm" href="/api/links/${l.id}/clicks.csv">Export clicks</a>` : ''}</div>
      ${l.disabled ? '<div class="alert">This link was turned off by our team and no longer opens.</div>' : ''}
      <div class="grid g2" style="margin-bottom:18px;align-items:start"><div class="card"><div class="row"><h3 style="margin:0">Your short link</h3><span class="spacer"></span><button class="btn btn-primary btn-sm" data-copy="${A.esc(short(l))}">Copy</button></div>
        <input readonly value="${short(l)}" class="mono" style="margin:10px 0" aria-label="Short link"><div class="small muted" style="word-break:break-all">Goes to ${A.esc(l.url)}</div>
        <div class="small muted" style="margin-top:6px">Made ${A.fmtDate(l.created_at)}${l.expires_at ? ` · stops after ${A.fmtDate(l.expires_at)}` : ''}</div></div>
      <div class="card" style="text-align:center"><h3>QR code</h3><div id="qr" style="display:grid;place-items:center;min-height:180px" class="muted small">Making QR code…</div><button class="btn btn-ghost btn-sm" id="qrd" disabled>Download SVG</button></div></div>
      <div class="grid g4" style="margin-bottom:18px"><div class="card stat"><div class="k">All-time clicks</div><div class="v">${l.clicks}</div></div><div class="card stat"><div class="k">Last 30 days</div><div class="v">${total30}</div></div>
        <div class="card stat"><div class="k">Top country</div><div class="v" style="font-size:20px">${A.esc(d.countries[0]?.k || '—')}</div></div><div class="card stat"><div class="k">Top source</div><div class="v" style="font-size:18px">${A.esc(d.sources[0]?.k || '—')}</div></div></div>
      <div class="card" style="margin-bottom:18px"><h3>Clicks, last 30 days</h3>${bars(fill(d.days, 30), 'Clicks per day')}<p class="small muted" style="margin:6px 0 0">Bots and link previews are not counted.</p></div>
      <div class="grid g3"><div class="card"><h3>Countries</h3>${list(A, d.countries)}</div><div class="card"><h3>Sources</h3>${list(A, d.sources)}</div><div class="card"><h3>Devices</h3>${list(A, d.devices)}</div></div>`;
    el.querySelector('#ed').onclick = () => openLink(A, l);
    el.querySelectorAll('[data-copy]').forEach((b) => b.onclick = async () => { await navigator.clipboard.writeText(b.dataset.copy); A.toast('Copied'); });
    try {
      await loadQr(); const qr = window.qrcode(0, 'M'); qr.addData(short(l)); qr.make();
      const svg = qr.createSvgTag({ cellSize: 5, margin: 2, scalable: true });
      const box = el.querySelector('#qr'); box.innerHTML = svg; box.firstElementChild?.setAttribute('style', 'width:180px;height:180px');
      const dl = el.querySelector('#qrd'); dl.disabled = false;
      dl.onclick = () => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' })); a.download = `${l.slug}-qr.svg`; a.click(); };
    } catch (e) { el.querySelector('#qr').textContent = e.message; }
  };
})();
