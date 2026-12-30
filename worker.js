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
  try { await env.DB.prepare('ALTER TABLE scans ADD COLUMN done INTEGER NOT NULL DEFAULT 0').run(); } catch (_) {}
  ready = true;
}
const getK = async (env, k) => { const r = await env.DB.prepare('SELECT v FROM kv WHERE k=?').bind(k).first(); return r ? r.v : null; };
const setK = (env, k, v) => env.DB.prepare('INSERT INTO kv(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v').bind(k, String(v)).run();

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
  const bm = (id, n) => E(id).bm || +((S.cfg && S.cfg.brks && S.cfg.brks[n]) || [])[2] || [10, 20, 10][n] || (S.cfg && S.cfg.brkMin) || 20;
  (S.brk || []).filter((b) => !b.end && b.d === d).forEach((b) => {
    if (n - P(b.s) >= bm(b.e, b.n) * 6e4)
      out.push({ id: b.id, title: E(b.e).name + ': ' + ((S.cfg.brks[b.n] || ['Fasilə'])[0]) + ' fasiləsi bitdi', body: 'Çıxış ' + hm(b.s) + ', norma ' + bm(b.e, b.n) + ' dəq. Qayıtmalıdır.' });
  });
  (S.lv || []).filter((l) => !l.end && l.lim && l.d === d).forEach((l) => {
    if (n - P(l.s) >= l.lim * 6e4)
      out.push({ id: l.id, title: E(l.e).name + ': icazə vaxtı bitdi', body: 'Çıxış ' + hm(l.s) + ', planlanan ' + fmt(l.lim) + '.' });
  });
  return out;
}

// ---- Üz vurmalardan günün hesabı ----
const isSun = (d) => new Date(d + 'T00:00:00Z').getUTCDay() === 0;
const ws = (C, d) => (isSun(d) ? C.sS || '09:00' : C.start || '08:00');
const we = (C, d) => (isSun(d) ? C.sE || '18:00' : C.end || '19:00');
const tm = (h) => +h.slice(0, 2) * 60 + +h.slice(3, 5);
const pids = (e) => String(e.z || '').split(',').filter(Boolean);

// bir işçinin bir günü: birinci vurma gəliş, ortadakılar icazə (çıxdı/qayıtdı), axşamkı çıxış
function applyDay(S, emp, d, raw, over) {
  const e = emp.id, C = S.cfg, gone = new Set((S.trash || []).map((x) => x.rec && x.rec.id));
  let T = [];
  raw.slice().sort().forEach((t) => { if (!T.length || P(t) - P(T[T.length - 1]) >= 12e4) T.push(t); });
  if (!T.length) return false;
  const pick = () => JSON.stringify([S.att, S.lv, S.brk].map((A) => A.filter((x) => x.e === e && x.d === d)));
  const before = pick(), full = T.slice(), wsT = d + ' ' + ws(C, d) + ':00', weM = tm(we(C, d)), eve = (t) => tm(hm(t)) >= weM - 10;
  let a = S.att.find((x) => x.e === e && x.d === d);
  // səhər vurulmayıb: əl ilə "gəlib" yazılıb, ondan əvvəl fasilə/icazə var və ya birinci vurma axşamdır
  const noMorning = (a && a.fm) || S.brk.some((b) => b.e === e && b.d === d && b.s < T[0]) || S.lv.some((l) => l.e === e && l.d === d && !l.z && P(l.s) < P(T[0]) - 9e5) || eve(T[0]);
  if (!a) {
    if (gone.has('z' + e + '_' + d)) return false;
    a = { id: 'z' + e + '_' + d, e, d, in: noMorning ? wsT : T[0], out: null, auto: noMorning, by: 'aparat', z: 1 };
    if (noMorning) a.mi = 1;
    S.att.push(a);
  } else if (!a.m && (a.auto || a.z)) {
    a.z = 1;
    if (noMorning) { a.auto = true; if (!a.in) a.in = wsT; if (!a.fm) a.mi = 1; } else { a.in = T[0]; a.auto = false; }
  } else a.z = 1;
  if (!noMorning) T = T.slice(1);
  const late = T.filter(eve), mid = T.filter((t) => !eve(t));
  const cut = (t) => S.brk.forEach((b) => { if (b.e === e && b.d === d && !b.end && b.s <= t) b.end = t; });
  const keep = new Set();
  let out = late.length ? late[late.length - 1] : null;
  for (let i = 0; i < mid.length; i++) {
    const s = mid[i], id = 'z' + e + '_' + d + '_' + s.slice(11).replace(/:/g, '');
    let l = S.lv.find((x) => x.id === id) || S.lv.find((x) => x.e === e && x.d === d && !keep.has(x.id) && Math.abs(P(x.s) - P(s)) <= 9e5 && (!x.z || x.zs === s));
    if (!l) {
      if (gone.has(id)) { if (mid[i + 1]) i++; continue; }
      l = { id, e, d, s, end: null, r: 'Səbəb yazılmayıb', lim: 0, by: 'aparat', z: 1, zs: s };
      S.lv.push(l);
    }
    if (l.m) { keep.add(l.id); if (mid[i + 1]) i++; continue; }
    if (!l.z) { l.z = 1; l.zs = s; l.s = s; }
    keep.add(l.id);
    cut(s);
    if (l.me) continue; // qayıdışı əl ilə yazılıb
    const back = mid[i + 1];
    if (back) { l.end = back; delete l.x; i++; }
    else if (late.length) { l.end = s; l.x = 1; } // axşam vurub, qayıdanda vurmayıb
    else if (over) { S.lv = S.lv.filter((x) => x !== l); out = s; } // qayıtmayıb: işdən çıxış
    else { l.end = null; delete l.x; }
  }
  if (out) cut(out);
  if (a.m) { if (!a.out && out) a.out = out; }
  else if (out) { a.out = out; delete a.mo; }
  else if (over && !a.out) { a.out = d + ' ' + we(C, d) + ':00'; a.mo = 1; cut(a.out); }
  a.n = full.length;
  return pick() !== before;
}

