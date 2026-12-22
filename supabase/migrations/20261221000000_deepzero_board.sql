-- Deep Zero leaderboard tables. Row level security is ON with no policies, so the public (anon) key can
-- read and write nothing here; only the deepzero function (which uses the service role) touches them.
create table if not exists public.dz_players (
  pid     text primary key,           -- the player's secret id; never returned by the API
  nick    text not null,
  pub     text not null,
  best    jsonb not null default '{}'::jsonb,
  weapon  text not null default '',
  at      bigint not null default 0,
  created bigint not null default 0
);
create table if not exists public.dz_meta (
  key   text primary key,
  value text not null
);
alter table public.dz_players enable row level security;
alter table public.dz_meta enable row level security;
revoke all on public.dz_players, public.dz_meta from anon, authenticated;
-- If the project was created with "Grant API access to new tables automatically" OFF, the function's role needs this:
grant usage on schema public to service_role;
grant all on public.dz_players, public.dz_meta to service_role;
