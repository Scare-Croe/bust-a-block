import { createClient } from 'npm:@supabase/supabase-js@2';
/* Deep Zero leaderboard API. Same rules as server.js, with the storage behind a small interface so the
   logic can be tested without Supabase. No imports: runs in Deno (Supabase) and Node. */

interface Row {
  pid: string;
  nick: string;
  pub: string;
  best: Record<string, number>;
  weapon: string;
  at: number;
  created: number;
}
interface PublicRow {
  pub: string;
  nick: string;
  best: Record<string, number>;
  weapon: string;
  at: number;
}
interface Store {
  getPlayer(pid: string): Promise<Row | null>;
  countPlayers(): Promise<number>;
  savePlayer(row: Row): Promise<void>;
  deletePlayer(pid: string): Promise<void>;
  listPublic(): Promise<PublicRow[]>;
  getEpoch(): Promise<string>;
}
interface Req {
  method: string;
  route: string;
  query: URLSearchParams;
  bodyText: string;
  ip: string;
}
interface Res {
  status: number;
  body: Record<string, unknown>;
}

const MAX_PLAYERS = 5000;
const MAX_BODY = 4096;
/* the board's week runs Saturday 00:00 to Saturday 00:00, Pacific time (1970-01-03 was a Saturday) */
const pacific = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', year: 'numeric', month: 'numeric', day: 'numeric' });
function weekOf(t: number): number {
  const p: Record<string, number> = {};
  for (const x of pacific.formatToParts(new Date(t))) p[x.type] = Number(x.value);
  return Math.floor((Date.UTC(p.year, p.month - 1, p.day) / 86400000 - 2) / 7);
}
function weekEnds(id: number): number {
  let t = ((id + 1) * 7 + 2) * 86400000 + 8 * 3600000;
  while (weekOf(t - 1) > id) t -= 3600000; /* daylight saving */
  return t;
}
/* scores saved before weekly resets existed count as the week they were introduced */
const FIRST_WEEK = weekOf(Date.UTC(2026, 11, 24, 20));

/* one player's scores for a given week, or null. best = { sid, ...scores, prev: { sid, ...scores } } */
function scoresFor(best: any, week: number): Record<string, number> | null {
  if (!best) return null;
  const from = (b: any) => (b && (b.sid ?? FIRST_WEEK) === week ? b : null);
  const b = from(best) || from(best.prev);
  if (!b) return null;
  const out: Record<string, number> = {};
  for (const k of Object.keys(STATS)) if (typeof b[k] === 'number') out[k] = b[k];
  return Object.keys(out).length ? out : null;
}
const RATE_PER_MIN = 30;
const NICK_RE = /^[A-Za-z0-9 _.\-]{3,16}$/;
const PID_RE = /^[a-f0-9]{16,64}$/;