// yeni vurmaları bazaya yazır; over=true olanda günü bağlayır
async function work(env, over) {
  const d0 = bakuNow().slice(0, 10);
  const fresh = (await env.DB.prepare('SELECT DISTINCT pid, substr(t,1,10) d FROM scans WHERE done=0 AND (st IS NULL OR st=1) AND t>=?').bind(new Date(P(d0 + ' 00:00:00') - 14 * 864e5).toISOString().slice(0, 10)).all()).results;
  if (!fresh.length && !over) return null;
  for (let k = 0; k < 4; k++) {
    const row = await env.DB.prepare('SELECT ver,data FROM store WHERE id=1').first();
    if (!row) return null;
    const S = JSON.parse(row.data);
    if (!S.cfg || !S.cfg.z) return S;
    const jobs = new Map(), ok = [];
    const add = (e, d) => { if (d >= S.cfg.z) jobs.set(e.id + '|' + d, [e, d]); };
    for (const f of fresh) {
      const e = S.emps.find((x) => pids(x).includes(f.pid));
      if (e) { add(e, f.d); ok.push(f); }
    }
    if (over) S.emps.forEach((e) => { if (e.z) add(e, d0); });
    let ch = false;
    for (const [e, d] of jobs.values()) {
      const p = pids(e), ts = (await env.DB.prepare('SELECT t FROM scans WHERE (st IS NULL OR st=1) AND t>=? AND t<? AND pid IN (' + p.map(() => '?').join(',') + ')').bind(d + ' 00:00:00', d + ' 24', ...p).all()).results.map((x) => x.t);
      if (applyDay(S, e, d, ts, d < d0 || over)) ch = true;
    }
    if (ch) {
      const r = await env.DB.prepare('UPDATE store SET ver=ver+1,data=?,updated=? WHERE id=1 AND ver=?').bind(JSON.stringify(S), new Date().toISOString(), row.ver).run();
      if (!r.meta.changes) continue;
    }
    for (const f of ok) await env.DB.prepare('UPDATE scans SET done=1 WHERE pid=? AND t>=? AND t<?').bind(f.pid, f.d + ' 00:00:00', f.d + ' 24').run();
    return S;
  }
  return null;
}

async function tell(env, id, title, body) {
  const r = await env.DB.prepare('INSERT OR IGNORE INTO sent(id,title,body,ts) VALUES(?,?,?,?)').bind(id, title, body, Date.now()).run();
  return r.meta.changes;
}

