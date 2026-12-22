# Bust-A-Block: Deep Zero — website

`index.html` is the whole game (one file). The leaderboard runs on Supabase. The page is hosted on GitHub Pages (or Cloudflare Pages).
Everything below is done once. After that, updating = `node build.js <new game file>` then commit and push.

## 1. Supabase (leaderboard)
1. Create a free project at supabase.com. Note its **Project ref** (the `abcd1234` in `https://abcd1234.supabase.co`).
2. In this folder, in PowerShell:
   ```
   npx supabase login
   npx supabase link --project-ref YOUR_REF
   npx supabase db push
   npx supabase functions deploy deepzero --no-verify-jwt
   ```
   `db push` creates the two tables (locked so the public key cannot read them). The function is the only thing that touches them.
3. Check it: open `https://YOUR_REF.supabase.co/functions/v1/deepzero/health` in a browser. You should see `{"epoch":"...","ok":true,"deepzero":true,"version":3}`.
4. Put that address (without `/health`) in `board-url.txt`:
   `https://YOUR_REF.supabase.co/functions/v1/deepzero`

## 2. Build the page
```
node build.js "..\Bust-A-Block_Deep_Zero_Android_V1.1.3.html"
```
This writes `index.html` with the leaderboard address inside it.

## 3. GitHub Pages
1. Create an empty repository on github.com (Public is needed for free Pages).
2. In this folder:
   ```
   git remote add origin https://github.com/YOUR_NAME/YOUR_REPO.git
   git push -u origin main
   ```
   (GitHub Desktop works too: File > Add local repository > this folder > Publish.)
3. Repo Settings > Pages > Build from branch `main`, folder `/ (root)`.
4. Your game is at `https://YOUR_NAME.github.io/YOUR_REPO/` after a minute.

Cloudflare Pages instead: connect the same repo, build command empty, output directory `/`.

## Updating the game
```
node build.js "..\Bust-A-Block_Deep_Zero_Android_V<new>.html"
git add index.html
git commit -m "V<new>"
git push
```
The site updates in about a minute. Players' saves live in their own browser and survive updates.

## Resetting the leaderboard
Run `supabase/reset-board.sql` in the Supabase SQL editor.

## Notes
- The leaderboard function has no login by design (the game is anonymous). A player's secret id is never returned by the API; abuse protection is a per-address rate limit and value limits, so treat scores as friendly competition.
- Free Supabase projects pause after a week with no traffic; the first request afterwards wakes them.
- `node test/handler.test.mjs` tests the leaderboard rules without Supabase.