const STATS: Record<string, { label: string; unit: string; int?: boolean; max: number; min?: number; asc?: boolean; group?: string }> = {
  deepest: { label: 'Deepest dive', unit: 'm', int: true, max: 1e7, group: 'Campaign' },
  endlessSecs: { label: 'Longest endless run', unit: 'time', max: 1e8, group: 'Endless' },
  endlessDepth: { label: 'Deepest endless dive', unit: 'm', int: true, max: 1e7, group: 'Endless' },
  runSecs: { label: 'Longest expedition', unit: 'time', max: 1e8, group: 'Campaign' },
  runCredits: { label: 'Best expedition credits', unit: 'num', max: 1e290, group: 'Campaign' },
  peakDps: { label: 'Peak DPS', unit: 'num', max: 1e290, group: 'Campaign' },
  highHit: { label: 'Highest hit', unit: 'num', max: 1e290, group: 'Campaign' },
  t500: { label: 'Fastest to 500m', unit: 'time', max: 1e6, min: 15, asc: true, group: 'Speed' },
  tGuardian: { label: 'Fastest Guardian kill', unit: 'time', max: 1e7, min: 30, asc: true, group: 'Speed' },
  tBreach: { label: 'Fastest planet breach', unit: 'time', max: 1e7, min: 60, asc: true, group: 'Speed' },
  hardDepth: { label: 'Deepest Hard Core run', unit: 'm', int: true, max: 1e7, group: 'Hard Core' },
  hardCredits: { label: 'Best Hard Core credits', unit: 'num', max: 1e290, group: 'Hard Core' },
  wm0: { label: 'Mastery: Multi-shot', unit: 'm', int: true, max: 1e7, group: 'Weapon Mastery' },
  wm1: { label: 'Mastery: Blast pulse', unit: 'm', int: true, max: 1e7, group: 'Weapon Mastery' },
  wm2: { label: 'Mastery: Homing missiles', unit: 'm', int: true, max: 1e7, group: 'Weapon Mastery' },
  wm3: { label: 'Mastery: Arc lightning', unit: 'm', int: true, max: 1e7, group: 'Weapon Mastery' },
  wm4: { label: 'Mastery: Reactor siphon', unit: 'm', int: true, max: 1e7, group: 'Weapon Mastery' },
  wm5: { label: 'Mastery: Singularity', unit: 'm', int: true, max: 1e7, group: 'Weapon Mastery' },
  wm6: { label: 'Mastery: Annihilation', unit: 'm', int: true, max: 1e7, group: 'Weapon Mastery' },
  wm7: { label: 'Mastery: Bounce', unit: 'm', int: true, max: 1e7, group: 'Weapon Mastery' },
  wm8: { label: 'Mastery: Railgun', unit: 'm', int: true, max: 1e7, group: 'Weapon Mastery' },
  wm9: { label: 'Mastery: Freeze ray', unit: 'm', int: true, max: 1e7, group: 'Weapon Mastery' },
  wm10: { label: 'Mastery: Gravity well', unit: 'm', int: true, max: 1e7, group: 'Weapon Mastery' },
  wm11: { label: 'Mastery: Plasma lance', unit: 'm', int: true, max: 1e7, group: 'Weapon Mastery' },
  wm12: { label: 'Mastery: Kamikaze', unit: 'm', int: true, max: 1e7, group: 'Weapon Mastery' },
  wm13: { label: 'Mastery: Grenade launcher', unit: 'm', int: true, max: 1e7, group: 'Weapon Mastery' },
  wkDepth: { label: 'This week\'s dive', unit: 'm', int: true, max: 1e7, group: 'Weekly' },
  wkId: { label: 'Week', unit: 'int', int: true, max: 1e5, group: 'hidden' },
  totalCredits: { label: 'Lifetime credits', unit: 'num', max: 1e290, group: 'Lifetime' },
  totalBlocks: { label: 'Rocks destroyed', unit: 'num', int: true, max: 1e12, group: 'Lifetime' },
  bosses: { label: 'Bosses beaten', unit: 'int', int: true, max: 100000, group: 'Lifetime' },
  prestiges: { label: 'Prestige cycles', unit: 'int', int: true, max: 1e6, group: 'Lifetime' },
};

/* public tag of a player: lets a game find its own row without exposing the secret id */
async function pubOf(pid: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('dz|' + pid));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 12);
}

const hits = new Map<string, number[]>();
function limited(ip: string, now: number): boolean {
  const list = (hits.get(ip) || []).filter((t) => now - t < 60000);
  list.push(now);
  hits.set(ip, list);
  if (hits.size > 5000) for (const k of hits.keys()) { hits.delete(k); break; }
  return list.length > RATE_PER_MIN;
}

const cleanNick = (n: unknown) => (typeof n === 'string' ? n.trim().replace(/\s+/g, ' ') : '');

function identity(b: any): string | { nick: string; pid: string } {
  if (!b || typeof b !== 'object') return 'bad body';
  if (typeof b.pid !== 'string' || !PID_RE.test(b.pid)) return 'bad player id';
  const nick = cleanNick(b.nick);
  if (!NICK_RE.test(nick)) return 'nickname must be 3-16 letters, digits, space, _ . -';
  return { nick, pid: b.pid };
}

function readBest(best: any): Record<string, number> {
  const out: Record<string, number> = {};
  if (!best || typeof best !== 'object') return out;
  for (const k of Object.keys(STATS)) {
    const v = best[k];
    if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0 || v < (STATS[k].min || 0) || v > STATS[k].max) continue;
    out[k] = STATS[k].int ? Math.floor(v) : v;
  }
  return out;
}

