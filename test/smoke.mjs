/* Smoke test for the game itself: plays the start of a new career in a headless browser and checks
   the things that have broken before. No packages needed, only Node 22+ and Edge or Chrome.
     node web/test/smoke.mjs                     tests web/index.html
     node web/test/smoke.mjs path/to/game.html   tests another copy
   Set BROWSER to the browser's .exe if it is not found. */
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const web = path.join(here, '..');
const game = path.resolve(process.argv[2] || path.join(web, 'index.html'));
const browser = [
  process.env.BROWSER,
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
].find((p) => p && fs.existsSync(p));
if (!browser) { console.log('No Edge or Chrome found. Set BROWSER.'); process.exit(2); }

/* serve the game with the website's extra files, and no leaderboard address so nothing is sent anywhere */
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const server = http.createServer((req, res) => {
  const p = new URL(req.url, 'http://x').pathname;
  if (p === '/health' || p.startsWith('/api/')) { res.writeHead(404); return res.end(); }
  if (p === '/' || p === '/index.html') {
    res.writeHead(200, { 'Content-Type': TYPES['.html'] });
    return res.end(fs.readFileSync(game, 'utf8').replace(/<script>window\.DZ_BOARD_URL="[^"]*";<\/script>/, ''));
  }
  const f = path.join(web, path.basename(p));
  if (!TYPES[path.extname(f)] || !fs.existsSync(f)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] });
  fs.createReadStream(f).pipe(res);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = 'http://127.0.0.1:' + server.address().port + '/';

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'bab-smoke-'));
const proc = spawn(browser, ['--headless=new', '--remote-debugging-port=0', '--user-data-dir=' + profile, '--no-first-run', '--mute-audio', '--window-size=390,844', 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ws, failed = 0;
const errors = [];
try {
  let port = '';
  for (let i = 0; i < 100 && !port; i++) {
    await sleep(100);
    try { port = fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]; } catch {}
  }
  const list = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
  ws = new WebSocket(list.find((t) => t.type === 'page').webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let id = 0;
  const wait = new Map();
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data);
    if (d.id && wait.has(d.id)) { wait.get(d.id)(d); wait.delete(d.id); }
    if (d.method === 'Runtime.exceptionThrown') errors.push(d.params.exceptionDetails.exception?.description || d.params.exceptionDetails.text);
  };
  const send = (method, params = {}) => new Promise((r, j) => {
    const n = ++id, late = setTimeout(() => j(Error('the browser did not answer ' + method)), 90000);
    wait.set(n, (d) => { clearTimeout(late); r(d); });
    ws.send(JSON.stringify({ id: n, method, params }));
  });
  const run = async (code) => {
    const d = await send('Runtime.evaluate', { expression: code, awaitPromise: true, returnByValue: true });
    if (d.result.exceptionDetails) throw Error(d.result.exceptionDetails.exception?.description || d.result.exceptionDetails.text);
    return d.result.result.value;
  };
  const check = (name, ok, detail) => {
    console.log((ok ? '  ok    ' : '  FAIL  ') + name + (ok || detail === undefined ? '' : '  ->  ' + JSON.stringify(detail)));
    if (!ok) failed++;
  };
  await send('Runtime.enable');
  await send('Page.enable');
  /* a headless browser sometimes reports the page as hidden or unfocused, and the game pauses then (by design) */
  await send('Page.addScriptToEvaluateOnNewDocument', { source: "Object.defineProperty(document,'hidden',{get:()=>false});Object.defineProperty(document,'visibilityState',{get:()=>'visible'});" });
  await send('Page.navigate', { url: base });
  await sleep(4000);

  const shown = `(e)=>{if(!e)return false;const r=e.getClientRects();if(!r.length)return false;const c=getComputedStyle(e);return c.display!=='none'&&c.visibility!=='hidden'}`;
  check('page loaded with the main menu', await run(`!!document.querySelector('#dzWrap .dzHubBar')`));
  /* a real finger tap: a button must act once even when its question stays on screen a while.
     Done first, while the page still draws its own frames */
  await send('Emulation.setTouchEmulationEnabled', { enabled: true });
  await run(`window.__asks=0;window.__confirm=window.confirm;window.__prompt=window.prompt;const slow=(answer)=>()=>{__asks++;const end=performance.now()+1200;while(performance.now()<end);return answer};window.confirm=slow(false);window.prompt=slow(null);1`);
  const spot = await run(`(()=>{const b=[...document.querySelectorAll('#dzWrap button')].find(x=>x.getClientRects().length&&/NEW CAREER/.test(x.textContent));if(!b)return null;b.scrollIntoView({block:'center'});const r=b.getBoundingClientRect();return{x:r.left+r.width/2,y:r.top+r.height/2}})()`);
  if (spot) {
    send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [spot] });
    await sleep(100);
    send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await sleep(3500);
  }
  check('one tap asks once, however long the question stays up', !!spot && (await run('__asks')) === 1, await run('__asks'));
  await run(`window.confirm=__confirm;window.prompt=__prompt;1`);
  await send('Emulation.setTouchEmulationEnabled', { enabled: false });
  const click = (re, scope) => run(`(()=>{const v=${shown};const b=[...document.querySelectorAll('${scope || 'button'}')].find(x=>v(x)&&${re}.test(x.textContent.trim()));if(!b)return false;b.click();return true})()`);
  await run(`window.confirm=()=>true;window.prompt=()=>'Smoke';HTMLAnchorElement.prototype.click=function(){};1`);

  check('More tab opens', await click('/^More$/', '#dzWrap button'));
  await sleep(700);
  check('home screen offers backup and restore', await run(`(()=>{const v=${shown};const t=[...document.querySelectorAll('#dzWrap button')].filter(v).map(b=>b.textContent);return t.some(x=>/Back up my saves/.test(x))&&t.some(x=>/Restore a backup/.test(x))})()`));
  await click('/^Career$/', '#dzWrap button');
  check('new career starts', await click('/NEW CAREER/', '#dzWrap button'));
  await sleep(1500);
  await run(`try{if(intro)intro=null}catch(e){};document.querySelectorAll('#dzStory,#dzIntro,.dzCut').forEach(e=>e.remove());if(DZ.open)DZ.hide();1`);

  await sleep(1500);
  const opening = await run(`({seen:Object.keys(s.story&&s.story.seen||{}),done:Object.keys(s.tut&&s.tut.done||{}),text:(document.querySelector('#dzDispatch span')||{}).textContent||''})`);
  check('a new career starts at the beginning of the story', !opening.seen.includes('firstdeath') && !opening.done.length && /Welcome aboard/.test(opening.text), opening);
  await run(`document.querySelector('#dzDispatch')?.click();1`);
  await sleep(1600);
  let card = '';
  for (let i = 0; i < 20 && !/Press and hold/.test(card); i++) { await sleep(300); card = await run(`(document.querySelector('#dzCoach .dzX')||{}).textContent||(document.querySelector('#dzDispatch span')?'dispatch: '+document.querySelector('#dzDispatch span').textContent:'')`); }
  check('the first card says how to fire', /Press and hold/.test(card), card);

  /* play: hold fire on the top row, buy nothing, for some seconds of game time */
  /* the page's own animation frames must run on the simulated clock too: mixing the two freezes the game */
  await run(`window.__t=performance.now();const raf=requestAnimationFrame.bind(window);window.requestAnimationFrame=(cb)=>raf(()=>cb(__t+=16.7));1`);
  await sleep(300);
  await run(`window.__play=(sec)=>{try{v16Away=false}catch(e){}for(let i=0;i<sec*30;i++){const live=blocks.filter(b=>b.h>0);if(live.length){const r=Math.min(...live.map(b=>b.r));aim=live.find(b=>b.r===r).x}held=true;__t+=33.3;last=__t-33.3;frame(__t)}};1`);
  /* give the test player a strong laser and a big battery, so the first boss falls quickly every time */
  await run(`s.u[0]=22;s.u[1]=8;s.u[6]=20;if(s.dead)document.querySelector('#restart').click();s.energy=cap();1`);
  for (let i = 0; i < 30 && (await run('s.bosses')) < 1; i++) {
    await run(`window.dzHold=false;try{intro=null}catch(e){};if(DZ.open)DZ.hide();document.querySelector('#dzCoach .go')?.click();document.querySelector('#dzDispatch')?.click();if(s.dead)document.querySelector('#restart').click();__play(20);if(!s.dead)s.energy=cap();1`);
    await sleep(200);
  }
  if ((await run('s.bosses')) < 1) console.log('  note  ' + JSON.stringify(await run(`({dead:s.dead,runs:s.expeditions,depth:s.depth,broken:s.broken,energy:s.energy,aim,auto:s.auto,intro:typeof intro!=='undefined'&&!!intro,home:DZ.open,hold:!!window.dzHold,away:v16Away,menu:!menu16.hidden,sec:Math.round(damageStats().seconds),liveCols:[...new Set(blocks.filter(x=>x.h>0).map(x=>x.x))]})`)));
  check('rocks break and the first boss falls', (await run('s.bosses')) >= 1, await run('({depth:s.depth,broken:s.broken})'));
  /* show a popup of our own, so the check does not depend on which ones are still queued.
     Popups take turns, so any other card still open has to be cleared first. A headless browser can
     stop drawing frames, so the popup queue is nudged by hand */
  await run(`document.querySelector('#dzCoach .go')?.click();document.querySelector('#dzDispatch')?.click();nq.length=0;document.querySelector('#v4notice').hidden=true;announce('Smoke test popup','MISSION COMPLETE');1`);
  for (let i = 0; i < 40 && !(await run(`!!document.querySelector('#v4notice:not([hidden])')`)); i++) {
    await run(`v16Away=false;document.querySelectorAll('#dzCoach,#dzDispatch,#dzBanner,#dzGoal').forEach(e=>e.remove());notices();1`);
    await sleep(200);
  }

  const pop = await run(`(()=>{const n=document.querySelector('#v4notice:not([hidden])');if(!n)return null;const r=n.getBoundingClientRect();return{h:Math.round(r.height),top:Math.round(r.top),screen:innerHeight,text:n.innerText.slice(0,60)}})()`);
  check('popups are a banner at the top, not over the rocks', !!pop && pop.top < 40 && pop.h < pop.screen * 0.3, pop);

  /* every tip that says "MENU → x" or "Menu → x" must name something that is really in the menu */
  await run(`document.querySelector('#v4notice')&&(nq.length=0,document.querySelector('#v4notice').hidden=true);document.querySelector('#dzCoach .go')?.click();document.querySelector('#dzDispatch')?.click();1`);
  check('menu opens', await click('/MENU$/', '#runControls button'));
  await sleep(1500);
  /* the menu adds some buttons a moment after it opens */
  for (let i = 0; i < 40 && !(await run(`!!document.querySelector('#dzLogBtn')`)); i++) await sleep(200);
  const menu = await run(`[...document.querySelectorAll('#v16menu button,#v16menu h3')].map(e=>e.textContent.trim())`);
  const folded = await run(`(()=>{const v=${shown};const a=[...document.querySelectorAll('#v16menu .dzAcc')];return{sections:a.length,open:a.filter(x=>!x.classList.contains('dzShut')).length,resume:v([...document.querySelectorAll('#v16menu button')].find(b=>/Resume/.test(b.textContent)))}})()`);
  check('the menu opens with every section folded and Resume in reach', folded.sections > 4 && folded.open === 0 && folded.resume, folded);
  check('the menu has no second copy of Records or Leaderboard', !menu.some((m) => /Records|Advancements|Leaderboard/i.test(m)), menu);
  const music = await run(`({rail:document.querySelectorAll('#runControls #repeatSong182,#runControls #skipSong182').length,menu:!!document.querySelector('#v16menu #repeatSong182')})`);
  check('the music buttons are in the menu, not beside the run controls', music.rail === 0 && music.menu, music);
  const source = fs.readFileSync(game, 'utf8');
  const named = [...source.matchAll(/(?:MENU|Menu) → ([A-Za-z][A-Za-z &]*?)(?: → ([A-Za-z][A-Za-z &]*?))?(?=[."',;:]| switches| and | to )/g)];
  const has = (w) => menu.some((m) => m.toLowerCase().includes(w.toLowerCase()));
  const wrong = named.filter((m) => !has(m[1]) || (m[2] && !has(m[2]))).map((m) => m[0]);
  check('tips only name menu items that exist (' + named.length + ' found)', named.length > 0 && !wrong.length, wrong);
  check('Multi-shot tip matches the game (starts on)', !/starts OFF/.test(source) && (await run('multiOn()')) === true);
  check('menu has backup and restore', has('Back up my saves') && has('Restore a backup'));
  /* one home for each thing: one skin picker, display switches and erase in the menu, none of them in Records */
  for (let i = 0; i < 20 && !(await run(`!!document.querySelector('#v16menu [data-qol]')`)); i++) await sleep(200);
  const tidy = await run(`({pickers:document.querySelectorAll('#v16menu .skPick').length,switches:document.querySelectorAll('#v16menu [data-cos],#v16menu [data-qol]').length,erase:!!document.querySelector('#v16menu #dzErase')})`);
  check('the menu has one skin picker, the display switches and the erase button', tidy.pickers === 1 && tidy.switches === 5 && tidy.erase, tidy);
  check('Records holds no settings or account buttons', !/id="(cosBox|qolBox|reset)"/.test(source));
  const layout = await run(`(()=>{const v=${shown};const o={};for(const id of ['scopeToggle','auto','menuBtn','kami','pilot']){const e=document.getElementById(id);if(e&&v(e)){const r=e.getBoundingClientRect();o[id]=Math.round(r.left)+','+Math.round(r.top)}}return o})()`);
  check('control buttons do not sit on top of each other', new Set(Object.values(layout)).size === Object.keys(layout).length, layout);
  check('nickname is not asked in the middle of a run', await run(`!document.querySelector('#dzBoardGate')`));

  /* merge screen: refuses with a reason when it cannot work, and starts on two different weapons when it can */
  const omega = await run(`(()=>{const keep=JSON.stringify([s.fusionUnlocked,s.fusionCores,s.bosses,s.weaponFinds,s.omegaGroups]);const read=()=>{const d=document.createElement('div');d.innerHTML=fusionPanel();const b=d.querySelector('#omegaMerge'),o=(id)=>{const e=d.querySelector('#'+id);return e?(e.querySelector('option[selected]')||e.options[0]).value:null};return{off:!b||b.disabled,why:(d.querySelector('.dzOmegaWhy')||{}).textContent||'',a:o('omegaA'),b:o('omegaB')}};s.fusionUnlocked=true;s.fusionCores=1;s.omegaGroups=[];s.bosses=0;s.weaponFinds={};const one=read();s.bosses=3;s.weaponFinds={13:true};const two=read();s.fusionCores=0;const none=read();[s.fusionUnlocked,s.fusionCores,s.bosses,s.weaponFinds,s.omegaGroups]=JSON.parse(keep);return{one,two,none}})()`);
  check('merge is greyed out with a reason when only one weapon is available', omega.one.off && /unlock another/i.test(omega.one.why), omega.one);
  check('merge starts on two different weapons', !omega.two.off && omega.two.a && omega.two.a !== omega.two.b, omega.two);
  check('merge says so when there is no Fusion Core', omega.none.off && /Fusion Core/.test(omega.none.why), omega.none);

  /* the "time away" popup is for a dive that was running: none if the run was already over */
  const away = await run(`(()=>{const try1=(dead)=>{document.getElementById('offlineReport').hidden=true;const was=s.dead;s.dead=dead;s.focusAway={at:Date.now()-60000,depth:s.depth,dead};resumeOffline();const shown=!document.getElementById('offlineReport').hidden;s.dead=was;document.getElementById('offlineReport').hidden=true;return shown};return{over:try1(true),diving:try1(false)}})()`);
  check('no time-away popup when no expedition was underway', away.over === false && away.diving === true, away);

  /* a prestige resets depth and bosses but not the all-time best: reactor costs must start over with them */
  const reactor = await run(`(()=>{const keep=[s.best,s.bosses,s.depth,s.runs];const at=(best,bosses,depth)=>{s.best=best;s.bosses=bosses;s.depth=depth;return reactorBlockCost17()};const fresh=at(1,0,1),prestiged=at(482,0,1),deep=at(482,40,1);[s.best,s.bosses,s.depth,s.runs]=keep;return{fresh,prestiged,deep}})()`);
  check('a prestige makes the reactor cost the same as a new career', reactor.prestiged === reactor.fresh && reactor.deep < reactor.fresh / 10, reactor);

  const restored = await run(`(()=>{if(!window.dzBackup)return{careers:0};window.dzBackup.save();const d=JSON.parse(window.dzLastBackup);return{format:d.format,careers:Object.keys(d.keys).filter(k=>k.startsWith('deepzero-')).length}})()`);
  check('backup file holds the career', restored.format === 'bust-a-block-backup' && restored.careers >= 2, restored);
  if (restored.format) {
  const before = await run('({d:s.depth,b:s.bosses})');
  await run(`localStorage.setItem('other-site','keep');setTimeout(()=>window.dzBackup.apply(JSON.parse(window.dzLastBackup)),50);1`);
  await sleep(4000);
  const after = await run(`({d:s.depth,b:s.bosses,other:localStorage.getItem('other-site')})`);
  check('restore brings the career back and touches nothing else', after.d === before.d && after.b === before.b && after.other === 'keep', { before, after });
  }

  /* merge two weapons, then prestige for real: the fusion stays, sleeps until its weapons are found again, then wakes */
  const fusion = await run(`(async()=>{window.confirm=()=>true;const tick=()=>new Promise(r=>setTimeout(r,400));const tab=()=>[...document.querySelectorAll('nav button')].find(b=>/prestige/i.test(b.textContent)).click();const panel=()=>document.querySelector('#panel').textContent;
    s.dead=true;s.depth=260;s.bosses=8;s.weaponFinds={7:true};s.omegaGroups=[];s.fusionUnlocked=true;s.fusionCores=1;tab();await tick();document.querySelector('#omegaMerge').click();await tick();const merged=omegaGroups().map(g=>g.parts.join('+')).join();
    s.dead=true;s.depth=260;tab();await tick();const b=document.querySelector('#rebirth');b.disabled=false;b.click();await tick();
    const after={kept:omegaGroups().map(g=>g.parts.join('+')).join(),cores:s.fusionCores,asleep:!omegaGroup(-1),shown:/Asleep\\. Find Bounce/.test(panel()),offered:omegaChoices().length};
    s.bosses=8;s.weaponFinds={7:true};render();await tick();return{merged,after,awake:!!omegaGroup(7),stillAsleepText:/Asleep/.test(panel())}})()`);
  check('a fusion survives prestige and wakes when its weapon is found again', fusion.merged === '-1+7' && fusion.after.kept === '-1+7' && fusion.after.cores === 1 && fusion.after.asleep && fusion.after.shown && fusion.after.offered === 0 && fusion.awake && !fusion.stillAsleepText, fusion);

  /* eight hours away with Armor piercing bought: it must not stall on a sliver of armored rock, nor beat a quarter of live pace */
  const gone = await run(`(()=>{const go=(dps)=>{s.u=s.u.map((_,i)=>v10UpgradeCap(i));s.omegaGroups=[];s.guardianDefeated=true;s.guardianFinished=true;s.dead=false;s.finalPending=false;s.depth=100;s.energy=cap();layer();delete s.focusAway;s.offlinePending={at:Date.now()-8*3600e3,dps,weapon:-1};resumeOffline();document.getElementById('offlineReport').hidden=true;return s.depth-100};return{gained:go(1e262),most:Math.round(8*3600*.25*180/(3*CELL)),money:s.money}})()`);
  check('eight hours away moves a quarter of live pace', gone.gained > gone.most * 0.95 && gone.gained <= gone.most + 1 && Number.isFinite(gone.money) && gone.money >= 0, gone);

  /* story: every moment has words; an older career is filed quietly, a new planet keeps the log */
  const story = await run(`(()=>{const B=window.dzStory.beats,keep=JSON.stringify({story:s.story,tut:s.tut,best:s.best,depth:s.depth,bosses:s.bosses,runs:s.runs});
    const words=B.every(b=>{const t=typeof b.text==='function'?b.text():b.text;return t&&t.length>20&&b.act>=1&&b.act<=8});
    return{n:B.length,words,unique:new Set(B.map(b=>b.id)).size===B.length,keep:!!keep}})()`);
  check('every story moment has words and its own name (' + story.n + ')', story.words && story.unique && story.n >= 34, story);
  await run(`document.querySelectorAll('#dzCoach,#dzDispatch').forEach(e=>e.remove());s.dead=true;s.story=undefined;s.tut=undefined;s.best=1200;s.depth=1200;s.bosses=100;s.runs=4;s.expeditions=9;1`);
  await sleep(2500);
  const old = await run(`({seen:Object.keys(s.story&&s.story.seen||{}),done:Object.keys(s.tut&&s.tut.done||{}),card:(document.querySelector('#dzDispatch span')||{}).textContent||''})`);
  check('an older career is not replayed the early moments', ['premise', 'boss1', 'd65', 'd250', 'd500'].every((k) => old.seen.includes(k)) && !old.seen.includes('d2500') && ['aim', 'tour1', 'mine'].every((k) => old.done.includes(k)) && !/Welcome aboard/.test(old.card), old);
  const seal = await run(`(()=>{const keep=[s.omegaGroups,s.dead,s.depth,s.planetDeclined,s.creative];s.creative=false;s.omegaGroups=[];s.dead=false;s.planetDeclined=false;const rock={x:6,r:1,size:5,h:100,max:100,finalRock:true,ore:null};hit(rock,10);const sealed=rock.h;s.bosses=100;s.weaponFinds={7:true,8:true,9:true,10:true,11:true,13:true};s.omegaGroups=[{id:1,a:-1,parts:[...fusionWeapons],mods:[0,0,0]}];const ready=window.dzOmegaReady();hit(rock,10);const open=rock.h;[s.omegaGroups,s.dead,s.depth,s.planetDeclined,s.creative]=keep;return{sealed,ready,open}})()`);
  check('the last rock stays sealed until all seven weapons are merged', seal.sealed === 100 && seal.ready && seal.open < 100, seal);
  const one = await run(`(()=>{const k='bab-profile-237',saved=localStorage.getItem(k);const t=(mode,best)=>{localStorage.removeItem(k);return !!DZ.profile237({mode,best,depth:best}).trophies['Master of One']};const out={career:t('classic',600),short:t('solo',499),there:t('solo',500)};saved===null?localStorage.removeItem(k):localStorage.setItem(k,saved);return out})()`);
  check('Master of One takes 500m in Weapon Mastery', !one.career && !one.short && one.there, one);
  const boards = await run(`(()=>{const keys=['dz-board-best','dz-board-sent'],saved=keys.map(k=>localStorage.getItem(k));const keep=[s.endless,s.depth,s.endClock,s.creative,s.history,s.mode];const best=()=>(JSON.parse(localStorage.getItem('dz-board-best')||'{}').endlessDepth)||0;const dive=(endless,depth)=>{s.creative=false;s.mode='classic';s.endless=endless;s.depth=depth;s.endClock=60;s.history=[{credits:1,secs:1,peak:1}];pushHistory({depth,high:1});return best()};const start=best(),career=dive(false,start+5000),endless=dive(true,start+700);[s.endless,s.depth,s.endClock,s.creative,s.history,s.mode]=keep;keys.forEach((k,i)=>saved[i]===null?localStorage.removeItem(k):localStorage.setItem(k,saved[i]));return{start,career,endless}})()`);
  check('only Endless runs count on the Endless boards', boards.career === boards.start && boards.endless === boards.start + 700, boards);
  const quiet = await run(`(async()=>{const r=document.getElementById('offlineReport'),keep=[s.dead,s.broken];const show=async(why,broken)=>{r.hidden=true;s.dead=false;s.broken=broken;delete s.offlinePending;s.focusAway={at:Date.now()-60000,depth:s.depth,dead:false,why};resumeOffline();await new Promise(x=>setTimeout(x,100));const v=!r.hidden;r.hidden=true;return v};const out={intro:await show('the intro was still playing',50),nothing:await show('AUTO was OFF',0),real:await show('AUTO was OFF',50)};[s.dead,s.broken]=keep;return out})()`);
  check('the time-away popup only shows when an expedition was underway', !quiet.intro && !quiet.nothing && quiet.real, quiet);
  await run(`document.querySelectorAll('#dzCoach,#dzDispatch').forEach(e=>e.remove());1`);

  const mine = await run(`(async()=>{const keep=DZ.cur.id;DZ.cur.id='second-career';let keys=[];for(let k=0;k<40&&!keys.includes('second-career');k++){s.dead=true;try{save()}catch(e){}await new Promise(x=>setTimeout(x,250));keys=Object.keys(JSON.parse(localStorage.getItem('dz-board-season')||'{}').last||{})}DZ.cur.id=keep;return keys})()`);
  check('weekly totals are tracked for each career on its own', mine.includes('second-career'), mine);

  /* Weapon Mastery: the picker, the medals and their Endless-only perks */
  const picker = await run(`(()=>{DZ.masteryPicker();const cards=[...document.querySelectorAll('#dzPicker .pkCard')];const out={n:cards.length,names:cards.map(c=>c.querySelector('b').textContent),start:cards.every(c=>c.querySelector('.pkBtns button'))};document.querySelector('#dzPicker .pkBack').click();out.closed=!document.querySelector('#dzPicker');return out})()`);
  check('the mastery picker shows all nine weapons and closes', picker.n === 9 && picker.names[0] === 'Multi-shot' && picker.start && picker.closed, picker);
  const ranks = await run(`(()=>{const k='bab-profile-237',saved=localStorage.getItem(k);localStorage.setItem(k,JSON.stringify({trophies:{},hard:[],mastery:{0:DZ_D[2],2:DZ_D[1]}}));const keep=[s.endless,s.mode,s.creative,s.weapons[0]];s.creative=false;s.mode='classic';s.weapons[0]=3;dzMastery.best(0);s.endless=false;const off={gold:dzPerk(0,3),beams:multiOffsets().length};s.endless=true;const on={gold:dzPerk(0,3),beams:multiOffsets().length,silver:dzPerk(2,2),notGold:!dzPerk(2,3),code:dzMastery.code()};[s.endless,s.mode,s.creative,s.weapons[0]]=keep;saved===null?localStorage.removeItem(k):localStorage.setItem(k,saved);dzMastery.best(0);return{off,on}})()`.replace(/DZ_D/g, 'dzMastery.depths'));
  check('medal perks work in Endless and nowhere else', !ranks.off.gold && ranks.on.gold && ranks.on.beams === ranks.off.beams + 2 && ranks.on.silver && ranks.on.notGold && ranks.on.code === 110, ranks);
  const fires = await run(`(()=>{const keep=s,raf=window.requestAnimationFrame,out={};window.requestAnimationFrame=()=>0;window.dzHold=false;let t=performance.now();for(const w of dzMastery.weapons){s=fresh();s.mode='solo';s.chosen=w;s.story={seen:{},off:true};s.tut={off:true,done:{}};DZ.cur.master=w;document.querySelector('#restart').click();s.dead=false;shopOpen=false;for(let k=0;k<200&&!s.broken&&!s.dead;k++){const b=blocks.filter(x=>x.h>0).sort((a,c)=>a.r-c.r)[0];if(b){aim=b.x;const p=pos(b);targetX=(p.x+p.w/2)/W;targetY=(p.y+p.h/2)/H}held=true;t+=50;last=t-50;frame(t)}out[w]=s.broken}held=false;s=keep;window.requestAnimationFrame=raf;requestAnimationFrame(frame);return out})()`);
  check('every mastery weapon can break rocks', Object.values(fires).every((n) => n > 0), fires);

  /* a second tap on Menu closes it */
  await run(`window.dzHold=false;document.querySelectorAll('#dzCoach,#dzDispatch,#dzBanner,#dzGoal').forEach(e=>e.remove());document.querySelector('#v16menu').hidden=true;document.querySelector('#menuBtn').click();1`);
  const open1 = await run(`!document.querySelector('#v16menu').hidden`);
  await run(`document.querySelector('#menuBtn').click();1`);
  check('a second tap on Menu closes it', open1 && (await run(`document.querySelector('#v16menu').hidden`)));

  await run(`DZ.hide();s.dead=true;try{openWorkshop()}catch(e){};1`);
  await sleep(1200);
  const shop = await run(`(()=>{const v=${shown};return{shop:document.documentElement.classList.contains('pageShop'),credits:v(document.querySelector('#money')),dps:v(document.querySelector('#dps')),depth:v(document.querySelector('#depth'))}})()`);
  check('the upgrades screen shows credits, not live DPS or depth', shop.shop && shop.credits && !shop.dps && !shop.depth, shop);

  /* the game opens muted, even for someone who had music on last time */
  const mute = async () => { await send('Page.reload'); await sleep(4000); return run(`!!s.music176`); };
  await run(`localStorage.setItem('bab-global-audio-v1',JSON.stringify({music:true}));sessionStorage.removeItem('dz-music-on');1`);
  const fresh = await mute();
  await run(`document.querySelector('#homeMusic').click();1`);
  const kept = await mute();
  check('music starts muted, and stays on once switched on until the game is closed', !fresh && kept, { fresh, kept });
  await run(`sessionStorage.removeItem('dz-music-on');1`);

  const sw = await run(`(async()=>{const l=document.querySelector('link[rel=manifest]');if(!l)return 'website copy only';const r=await Promise.race([navigator.serviceWorker.ready,new Promise(x=>setTimeout(x,8000))]);if(!r)return 'no worker';const c=await caches.open('bab-page-v1');return (await c.keys()).length})()`);
  if (sw === 'website copy only') console.log('  skip  offline support (this copy was not built for the website)');
  else {
    check('offline copy is saved', sw >= 4, sw);
    server.close();
    server.closeAllConnections();
    await send('Page.reload');
    await sleep(4000);
    check('game opens with no connection', await run(`!!document.querySelector('#dzWrap .dzHubBar')`));
  }
  check('no script errors', !errors.length, errors.slice(0, 5));
} catch (e) {
  console.log('  FAIL  test stopped: ' + e.message);
  failed++;
} finally {
  ws?.close();
  proc.kill();
  server.close();
  await sleep(800);
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
}
console.log(failed ? failed + ' check(s) failed' : 'all checks passed');
process.exit(failed ? 1 : 0);
