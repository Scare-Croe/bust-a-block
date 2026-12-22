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
