// STAFF OS AI server (Cloudflare Worker + D1): sinxronizasiya + telefon bildirişi + üz tanıma aparatı
// Lazım: D1 binding adı "DB", secret "SYNC_TOKEN", Cron Trigger "* * * * *" (hər dəqiqə).
// İstəyə bağlı: ALLOW_ORIGIN (məs. https://esqin19920904-pixel.github.io)

const eq = (a, b) => {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
};
const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const txt = (s) => b64u(new TextEncoder().encode(s));

let ready = false;
async function init(env) {
  if (ready) return;
  await env.DB.batch([
    env.DB.prepare('CREATE TABLE IF NOT EXISTS store(id INTEGER PRIMARY KEY CHECK(id=1), ver INTEGER NOT NULL, data TEXT NOT NULL, updated TEXT NOT NULL)'),
    env.DB.prepare('CREATE TABLE IF NOT EXISTS subs(endpoint TEXT PRIMARY KEY, data TEXT NOT NULL, created TEXT NOT NULL)'),
    env.DB.prepare('CREATE TABLE IF NOT EXISTS sent(id TEXT PRIMARY KEY, title TEXT NOT NULL, body TEXT NOT NULL, ts INTEGER NOT NULL)'),
    env.DB.prepare('CREATE TABLE IF NOT EXISTS kv(k TEXT PRIMARY KEY, v TEXT NOT NULL)'),
    env.DB.prepare('CREATE TABLE IF NOT EXISTS scans(id TEXT PRIMARY KEY, pid TEXT NOT NULL, name TEXT NOT NULL, t TEXT NOT NULL, st INTEGER, got TEXT NOT NULL)'),
    env.DB.prepare('CREATE TABLE IF NOT EXISTS devlog(id INTEGER PRIMARY KEY AUTOINCREMENT, t TEXT NOT NULL, m TEXT NOT NULL, p TEXT NOT NULL, b TEXT NOT NULL)'),
  ]);
  ready = true;
}

// VAPID açarları ilk dəfə avtomatik yaradılır və D1-də saxlanılır
async function vapid(env) {
  const row = await env.DB.prepare("SELECT v FROM kv WHERE k='vapid'").first();
  if (row) return JSON.parse(row.v);
  const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const v = { priv: await crypto.subtle.exportKey('jwk', kp.privateKey), pub: b64u(await crypto.subtle.exportKey('raw', kp.publicKey)) };
  await env.DB.prepare("INSERT OR IGNORE INTO kv(k,v) VALUES('vapid',?)").bind(JSON.stringify(v)).run();
  const again = await env.DB.prepare("SELECT v FROM kv WHERE k='vapid'").first();
  return JSON.parse(again.v);
}

async function sendOne(env, key, sub) {
  const aud = new URL(sub.endpoint).origin;
  const head = txt(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const body = txt(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: env.VAPID_SUBJECT || 'mailto:staff-os@example.com' }));
  const k = await crypto.subtle.importKey('jwk', key.priv, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, k, new TextEncoder().encode(head + '.' + body));
  const jwt = head + '.' + body + '.' + b64u(sig);
  const r = await fetch(sub.endpoint, { method: 'POST', headers: { Authorization: 'vapid t=' + jwt + ', k=' + key.pub, TTL: '3600', Urgency: 'high' } });
  if (r.status === 404 || r.status === 410) await env.DB.prepare('DELETE FROM subs WHERE endpoint=?').bind(sub.endpoint).run();
  return r.status;
}

async function pushAll(env) {
  const key = await vapid(env);
  const { results } = await env.DB.prepare('SELECT data FROM subs').all();
  const out = [];
  for (const r of results) {
    try { out.push(await sendOne(env, key, JSON.parse(r.data))); } catch (e) { out.push('xəta: ' + e.message); }
  }
  return out;
}

// Baku vaxtı ("YYYY-MM-DD HH:MM:SS") — hər iki tərəf eyni qaydada oxunur
const bakuNow = () => new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Baku' });
const P = (t) => new Date(t.replace(' ', 'T') + 'Z').getTime();
const hm = (t) => (t ? t.slice(11, 16) : '—');
const fmt = (m) => (m >= 60 ? Math.floor(m / 60) + ' saat ' + (m % 60 ? (m % 60) + ' dəq' : '') : m + ' dəq');

function overdue(S) {
  const now = bakuNow(), d = now.slice(0, 10), n = P(now), out = [];
  const E = (id) => (S.emps || []).find((e) => e.id === id) || { name: '?' };
  const bm = (id) => E(id).bm || (S.cfg && S.cfg.brkMin) || 20;
  (S.brk || []).filter((b) => !b.end && b.d === d).forEach((b) => {
    if (n - P(b.s) >= bm(b.e) * 6e4)
      out.push({ id: b.id, title: E(b.e).name + ': ' + ((S.cfg.brks[b.n] || ['Fasilə'])[0]) + ' fasiləsi bitdi', body: 'Çıxış ' + hm(b.s) + ', norma ' + bm(b.e) + ' dəq. Qayıtmalıdır.' });
  });
  (S.lv || []).filter((l) => !l.end && l.lim && l.d === d).forEach((l) => {
    if (n - P(l.s) >= l.lim * 6e4)
      out.push({ id: l.id, title: E(l.e).name + ': icazə vaxtı bitdi', body: 'Çıxış ' + hm(l.s) + ', planlanan ' + fmt(l.lim) + '.' });
  });
  return out;
}

