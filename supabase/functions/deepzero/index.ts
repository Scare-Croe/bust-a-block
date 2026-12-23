/* Supabase Edge Function: the Deep Zero leaderboard. URL: https://<project>.supabase.co/functions/v1/deepzero */
import { createClient } from 'npm:@supabase/supabase-js@2';
import { handle, type Row, type PublicRow, type Store } from './handler.ts';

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
async function shots(req: Request, url: URL, route: string, ip: string): Promise<Response | null> {
  const J = (code: number, obj: unknown) =>
    new Response(JSON.stringify(obj), { status: code, headers: { ...CORS, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
  const keyOk = () => {
    const k = Deno.env.get('SHOT_KEY');
    return !!k && url.searchParams.get('key') === k;
  };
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