async function claim(store: Store, id: { nick: string; pid: string }, now: number): Promise<{ err?: string; row?: Row }> {
  let row = await store.getPlayer(id.pid);
  if (!row) {
    if ((await store.countPlayers()) >= MAX_PLAYERS) return { err: 'board is full' };
    row = { pid: id.pid, nick: id.nick, pub: await pubOf(id.pid), best: {}, weapon: '', at: 0, created: now };
  }
  row.nick = id.nick;
  row.pub = await pubOf(id.pid);
  return { row };
}

async function handle(req: Req, store: Store, now = Date.now()): Promise<Res> {
  const ok = async (body: Record<string, unknown>, status = 200): Promise<Res> => ({ status, body: { epoch: await store.getEpoch(), ...body } });
  const route = req.route.replace(/\/+$/, '') || '/';
  if (req.method === 'OPTIONS') return { status: 204, body: {} };
  if (route === '/health') return ok({ ok: true, deepzero: true, version: 3 });

  if (req.method === 'GET' && route === '/api/leaderboard') {
    const limit = Math.max(1, Math.min(500, parseInt(req.query.get('limit') || '', 10) || 100));
    const sortKey = STATS[req.query.get('stat') || ''] ? (req.query.get('stat') as string) : 'deepest';
    const week = weekOf(now);
    const rows = await store.listPublic();
    const inWeek = (w: number) => rows.map((p) => ({ ...p, best: scoresFor(p.best, w)! })).filter((p) => p.best);
    const all = inWeek(week);
    const asc = !!STATS[sortKey].asc;
    const last = inWeek(week - 1)
      .filter((p) => p.best[sortKey] > 0)
      .sort((a, b) => (asc ? a.best[sortKey] - b.best[sortKey] : b.best[sortKey] - a.best[sortKey]) || (a.nick || '').localeCompare(b.nick || ''))
      .slice(0, 3)
      .map((p) => ({ nick: p.nick, value: p.best[sortKey] }));
    all.sort((a, b) => (asc ? (a.best[sortKey] || 1e18) - (b.best[sortKey] || 1e18) : (b.best[sortKey] || 0) - (a.best[sortKey] || 0)) || (a.nick || '').localeCompare(b.nick || ''));
    const leaders: Record<string, { nick: string; value: number }> = {};
    for (const k of Object.keys(STATS)) {
      let top: PublicRow | null = null;
      for (const p of all) if (p.best[k] && (!top || (STATS[k].asc ? p.best[k] < top.best[k] : p.best[k] > top.best[k]))) top = p;
      if (top) leaders[k] = { nick: top.nick, value: top.best[k] };
    }
    const players = all.slice(0, limit).map((p) => ({ pub: p.pub, nick: p.nick, best: p.best, weapon: p.weapon || '', at: p.at || 0 }));
    return ok({ week, season: week, resetAt: weekEnds(week), last, lastStat: sortKey, stats: STATS, sort: sortKey, total: all.length, leaders, players });
  }

  if (req.method !== 'POST' || !['/api/nick', '/api/leave', '/api/submit'].includes(route)) return ok({ error: 'not found' }, 404);
  if (limited(req.ip, now)) return ok({ error: 'slow down' }, 429);
  if (req.bodyText.length > MAX_BODY) return ok({ error: 'body too large' }, 413);
  let body: any;
  try {
    body = JSON.parse(req.bodyText);
  } catch (_e) {
    return ok({ error: 'bad json' }, 400);
  }

  if (route === '/api/leave') {
    if (!body || typeof body.pid !== 'string' || !PID_RE.test(body.pid)) return ok({ error: 'bad player id' }, 400);
    await store.deletePlayer(body.pid);
    return ok({ ok: true });
  }

  const id = identity(body);
  if (typeof id === 'string') return ok({ error: id }, 400);

  if (route === '/api/nick') {
    const c = await claim(store, id, now);
    if (c.err) return ok({ error: c.err }, 409);
    await store.savePlayer(c.row!);
    return ok({ ok: true, pub: c.row!.pub });
  }

  /* /api/submit: only records higher than the stored ones change */
  const incoming = readBest(body.best);
  if (!Object.keys(incoming).length) return ok({ error: 'no valid records' }, 400);
  const week = weekOf(now);
  /* numbers without this week's id are from another week (or an old copy of the game): not counted */
  if (body.season !== week) return ok({ ok: true, improved: [], stale: true, season: week });
  const c = await claim(store, id, now);
  if (c.err) return ok({ error: c.err }, 409);
  const p = c.row!;
  const stored: any = p.best || {};
  if ((stored.sid ?? FIRST_WEEK) !== week) {
    /* a new week: set last week's scores aside for the top 3 and start clean */
    const old: any = { ...stored, sid: stored.sid ?? FIRST_WEEK };
    delete old.prev;
    p.best = { sid: week } as any;
    if (Object.keys(old).length > 1) (p.best as any).prev = old;
    p.weapon = '';
  } else if (stored.sid === undefined) stored.sid = week;
  const improved: string[] = [];
    /* weekly challenge: only this week's id counts; a new week wipes last week's score */
  if (incoming.wkId !== undefined || incoming.wkDepth !== undefined) {
    if (incoming.wkId === weekOf(now) && incoming.wkDepth > 0) {
      if (p.best.wkId !== incoming.wkId) { p.best.wkId = incoming.wkId; p.best.wkDepth = 0; }
      if (!(p.best.wkDepth >= incoming.wkDepth)) { p.best.wkDepth = incoming.wkDepth; improved.push('wkDepth'); }
    }
    delete incoming.wkId;
    delete incoming.wkDepth;
  }
  for (const k of Object.keys(incoming)) {
    if (STATS[k].asc ? !(p.best[k] <= incoming[k]) : !(p.best[k] >= incoming[k])) {
      p.best[k] = incoming[k];
      improved.push(k);
    }
  }
  if (typeof body.weapon === 'string' && /^[A-Za-z0-9 \-]{1,24}$/.test(body.weapon) && improved.includes('deepest')) p.weapon = body.weapon;
  if (improved.length) p.at = now;
  await store.savePlayer(p);
  return ok({ ok: true, improved, pub: p.pub });
}

