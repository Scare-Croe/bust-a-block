/* node build.js <game.html>   writes index.html: the game plus the address of its leaderboard service.
   The address lives in board-url.txt (one line, e.g. https://abcd1234.supabase.co/functions/v1/deepzero). */
const fs = require('fs'), path = require('path');
const src = process.argv[2];
if (!src) { console.log('usage: node build.js path/to/Bust-A-Block_....html'); process.exit(1); }
let html = fs.readFileSync(src, 'utf8');
let url = '';
try { url = fs.readFileSync(path.join(__dirname, 'board-url.txt'), 'utf8').trim(); } catch (e) {}
if (url && !/^https:\/\/[A-Za-z0-9.\-]+(\/[A-Za-z0-9_\-\/]*)?$/.test(url)) { console.log('board-url.txt does not look like a web address'); process.exit(1); }
const tag = '<script>window.DZ_BOARD_URL=' + JSON.stringify(url) + ';</script>';
if (!html.includes('<head>')) { console.log('no <head> found'); process.exit(1); }
/* installable and usable offline: only the website copy gets these, they need the files next to it */
const app = '<link rel="manifest" href="manifest.webmanifest"><link rel="apple-touch-icon" href="icon-192.png">'
  + '<meta name="theme-color" content="#0b1520"><meta name="apple-mobile-web-app-capable" content="yes">'
  + '<meta name="description" content="Mine to the core of a planet with a laser you can barely afford.">'
  + '<script>if("serviceWorker" in navigator&&location.protocol.indexOf("http")===0)addEventListener("load",function(){navigator.serviceWorker.register("sw.js").catch(function(){})})</script>';
html = html.replace('<head>', () => '<head>' + tag + app);
fs.writeFileSync(path.join(process.argv[3] || __dirname, 'index.html'), html);
console.log('index.html written' + (url ? ' with leaderboard ' + url : ' WITHOUT a leaderboard address (board-url.txt is empty)'));