async function tick(env) {
  if (!env.DB) return;
  await init(env);
  const now = bakuNow(), d = now.slice(0, 10), m = tm(hm(now));
  let S = await work(env, false);
  if (!S) {
    const row = await env.DB.prepare('SELECT data FROM store WHERE id=1').first();
    if (!row) return;
    try { S = JSON.parse(row.data); } catch (_) { return; }
  }
  let fresh = 0;
  for (const a of overdue(S)) fresh += (await tell(env, a.id, a.title, a.body)) ? 1 : 0;
  if (S.cfg && S.cfg.z && d >= S.cfg.z) {
    // günün qeydi: bağlı gün və ya aparatın gec açılması; güzəşt telefondakı qayda ilə eynidir
    const rec = (S.days || []).find((x) => x.d === d) || {}, base = ws(S.cfg, d), gr = S.cfg.fv ? +S.cfg.gr || 0 : 5;
    const st = tm(rec.k === 'late' && rec.t > base ? rec.t : base), en = tm(we(S.cfg, d)), has = (K, e) => (S[K] || []).some((x) => x.e === e && x.d === d);
    const E = (id) => (S.emps.find((e) => e.id === id) || { name: '?' }).name;
    const on = S.emps.filter((e) => e.on !== false && e.z && !has('rest', e.id) && !has('abs', e.id));
    const came = S.att.some((x) => x.d === d && x.z), off = rec.k === 'off';
    const first = S.att.filter((x) => x.d === d && x.z && !x.auto && x.in).map((x) => hm(x.in)).sort()[0];
    const ask = !rec.k && first && first > base, from = Math.max(st, ask ? tm(first) : 0);
    if (!off && came && m >= from + 15 && m < from + 60 && (await getK(env, 'late')) !== d) {
      await setK(env, 'late', d);
      const L = on.filter((e) => !has('att', e.id)).map((e) => e.name);
      if (L.length) fresh += (await tell(env, 'late' + d, 'Hələ gəlməyib: ' + L.length + ' nəfər', L.join(', '))) ? 1 : 0;
    }
    // aparat bu gün heç danışmayıb
    if (!off && on.length && m >= tm(base) + 30 && m < tm(base) + 180 && (await getK(env, 'mute')) !== d) {
      const dv = await getK(env, 'dev');
      if (!dv || JSON.parse(dv).t.slice(0, 10) < d) {
        await setK(env, 'mute', d);
        fresh += (await tell(env, 'mute' + d, 'Üz aparatı bu gün susur', 'Hələ heç bir vurma gəlməyib. İşığını və interneti yoxla.')) ? 1 : 0;
      }
    }
    // axşam aparat sönə bilir, çatmayan çıxışlar səhər gəlir: dünənin siyahısı ona görə səhər göndərilir
    if (m >= tm(base) + 60 && m < tm(base) + 300 && (await getK(env, 'eve')) !== d) {
      await setK(env, 'eve', d);
      const y = new Date(P(d + ' 00:00:00') - 864e5).toISOString().slice(0, 10), U = S.att.filter((x) => x.d === y && x.mo).map((x) => E(x.e));
      if (U.length) fresh += (await tell(env, 'eve' + d, 'Dünən çıxanda vurmayıb: ' + U.length + ' nəfər', U.join(', '))) ? 1 : 0;
    }
    if (came && m >= en + 120 && (await getK(env, 'fin')) !== d) {
      S = (await work(env, true)) || S;
      await setK(env, 'fin', d);
      const A = S.att.filter((x) => x.d === d), late = (x) => tm(hm(x.in)) - st;
      const lt = off || ask ? [] : A.filter((x) => !x.auto && late(x) > gr).map((x) => E(x.e) + ' +' + late(x) + ' dəq');
      const lv = S.lv.filter((x) => x.d === d && x.end && !x.x).map((x) => E(x.e) + ' ' + fmt(Math.round((P(x.end) - P(x.s)) / 6e4)));
      const no = off ? [] : on.filter((e) => !has('att', e.id)).map((e) => e.name), un = A.filter((x) => x.mi).map((x) => E(x.e));
      const B = [ask && 'Aparat gec açılıb? İlk vurma ' + first + ', proqramda cavab ver', lt.length && 'Gecikən: ' + lt.join(', '), lv.length && 'İcazə: ' + lv.join(', '), no.length && 'Gəlməyib: ' + no.join(', '), un.length && 'Səhər vurmayıb: ' + un.join(', ')].filter(Boolean);
      fresh += (await tell(env, 'fin' + d, 'Günün yekunu', B.join('. ') || 'Hamı vaxtında gəlib.')) ? 1 : 0;
    }
  }
  if (fresh) await pushAll(env);
  if (Math.random() < 0.02) await env.DB.prepare('DELETE FROM sent WHERE ts<?').bind(Date.now() - 2 * 864e5).run();
  if (Math.random() < 0.002) await env.DB.prepare('DELETE FROM scans WHERE t<?').bind(new Date(Date.now() - 100 * 864e5).toISOString().slice(0, 10)).run();
}

// ---- Üz tanıma aparatı (UNV OET-231H, LAPI) ----
const DEVICE = 'EZIPC0'; // aparat özünü bu adla tanıdır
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

async function note(env, t, m, p, b) {
  await env.DB.prepare('INSERT INTO devlog(t,m,p,b) VALUES(?,?,?,?)').bind(t, m, p.slice(0, 200), b.slice(0, 1500)).run();
  await env.DB.prepare('DELETE FROM devlog WHERE id<=(SELECT MAX(id) FROM devlog)-20').run();
}