/* Supabase Edge Function: the Deep Zero leaderboard. URL: https://<project>.supabase.co/functions/v1/deepzero */

const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { persistSession: false },
});

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, apikey, x-client-info',
};

const store: Store = {
  async getPlayer(pid) {
    const { data, error } = await db.from('dz_players').select('*').eq('pid', pid).maybeSingle();
    if (error) throw error;
    return data ? ({ ...data, at: Number(data.at), created: Number(data.created) } as Row) : null;
  },
  async countPlayers() {
    const { count, error } = await db.from('dz_players').select('pid', { count: 'exact', head: true });
    if (error) throw error;
    return count || 0;
  },
  async savePlayer(row) {
    const { error } = await db.from('dz_players').upsert(row, { onConflict: 'pid' });
    if (error) throw error;
  },
  async deletePlayer(pid) {
    const { error } = await db.from('dz_players').delete().eq('pid', pid);
    if (error) throw error;
  },
  async listPublic() {
    /* never selects pid (the player's secret) */
    const out: PublicRow[] = [];
    for (let from = 0; from < 10000; from += 1000) {
      const { data, error } = await db.from('dz_players').select('pub,nick,best,weapon,at').range(from, from + 999);
      if (error) throw error;
      for (const r of data || []) out.push({ ...r, at: Number(r.at) } as PublicRow);
      if (!data || data.length < 1000) break;
    }
    return out;
  },
  async getEpoch() {
    const { data, error } = await db.from('dz_meta').select('value').eq('key', 'epoch').maybeSingle();
    if (error) throw error;
    if (data) return data.value as string;
    const fresh = crypto.randomUUID().replace(/-/g, '').slice(0, 12);
    await db.from('dz_meta').upsert({ key: 'epoch', value: fresh }, { onConflict: 'key', ignoreDuplicates: true });
    const again = await db.from('dz_meta').select('value').eq('key', 'epoch').maybeSingle();
    return (again.data?.value as string) || fresh;
  },
};