async function tick(env) {
  if (!env.DB) return;
  await init(env);
  const row = await env.DB.prepare('SELECT data FROM store WHERE id=1').first();
  if (!row) return;
  let S;
  try { S = JSON.parse(row.data); } catch (_) { return; }
  let fresh = 0;
  for (const a of overdue(S)) {
    const r = await env.DB.prepare('INSERT OR IGNORE INTO sent(id,title,body,ts) VALUES(?,?,?,?)').bind(a.id, a.title, a.body, Date.now()).run();
    if (r.meta.changes) fresh++;
  }
  if (fresh) await pushAll(env);
  if (Math.random() < 0.02) await env.DB.prepare('DELETE FROM sent WHERE ts<?').bind(Date.now() - 2 * 864e5).run();
}

// ---- Üz tanıma aparatı (UNV OET-231H, LAPI) ----
const DEVICE = '210235C4SK3235000023'; // aparatın seriya nömrəsi: yalnız ondan gələn vurma qəbul edilir
const bakuAt = (ms) => new Date(ms).toLocaleString('sv-SE', { timeZone: 'Asia/Baku' });

// uzun mətnləri (üz şəkillərini) atır: şəkil nə oxunur, nə saxlanılır
function slim(s) {
  const out = [];
  let i = 0;
  for (;;) {
    const a = s.indexOf('"', i);
    if (a < 0) { out.push(s.slice(i)); break; }
    let b = s.indexOf('"', a + 1);
    while (b > 0) {
      let k = b - 1, n = 0;
      while (s[k] === '\\') { n++; k--; }
      if (n % 2 === 0) break;
      b = s.indexOf('"', b + 1);
    }
    if (b < 0) { out.push(s.slice(i, a)); break; }
    out.push(b - a > 400 ? s.slice(i, a) + '""' : s.slice(i, b + 1));
    i = b + 1;
  }
  return out.join('');
}

async function device(req, env, path) {
  const now = bakuNow(), beat = /heart|keepalive/i.test(path);
  const reply = (data, code = 0) => new Response(JSON.stringify({
    ResponseURL: path, Code: code, Data: data,
    Response: { ResponseURL: path, CreatedID: -1, ResponseCode: code, SubResponseCode: 0, ResponseString: code ? 'Error' : 'Succeed', StatusCode: code, StatusString: code ? 'Error' : 'Succeed', Data: data },
  }), { status: code ? 403 : 200, headers: { 'Content-Type': 'application/json' } });
  if (+(req.headers.get('Content-Length') || 0) > 8e6) return reply(null, 1);
  const raw = slim(await req.text());
  let b = null;
  try { b = JSON.parse(raw); } catch (_) {}
  const code = String((b && (b.DeviceCode || b.DeviceID || b.SerialNumber)) || '');
  if (!beat || !code) {
    await env.DB.prepare('INSERT INTO devlog(t,m,p,b) VALUES(?,?,?,?)').bind(now, req.method, path.slice(0, 200), raw.slice(0, 3000)).run();
    await env.DB.prepare('DELETE FROM devlog WHERE id<=(SELECT MAX(id) FROM devlog)-20').run();
  }
  if (code && code !== DEVICE) return reply(null, 1);
  if (code) await env.DB.prepare("INSERT INTO kv(k,v) VALUES('dev',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v").bind(JSON.stringify({ t: now, p: path })).run();
  if (beat) return reply({ Time: now });
  if (code && Array.isArray(b.LibMatInfoList)) {
    const f = (b.FaceInfoList || [])[0] || (b.CardInfoList || [])[0] || {};
    let ts = +(f.Timestamp || b.Timestamp || 0);
    if (ts > 1e12) ts = Math.floor(ts / 1000);
    const t = ts > 1e9 ? bakuAt(ts * 1000) : now;
    for (const m of b.LibMatInfoList) {
      const p = m.MatchPersonInfo || {}, name = String(p.PersonName || '').trim(), pid = String(m.MatchPersonID || p.PersonCode || '');
      if (!name && (!pid || pid === '0')) continue;
      await env.DB.prepare('INSERT OR IGNORE INTO scans(id,pid,name,t,st,got) VALUES(?,?,?,?,?,?)').bind((pid || name) + '_' + t, pid, name, t, m.MatchStatus == null ? null : +m.MatchStatus, now).run();
    }
  }
  return reply({ RecordID: (b && b.Seq) || 0, Time: now });
}

