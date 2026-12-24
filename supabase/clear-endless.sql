-- Run once in the Supabase SQL editor, with V2.0.3 live. Removes the two Endless records from every player,
-- because older versions also counted Career dives past 500m. Other records and nicknames are untouched.
update public.dz_players set best = best - 'endlessSecs' - 'endlessDepth';