async function device(req, env, path) {
  const now = bakuNow(), beat = /heart|keepalive/i.test(path);
  // cavabın forması UNV-nin rəsmi sənədindəki kimidir, aparat başqa cür cavabı saymır
  const reply = (data, code = 0) => {
    const o = beat
      ? { ResponseURL: path, Code: code, Data: data }
      : { Response: { ResponseURL: '/LAPI/V1.0/PACS/Controller/Event/Notifications', StatusCode: code, StatusString: code ? 'Error' : 'Succeed', Data: data } };
    const body = new TextEncoder().encode(JSON.stringify(o));
    return new Response(body, { status: code ? 403 : 200, headers: { 'Content-Type': 'application/json', 'Content-Length': String(body.length) } });
  };
  if (+(req.headers.get('Content-Length') || 0) > 8e6) return reply(null, 1);
  const raw = slim(await req.text());
  let b = null;
  try { b = JSON.parse(raw); } catch (_) {}
  const code = String((b && (b.DeviceCode || b.DeviceID || b.SerialNumber)) || '');
  if (!code || (!beat && !(b && b.LibMatInfoList))) {
    await note(env, now, req.method, path, raw);
  }
  if (code && code !== DEVICE) return reply(null, 1);
  // aparat ilk dəfə hansı internet provayderindən gəlibsə, sonra yalnız oradan qəbul edilir
  const asn = req.cf && req.cf.asn ? String(req.cf.asn) : '';
  if (code && asn) {
    const known = await getK(env, 'dev_asn');
    if (!known) await setK(env, 'dev_asn', asn);
    else if (known !== asn) { await setK(env, 'dev_bad', now); return reply(null, 1); }
  }
  if (code) await env.DB.prepare("INSERT INTO kv(k,v) VALUES('dev',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v").bind(JSON.stringify({ t: now, p: path })).run();
  if (beat) return reply({ Time: now });
  if (code && Array.isArray(b.LibMatInfoList)) {
    const f = (b.FaceInfoList || [])[0] || (b.CardInfoList || [])[0] || {};
    let ts = +(f.Timestamp || b.Timestamp || 0);
    if (ts > 1e12) ts = Math.floor(ts / 1000);
    const t = ts > 1e9 && ts * 1000 < Date.now() + 36e5 ? bakuAt(ts * 1000) : now;
    for (const m of b.LibMatInfoList) {
      const p = m.MatchPersonInfo || {}, name = String(p.PersonName || '').trim(), pid = String(m.MatchPersonID || p.PersonCode || '');
      if (!name && (!pid || pid === '0')) continue;
      const ins = await env.DB.prepare('INSERT OR IGNORE INTO scans(id,pid,name,t,st,got) VALUES(?,?,?,?,?,?)').bind((pid || name) + '_' + t, pid, name, t, m.MatchStatus == null ? null : +m.MatchStatus, now).run();
      if (!ins.meta.changes) await note(env, now, 'TƏKRAR', path, 'Seq ' + b.Seq + ' tip ' + b.NotificationType + ' ' + name + ' ' + t);
    }
    try { await work(env, false); } catch (_) {} // alınmasa, 1 dəqiqədən sonra yenə yoxlanır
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
    if (!path.startsWith('/api/')) {
      if (env.DB && url.port === '8080') { await init(env); await note(env, bakuNow(), req.method, path, 'tanınmayan ünvan'); }
      return j({ error: 'not found' }, 404);
    }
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

    if (path === '/api/dev/reset' && req.method === 'POST') {
      await env.DB.prepare("DELETE FROM kv WHERE k IN ('dev_asn','dev_bad')").run();
      return j({ ok: true });
    }

    if (path === '/api/dev' && req.method === 'GET') {
      const dev = await env.DB.prepare("SELECT v FROM kv WHERE k='dev'").first();
      const n = await env.DB.prepare('SELECT COUNT(*) n FROM scans').first();
      const scans = (await env.DB.prepare('SELECT pid,name,t,st,got FROM scans ORDER BY t DESC LIMIT 30').all()).results;
      const log = (await env.DB.prepare('SELECT t,m,p,b FROM devlog ORDER BY id DESC LIMIT 6').all()).results;
      const people = (await env.DB.prepare('SELECT pid, MAX(name) name, MAX(t) t, COUNT(*) n FROM scans WHERE st IS NULL OR st=1 GROUP BY pid ORDER BY name').all()).results;
      return j({ v: 4, bad: await getK(env, 'dev_bad'), people, now: bakuNow(), dev: dev ? JSON.parse(dev.v) : null, total: n.n, scans, log });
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
