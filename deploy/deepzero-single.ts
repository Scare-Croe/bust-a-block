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
const MAX_BODY = 2048;
const RATE_PER_MIN = 30;
const NICK_RE = /^[A-Za-z0-9 _.\-]{3,16}$/;
const PID_RE = /^[a-f0-9]{16,64}$/;

const STATS: Record<string, { label: string; unit: string; int?: boolean; max: number }> = {
  deepest: { label: 'Deepest dive', unit: 'm', int: true, max: 100000 },
  endlessSecs: { label: 'Longest endless run', unit: 'time', max: 1e8 },
  endlessDepth: { label: 'Deepest endless dive', unit: 'm', int: true, max: 1e7 },
  runSecs: { label: 'Longest expedition', unit: 'time', max: 1e8 },
  runCredits: { label: 'Best expedition credits', unit: 'num', max: 1e290 },
  totalCredits: { label: 'Lifetime credits', unit: 'num', max: 1e290 },
  totalBlocks: { label: 'Rocks destroyed', unit: 'num', int: true, max: 1e12 },
  bosses: { label: 'Bosses beaten', unit: 'int', int: true, max: 100000 },
  peakDps: { label: 'Peak DPS', unit: 'num', max: 1e290 },
  highHit: { label: 'Highest hit', unit: 'num', max: 1e290 },
  prestiges: { label: 'Prestige cycles', unit: 'int', int: true, max: 1e6 },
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
    if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0 || v > STATS[k].max) continue;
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
    const limit = Math.max(1, Math.min(200, parseInt(req.query.get('limit') || '', 10) || 100));
    const sortKey = STATS[req.query.get('stat') || ''] ? (req.query.get('stat') as string) : 'deepest';
    const all = (await store.listPublic()).filter((p) => p.best && Object.keys(p.best).length);
    all.sort((a, b) => (b.best[sortKey] || 0) - (a.best[sortKey] || 0) || (a.nick || '').localeCompare(b.nick || ''));
    const leaders: Record<string, { nick: string; value: number }> = {};
    for (const k of Object.keys(STATS)) {
      let top: PublicRow | null = null;
      for (const p of all) if (p.best[k] && (!top || p.best[k] > top.best[k])) top = p;
      if (top) leaders[k] = { nick: top.nick, value: top.best[k] };
    }
    const players = all.slice(0, limit).map((p) => ({ pub: p.pub, nick: p.nick, best: p.best, weapon: p.weapon || '', at: p.at || 0 }));
    return ok({ stats: STATS, sort: sortKey, total: all.length, leaders, players });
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
  const c = await claim(store, id, now);
  if (c.err) return ok({ error: c.err }, 409);
  const p = c.row!;
  const improved: string[] = [];
  for (const k of Object.keys(incoming)) {
    if (!(p.best[k] >= incoming[k])) {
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

Deno.serve(async (req) => {
  const url = new URL(req.url);
  /* the function is mounted at /functions/v1/deepzero: keep only what follows its name */
  const route = url.pathname.replace(/^.*?\/deepzero(?=\/|$)/, '') || '/';
  let bodyText = '';
  if (req.method === 'POST') bodyText = await req.text();
  const ip = (req.headers.get('x-forwarded-for') || '?').split(',')[0].trim();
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