/* ---- screenshots sent from the game: private storage bucket, reading needs the SHOT_KEY secret ---- */
const SHOT_MAX = 6 * 1024 * 1024;
const shotHits = new Map<string, number[]>();
function shotKind(b: Uint8Array): string | null {
  const t = (a: number, z: number) => String.fromCharCode(...b.slice(a, z));
  if (b.length > 12 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'png';
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg';
  if (b.length > 12 && t(0, 4) === 'RIFF' && t(8, 12) === 'WEBP') return 'webp';
  if (b.length > 12 && t(4, 8) === 'ftyp' && /^(heic|heix|mif1|msf1)/.test(t(8, 12))) return 'heic';
  return null;
}
const SHOT_TYPES: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', heic: 'image/heic', txt: 'text/plain; charset=utf-8' };
const crashHits = new Map<string, number[]>();
async function shots(req: Request, url: URL, route: string, ip: string): Promise<Response | null> {
  const J = (code: number, obj: unknown) =>
    new Response(JSON.stringify(obj), { status: code, headers: { ...CORS, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
  const keyOk = () => {
    const k = Deno.env.get('SHOT_KEY');
    return !!k && url.searchParams.get('key') === k;
  };
  /* crash reports: the error and browser type only; kept next to the screenshots, read with the same key */
  if (req.method === 'POST' && route === '/api/crash') {
    const now = Date.now();
    const hits = (crashHits.get(ip) || []).filter((t) => now - t < 60000);
    if (hits.length >= 5) return J(429, { error: 'slow down' });
    hits.push(now);
    crashHits.set(ip, hits);
    const raw = await req.text();
    if (raw.length > 4096) return J(413, { error: 'too large' });
    let b: any;
    try { b = JSON.parse(raw); } catch (_e) { return J(400, { error: 'bad json' }); }
    const t = (v: unknown, n: number) => String(v || '').slice(0, n);
    if (!b || !t(b.msg, 300)) return J(400, { error: 'empty report' });
    const line = JSON.stringify({ at: new Date().toISOString(), game: t(b.game, 20), msg: t(b.msg, 300), where: t(b.where, 120), stack: t(b.stack, 1500), ua: t(b.ua, 200) });
    const name = 'crash-' + new Date().toISOString().replace(/[:.]/g, '-') + '-' + crypto.randomUUID().slice(0, 4) + '.json';
    const up = await db.storage.from('shots').upload(name, new TextEncoder().encode(line), { contentType: 'application/json', upsert: false });
    if (up.error) throw up.error;
    if (Math.random() < 0.1) {
      const all = await db.storage.from('shots').list('', { limit: 1000, search: 'crash-', sortBy: { column: 'name', order: 'asc' } });
      const names = (all.data || []).map((f) => f.name).filter((n) => n.startsWith('crash-'));
      const drop = names.slice(0, Math.max(0, names.length - 200));
      if (drop.length) await db.storage.from('shots').remove(drop);
    }
    return J(200, { ok: true });
  }
  if (req.method === 'GET' && route === '/api/crashes') {
    if (!keyOk()) return J(404, { error: 'not found' });
    const all = await db.storage.from('shots').list('', { limit: 20, search: 'crash-', sortBy: { column: 'name', order: 'desc' } });
    const crashes: unknown[] = [];
    for (const f of all.data || []) {
      const dl = await db.storage.from('shots').download(f.name);
      if (dl.data) crashes.push({ name: f.name, ...JSON.parse(await dl.data.text()) });
    }
    return J(200, { crashes });
  }
  if (req.method === 'POST' && route === '/api/shot') {
    const now = Date.now();
    const hits = (shotHits.get(ip) || []).filter((t) => now - t < 60000);
    if (hits.length >= 10) return J(429, { error: 'slow down' });
    hits.push(now);
    shotHits.set(ip, hits);
    if (Number(req.headers.get('content-length') || 0) > SHOT_MAX) return J(413, { error: 'image too large (6 MB max)' });
    const buf = new Uint8Array(await req.arrayBuffer());
    if (buf.length > SHOT_MAX) return J(413, { error: 'image too large (6 MB max)' });
    const kind = shotKind(buf);
    if (!kind) return J(415, { error: 'not a PNG, JPEG, WebP or HEIC image' });
    const name = 'shot-' + new Date().toISOString().replace(/[:.]/g, '-') + '-' + crypto.randomUUID().slice(0, 4) + '.' + kind;
    const up = await db.storage.from('shots').upload(name, buf, { contentType: SHOT_TYPES[kind], upsert: false });
    if (up.error) throw up.error;
    const note = String(url.searchParams.get('note') || '').replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 300);
    if (note) await db.storage.from('shots').upload(name + '.txt', new TextEncoder().encode(note), { contentType: SHOT_TYPES.txt, upsert: false });
    if (Math.random() < 0.15) {
      const all = await db.storage.from('shots').list('', { limit: 1000, sortBy: { column: 'name', order: 'asc' } });
      const imgs = (all.data || []).map((f) => f.name).filter((n) => /\.(png|jpg|webp|heic)$/.test(n));
      const drop = imgs.slice(0, Math.max(0, imgs.length - 200)).flatMap((n) => [n, n + '.txt', n + '.save.json']);
      if (drop.length) await db.storage.from('shots').remove(drop);
    }
    return J(200, { ok: true, saved: name });
  }
  if (req.method === 'POST' && route === '/api/shotdata') {
    const now = Date.now();
    const hits = (shotHits.get(ip) || []).filter((t) => now - t < 60000);
    if (hits.length >= 20) return J(429, { error: 'slow down' });
    hits.push(now);
    shotHits.set(ip, hits);
    const nm = String(url.searchParams.get('name') || '');
    if (!/^shot-[A-Za-z0-9\-]+\.(png|jpg|webp|heic)$/.test(nm)) return J(404, { error: 'unknown screenshot' });
    if (Number(req.headers.get('content-length') || 0) > 2 * 1024 * 1024) return J(413, { error: 'too large' });
    const txt = await req.text();
    if (txt.length > 2 * 1024 * 1024) return J(413, { error: 'too large' });
    try { JSON.parse(txt); } catch (_e) { return J(400, { error: 'bad json' }); }
    const found = await db.storage.from('shots').list('', { limit: 5, search: nm });
    if (!(found.data || []).some((f) => f.name === nm)) return J(404, { error: 'unknown screenshot' });
    const up = await db.storage.from('shots').upload(nm + '.save.json', new TextEncoder().encode(txt), { contentType: 'application/json', upsert: true });
    if (up.error) throw up.error;
    return J(200, { ok: true });
  }
  if (req.method === 'GET' && route === '/api/shots') {
    if (!keyOk()) return J(404, { error: 'not found' });
    const all = await db.storage.from('shots').list('', { limit: 100, sortBy: { column: 'name', order: 'desc' } });
    return J(200, { shots: (all.data || []).map((f) => f.name).filter((n) => /\.(png|jpg|webp|heic)$/.test(n)) });
  }
  if (req.method === 'GET' && route.startsWith('/api/shot/')) {
    if (!keyOk()) return J(404, { error: 'not found' });
    const name = route.slice('/api/shot/'.length);
    const m = /^shot-[A-Za-z0-9\-]+\.(png|jpg|webp|heic)(\.txt|\.save\.json)?$/.exec(name);
    if (!m) return J(404, { error: 'not found' });
    const dl = await db.storage.from('shots').download(name);
    if (dl.error || !dl.data) return J(404, { error: 'not found' });
    return new Response(dl.data, { status: 200, headers: { ...CORS, 'Content-Type': m[2] === '.save.json' ? 'application/json' : m[2] ? SHOT_TYPES.txt : SHOT_TYPES[m[1]], 'Cache-Control': 'no-store' } });
  }
  return null;
}

Deno.serve(async (req) => {
  const url = new URL(req.url);
  /* the function is mounted at /functions/v1/deepzero: keep only what follows its name */
  const route = url.pathname.replace(/^.*?\/deepzero(?=\/|$)/, '') || '/';
  const ip = (req.headers.get('x-forwarded-for') || '?').split(',')[0].trim();
  try {
    const sr = await shots(req, url, route, ip);
    if (sr) return sr;
  } catch (e) {
    console.error(e);
    return new Response(JSON.stringify({ error: 'server error' }), { status: 500, headers: { ...CORS, 'Content-Type': 'application/json' } });
  }
  let bodyText = '';
  if (req.method === 'POST') bodyText = await req.text();
  try {
    const r = await handle({ method: req.method, route, query: url.searchParams, bodyText, ip }, store);
    return new Response(r.status === 204 ? null : JSON.stringify(r.body), {
      status: r.status,
      headers: { ...CORS, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
    });
  } catch (e) {
    console.error(e);
    return new Response(JSON.stringify({ error: 'server error' }), { status: 500, headers: { ...CORS, 'Content-Type': 'application/json' } });
  }
});
