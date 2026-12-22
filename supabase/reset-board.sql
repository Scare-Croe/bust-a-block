-- Run in the Supabase SQL editor to wipe the leaderboard. Every device then asks its player for a nickname again.
truncate public.dz_players;
insert into public.dz_meta (key, value) values ('epoch', substr(md5(random()::text), 1, 12))
on conflict (key) do update set value = excluded.value;