export default {
  async scheduled(_ev, env, ctx) {
    ctx.waitUntil(tick(env));
  },

  async fetch(req, env) {
    const cors = {
      'Access-Control-Allow-Origin': env.ALLOW_ORIGIN || '*',
      'Access-Control-Allow-Headers': 'Authorization,Content-Type',
      'Access-Control-Allow-Methods': 'GET,PUT,POST,OPTIONS',
    };
    const j = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { ...cors, 'Content-Type': 'application/json' } });
    if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
    const url = new URL(req.url), path = url.pathname;
    if (path.toUpperCase().startsWith('/LAPI/')) {
      if (!env.DB) return j({ error: 'D1 binding (DB) yoxdur' }, 500);
      await init(env);
      return device(req, env, path);
    }
    if (!path.startsWith('/api/')) return j({ error: 'not found' }, 404);
    if (!env.SYNC_TOKEN || !eq(req.headers.get('Authorization') || '', 'Bearer ' + env.SYNC_TOKEN)) return j({ error: 'unauthorized' }, 401);
    if (!env.DB) return j({ error: 'D1 binding (DB) yoxdur' }, 500);
    await init(env);

    if (path === '/api/state') {
      if (req.method === 'GET') {
        // telefon öz versiyasını deyir: dəyişiklik yoxdursa, baza göndərilmir
        const v = +(url.searchParams.get('v') || 0);
        if (v) {
          const cur = await env.DB.prepare('SELECT ver FROM store WHERE id=1').first();
          if (cur && cur.ver === v) return j({ ver: v, same: true });
        }
        const row = await env.DB.prepare('SELECT ver,data FROM store WHERE id=1').first();
        return j(row ? { ver: row.ver, data: JSON.parse(row.data) } : { ver: 0, data: null });
      }
      if (req.method === 'PUT') {
        let b;
        try { b = await req.json(); } catch (_) { return j({ error: 'bad json' }, 400); }
        if (!b || typeof b.ver !== 'number' || !b.data) return j({ error: 'bad body' }, 400);
        const text = JSON.stringify(b.data);
        if (text.length > 1500000) return j({ error: 'data çox böyükdür' }, 413);
        const now = new Date().toISOString();
        const res = b.ver === 0
          ? await env.DB.prepare('INSERT OR IGNORE INTO store(id,ver,data,updated) VALUES(1,1,?,?)').bind(text, now).run()
          : await env.DB.prepare('UPDATE store SET ver=ver+1,data=?,updated=? WHERE id=1 AND ver=?').bind(text, now, b.ver).run();
        if (!res.meta.changes) return j({ error: 'conflict' }, 409);
        return j({ ver: b.ver + 1 });
      }
      return j({ error: 'method' }, 405);
    }

    if (path === '/api/dev' && req.method === 'GET') {
      const dev = await env.DB.prepare("SELECT v FROM kv WHERE k='dev'").first();
      const n = await env.DB.prepare('SELECT COUNT(*) n FROM scans').first();
      const scans = (await env.DB.prepare('SELECT pid,name,t,st,got FROM scans ORDER BY t DESC LIMIT 30').all()).results;
      const log = (await env.DB.prepare('SELECT t,m,p,b FROM devlog ORDER BY id DESC LIMIT 6').all()).results;
      return j({ now: bakuNow(), dev: dev ? JSON.parse(dev.v) : null, total: n.n, scans, log });
    }

    if (path === '/api/push/key' && req.method === 'GET') return j({ key: (await vapid(env)).pub });

    if (path === '/api/push/subscribe' && req.method === 'POST') {
      let s;
      try { s = await req.json(); } catch (_) { return j({ error: 'bad json' }, 400); }
      if (!s || typeof s.endpoint !== 'string' || !s.endpoint.startsWith('https://')) return j({ error: 'bad subscription' }, 400);
      await env.DB.prepare('INSERT OR REPLACE INTO subs(endpoint,data,created) VALUES(?,?,?)').bind(s.endpoint, JSON.stringify({ endpoint: s.endpoint }), new Date().toISOString()).run();
      return j({ ok: true });
    }

    if (path === '/api/push/unsubscribe' && req.method === 'POST') {
      let s;
      try { s = await req.json(); } catch (_) { return j({ error: 'bad json' }, 400); }
      if (s && s.endpoint) await env.DB.prepare('DELETE FROM subs WHERE endpoint=?').bind(s.endpoint).run();
      return j({ ok: true });
    }

    if (path === '/api/push/pending' && req.method === 'GET') {
      const { results } = await env.DB.prepare('SELECT id,title,body FROM sent WHERE ts>? ORDER BY ts').bind(Date.now() - 180000).all();
      return j({ items: results });
    }

    if (path === '/api/push/test' && req.method === 'POST') {
      await env.DB.prepare('INSERT OR REPLACE INTO sent(id,title,body,ts) VALUES(?,?,?,?)').bind('test' + Date.now(), 'Sınaq bildirişi', 'Proqram bağlı olsa da bildiriş belə gəlir.', Date.now()).run();
      const r = await pushAll(env);
      return j({ sent: r.length, codes: r });
    }

    return j({ error: 'not found' }, 404);
  },
};
