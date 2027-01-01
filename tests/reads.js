// Read-count test: plays the reader on the live site, signed in with a real token and the real books, and counts every
// request to GitHub's API (each one spends the token owner's hourly allowance, shared by every page and tool reading
// with their tokens). Fails when a step asks more than its limit.
//
//   node tests/reads.js --data <clone of the books' repository> [--site URL] [--book NAME] [--fill]
//   BB_REPO=<owner/repository> BB_TOKEN=<read-only token> node tests/reads.js --live [...]
// By default GitHub is played from the clone: the listing from its git tree at HEAD, each file by its sha, the listing
// answered 304 while its etag matches, so a run makes no request to GitHub at all; the clone is brought up to date only
// when asked (git pull in it). --live asks the real GitHub, as a visitor's browser does.
//     [--local]         (plays this folder's page, served on this machine, in place of the live site)
//     [--profile DIR]   (a profile kept from an earlier run, already filled: the first step is then an ordinary visit)
//
// Steps, each in one browser profile kept across them (as a visitor's own browser):
//   first visit   the book's first page in an empty profile: the listing, every menu, the page, and the read-ahead
//   reloads       the same page reloaded until the read-ahead has nothing left to read (--fill), else one reload
//   pages         ten pages of the book stepped with the right arrow
//   index         the site's own address (#/), a new visit
//   steady reload a reload once everything is kept
// The read-ahead reads at most READ_AHEAD_MAX files a visit until every page is kept; the limits allow for it.
// A request GitHub answers 304 (not changed) is counted apart: GitHub does not charge it.
// Also fails when the page notes a failure (window.bbFailures, see book.js: note) other than GitHub's own refusals.
'use strict';
const { chromium } = require('playwright');
const fs = require('fs'), os = require('os'), path = require('path');

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
let SITE = opt('--site', 'https://blueprintbooks.github.io/');
const LOCAL = args.includes('--local');   // the page as it is in this folder, served here, before it is released
const BOOK = opt('--book', 'viewer');
const FILL = args.includes('--fill');
const PROFILE = opt('--profile', '');   // a browser profile kept from an earlier run: its first step is then a visit
const LIVE = args.includes('--live');   // ask the real GitHub (spends the token owner's allowance); else played
const DATA = opt('--data', process.env.BB_DATA || '');   // a clone of the books' repository, for the played GitHub
const REPO = process.env.BB_REPO || 'books/books', TOKEN = process.env.BB_TOKEN || 'played';
if (LIVE && !(process.env.BB_REPO && process.env.BB_TOKEN)) { console.error('--live needs BB_REPO and BB_TOKEN'); process.exit(2); }
if (!LIVE && !(DATA && fs.existsSync(path.join(DATA, '.git')))) { console.error('the played GitHub needs a clone of the books\' repository: --data DIR or BB_DATA'); process.exit(2); }

// Limits, counted requests (304 and the free /rate_limit apart). A browser with nothing kept reads the
// books from their packs (tools/packs.py, a branch packs of the books' repository): the tree, the packs' tree, their
// index, the menus' pack, the page, then the other packs (11 for 261 MB of books) and the pages changed since
// the packs were built, one by one. Before, a first visit read one request a page: 468, and about 400 a reload until
// all 1,716 pages were kept.
const LIMIT = {
  first: 40,      // tree + packs tree + index + navs pack + page + the packs (11) + pages newer than the packs
  reload: 10,     // a reload while a fill is unfinished: at most a few packs and pages
  page: 2,        // a page step: its file once, if not read ahead yet
  index: 10,
  steady: 2,      // everything kept: the tree and the packs' tree, answered 304
  changed: 2      // one page changed upstream: the new tree and that page, never a pack
};
// BB_LEFT=<n> plays GitHub with only n of the hour left: under the reader's KEEP_FREE (2,500) it reads ahead nothing,
// and a first visit may cost only the page and the menus' pack.
const LEFT = +(process.env.BB_LEFT || 5000), LOW = LEFT < 2500;
if (LOW) LIMIT.first = LIMIT.index = 10;
const FILLED = 0.97;   // after the first visit, at least this share of the books' pages is kept

function counter(ctx, isPack) {
  const c = { n: 0, notModified: 0, free: 0, kinds: {}, inflight: 0, last: Date.now() };
  ctx.on('request', r => { if (r.url().startsWith('https://api.github.com/')) { c.inflight++; c.last = Date.now(); } });
  ctx.on('framenavigated', f => { if (!f.parentFrame()) c.inflight = 0; });   // the page reloaded: its open requests are gone
  const done = r => { if (r.url().startsWith('https://api.github.com/')) { c.inflight--; c.last = Date.now(); } };
  ctx.on('requestfinished', async r => {
    if (!r.url().startsWith('https://api.github.com/')) return;
    const resp = await r.response();
    const st = resp ? resp.status() : 0, u = new URL(r.url()).pathname;
    const kind = /\/git\/trees\//.test(u) ? 'tree' : /\/git\/blobs\//.test(u) ? (isPack(u.split('/').pop()) ? 'pack' : 'blob') : /\/contents\//.test(u) ? 'contents' : 'other';
    if (u === '/rate_limit') { c.free++; return done(r); }   // GitHub does not count it
    if (st === 304) c.notModified++; else { c.n++; c.kinds[kind] = (c.kinds[kind] || 0) + 1; }
    if (st >= 400) c.kinds['status ' + st] = (c.kinds['status ' + st] || 0) + 1;
    done(r);
  });
  ctx.on('requestfailed', done);
  c.reset = () => { c.inflight = 0; };
  c.take = () => { const out = { n: c.n, notModified: c.notModified, free: c.free, kinds: c.kinds }; c.n = 0; c.notModified = 0; c.free = 0; c.kinds = {}; return out; };
  return c;
}

async function quiet(c, ms, cap) {
  const t0 = Date.now();
  await new Promise(r => setTimeout(r, 500));
  while (Date.now() - t0 < cap) {
    const idle = Date.now() - c.last;
    if (c.inflight <= 0 && idle > ms || idle > 30000) return;   // a request cut by a reload may never report its end
    await new Promise(r => setTimeout(r, 250));
  }
}

// GitHub's API played from a clone of the books' repository: what the page asks (the git tree, blobs, a folder's
// contents) answered as GitHub answers it, with the allowance headers of an untouched hour.
function playedGitHub(dir) {
  const { execFileSync } = require('child_process');
  const git = (...a) => execFileSync('git', ['-C', dir, ...a], { maxBuffer: 1 << 30 });
  const head = git('rev-parse', 'HEAD').toString().trim();
  let etag = 'W/"' + head + '"';
  const entries = git('ls-tree', '-r', '-t', '-l', '-z', 'HEAD').toString().split('\0').filter(Boolean).map(l => {
    const [meta, p] = l.split('\t'), [mode, type, sha, size] = meta.split(/\s+/);
    return type === 'blob' ? { path: p, mode, type, sha, size: +size } : { path: p, mode, type, sha };
  });
  let tree = JSON.stringify({ sha: head, truncated: false, tree: entries });
  // One page changed upstream, as a session's push does: its new text under a new sha, a new tree and etag.
  const changed = {};   // sha -> text
  playedGitHub.change = p => {   // p: a book; its first Markdown page changes
    const e = entries.find(x => x.type === 'blob' && x.path.startsWith(p + '/') && x.path.endsWith('.md')), text = git('cat-file', 'blob', e.sha).toString() + '\n<!-- changed by the test -->\n';
    const sha = require('crypto').createHash('sha1').update('blob ' + Buffer.byteLength(text) + '\0' + text).digest('hex');
    changed[sha] = text; e.sha = sha; e.size = Buffer.byteLength(text);
    tree = JSON.stringify({ sha: 'changed' + sha, truncated: false, tree: entries });
    etag = 'W/"changed' + sha + '"';
  };
  // The branch packs, as the books' workflow builds it (tools/packs.py), from the same commit; BB_NOPACKS=1 plays a
  // repository without it (GitHub answers 404).
  const packs = {};   // sha -> file
  let packTree = null, packEtag = null;
  if (process.env.BB_NOPACKS !== '1') {
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-packs-'));
    execFileSync('python3', [path.join(__dirname, '..', 'tools', 'packs.py'), dir, out], { stdio: ['ignore', 'inherit', 'inherit'] });
    const list = fs.readdirSync(out).sort().map(n => {
      const f = path.join(out, n), sha = execFileSync('git', ['hash-object', f]).toString().trim();
      packs[sha] = f;
      return { path: n, mode: '100644', type: 'blob', sha, size: fs.statSync(f).size };
    });
    packEtag = 'W/"' + list.map(e => e.sha).join('').slice(0, 40) + '"';
    packTree = JSON.stringify({ sha: 'packs', truncated: false, tree: list });
  }
  playedGitHub.isPack = sha => !!packs[sha];
  const base = { 'access-control-allow-origin': '*', 'access-control-expose-headers': 'ETag, X-RateLimit-Limit, X-RateLimit-Remaining, X-RateLimit-Reset, Retry-After',
    'x-ratelimit-limit': '5000', 'x-ratelimit-remaining': String(+(process.env.BB_LEFT || 5000)), 'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 3600) };
  return req => {
    const u = new URL(req.url()), m = /^\/repos\/[^/]+\/[^/]+(\/.*)$/.exec(u.pathname), p = m ? m[1] : '';
    if (req.method() === 'OPTIONS') return { status: 204, headers: { ...base, 'access-control-allow-headers': 'authorization, accept, if-none-match' } };
    if (u.pathname === '/rate_limit') {
      const r = { limit: 5000, used: 0, remaining: +(process.env.BB_LEFT || 5000), reset: Math.floor(Date.now() / 1000) + 1800 };
      return { status: 200, headers: { ...base, 'content-type': 'application/json' }, body: JSON.stringify({ resources: { core: r, graphql: r }, rate: r }) };
    }
    if (p.indexOf('/git/trees/packs') === 0) {
      if (!packTree) return { status: 404, headers: base, body: '{"message":"Not Found"}' };
      if (req.headers()['if-none-match'] === packEtag) return { status: 304, headers: { ...base, etag: packEtag } };
      return { status: 200, headers: { ...base, etag: packEtag, 'content-type': 'application/json' }, body: packTree };
    }
    if (p === '/git/trees/HEAD') {
      if (req.headers()['if-none-match'] === etag) return { status: 304, headers: { ...base, etag } };
      return { status: 200, headers: { ...base, etag, 'content-type': 'application/json' }, body: tree };
    }
    let b = /^\/git\/blobs\/([0-9a-f]{40})$/.exec(p);
    if (b && changed[b[1]]) return { status: 200, headers: { ...base, 'content-type': 'text/plain' }, body: changed[b[1]] };
    if (b && packs[b[1]]) return { status: 200, headers: { ...base, 'content-type': 'text/plain' }, body: fs.readFileSync(packs[b[1]]) };
    if (b) { try { return { status: 200, headers: { ...base, 'content-type': 'text/plain' }, body: git('cat-file', 'blob', b[1]) }; } catch (e) { return { status: 404, headers: base, body: '{}' }; } }
    b = /^\/contents\/(.*)$/.exec(p);
    if (b) {
      const folder = decodeURIComponent(b[1]).replace(/\/$/, ''), depth = folder ? folder.split('/').length + 1 : 1;
      const items = entries.filter(e => e.path.split('/').length === depth && (!folder || e.path.startsWith(folder + '/')))
        .map(e => ({ name: e.path.split('/').pop(), path: e.path, sha: e.sha, type: e.type === 'tree' ? 'dir' : 'file' }));
      return { status: 200, headers: { ...base, 'content-type': 'application/json' }, body: JSON.stringify(items) };
    }
    return { status: 404, headers: base, body: '{"message":"Not Found"}' };
  };
}

function serve() {   // this folder's files on a free local port
  const http = require('http'), root = path.join(__dirname, '..');
  const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };
  const server = http.createServer((req, res) => {
    const file = path.join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/\/$/, '/index.html'));
    if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise(r => server.listen(0, '127.0.0.1', () => r(server)));
}

(async () => {
  const server = LOCAL ? await serve() : null;
  if (server) SITE = 'http://127.0.0.1:' + server.address().port + '/';
  const dir = PROFILE || fs.mkdtempSync(path.join(os.tmpdir(), 'bb-reads-'));
  const ctx = await chromium.launchPersistentContext(dir, { args: ['--disable-dev-shm-usage'], proxy: process.env.HTTPS_PROXY ? { server: process.env.HTTPS_PROXY, bypass: '127.0.0.1' } : undefined });
  // Live, requests to GitHub are made from Node with the page's own headers (the proxy of a cloud session adds its credential
  // there, not to the browser's own requests); the page sees GitHub's answers unchanged.
  const played = LIVE ? null : playedGitHub(DATA);
  await ctx.route('https://api.github.com/**', async route => {
    try { await route.fulfill(played ? played(route.request()) : { response: await route.fetch() }); } catch (e) { await route.abort(); }
  });
  console.log(played ? 'GitHub played from ' + DATA + ' (no request reaches GitHub)' : 'GitHub asked live');
  const c = counter(ctx, sha => !!(playedGitHub.isPack && playedGitHub.isPack(sha)));
  const page = ctx.pages()[0] || await ctx.newPage();
  page.on('crash', () => { console.log('WRONG the page crashed'); process.exit(1); });
  const results = [], fails = [];
  const record = (step, limit, r) => {
    results.push({ step, limit, ...r });
    const ok = r.n <= limit;
    if (!ok) fails.push(step);
    console.log((ok ? 'ok    ' : 'WRONG ') + step.padEnd(22) + String(r.n).padStart(5) + ' requests (limit ' + limit + ')' + (r.notModified ? ', ' + r.notModified + ' answered 304' : '') + (r.free ? ', ' + r.free + ' free' : '') + '  ' + JSON.stringify(r.kinds));
  };
  const failures = async () => page.evaluate(() => Array.isArray(window.bbFailures) ? window.bbFailures.slice() : null);
  const settle = () => quiet(c, 6000, 300000);
  const step = s => process.stderr.write('.. ' + s + ' (' + c.inflight + ' open)\n');

  step('open');
  await page.goto(SITE + '#/' + BOOK);
  await page.evaluate(([r, t]) => { localStorage.setItem('bb-repo', r); localStorage.setItem('bb-token', t); }, [REPO, TOKEN]);
  c.take();
  await page.reload();
  await page.waitForSelector('#main h1, #main p.note', { timeout: 120000 });
  await settle();
  record('first visit', LIMIT.first, c.take());
  const keptCount = () => page.evaluate(() => new Promise(res => { const rq = indexedDB.open('bb'); rq.onsuccess = () => { try { const t = rq.result.transaction('names').objectStore('names').count(); t.onsuccess = () => res(t.result); } catch (e) { res(-1); } }; rq.onerror = () => res(-2); }));
  if (!LIVE && !LOW) {   // the books' pages, as the reader keeps them: .md, .html and .json one folder deep, not in a dot folder
    const all = require('child_process').execFileSync('git', ['-C', DATA, 'ls-tree', '-r', '--name-only', 'HEAD'], { maxBuffer: 1 << 30 }).toString().split('\n')
      .filter(p => p.split('/').length === 2 && !p.startsWith('.') && /\.(md|html|json)$/.test(p)).length;
    const k = await keptCount(), ok = k >= all * FILLED;
    if (!ok) fails.push('first visit kept');
    console.log((ok ? 'ok    ' : 'WRONG ') + 'kept after the first visit ' + k + ' of ' + all + ' pages (at least ' + Math.round(FILLED * 100) + '%)');
  }

  for (let i = 1; ; i++) {
    step('reload ' + i);
    await page.reload();
    await page.waitForSelector('#main h1, #main p.note', { timeout: 120000 });
    await settle();
    const r = c.take();
    record('reload ' + i, r.kinds.blob || r.kinds.pack ? LIMIT.reload : LIMIT.steady, r);
    if (!FILL || !(r.kinds.blob || r.kinds.pack) || i >= 10) break;
  }

  if (!LIVE && !LOW) {   // one page pushed upstream: the reload reads the listing and that page, no pack
    step('one page changed');
    playedGitHub.change(BOOK);
    await page.reload();
    await page.waitForSelector('#main h1, #main p.note', { timeout: 120000 });
    await settle();
    const r = c.take();
    record('one page changed', LIMIT.changed, r);
    if (r.kinds.pack) { fails.push('one page changed read a pack'); console.log('WRONG a pack was read for one changed page'); }
  }

  step('pages');
  for (let i = 1; i <= 10; i++) {
    const before = await page.evaluate(() => location.hash);
    await page.keyboard.press('ArrowRight');
    await page.waitForFunction(h => location.hash !== h, before);
    await page.waitForSelector('#main h1, #main p.note', { timeout: 60000 });
    await quiet(c, 1500, 60000);
    record('page ' + i + ' ' + (await page.evaluate(() => location.hash)).slice(0, 40), LIMIT.page, c.take());
  }

  step('index');
  await page.goto(SITE);
  await page.reload();   // a new visit at the site's own address
  await page.waitForSelector('#main h1, #main p.note', { timeout: 120000 });
  await settle();
  record('index ' + (await page.evaluate(() => location.hash)), LIMIT.index, c.take());

  if (FILL) {
    await page.reload();
    await page.waitForSelector('#main h1, #main p.note', { timeout: 120000 });
    await settle();
    record('steady reload', LIMIT.steady, c.take());
  }

  const list = await failures();
  if (!list) { fails.push('no failure list'); console.log('WRONG the page keeps no failure list (window.bbFailures)'); }
  const noted = (list || []).filter(f => !/allowance|answered 40[34]|429/.test(f.message || ''));
  if (noted.length) { fails.push('failures noted'); console.log('WRONG the page noted failures:'); noted.slice(0, 20).forEach(f => console.log('   ', JSON.stringify(f))); }
  else console.log('ok    no failure noted by the page');
  const kept = await page.evaluate(() => new Promise(res => { const rq = indexedDB.open('bb'); rq.onsuccess = () => { try { const t = rq.result.transaction('names').objectStore('names').count(); t.onsuccess = () => res(t.result); } catch (e) { res(-1); } }; rq.onerror = () => res(-2); }));
  const est = await page.evaluate(() => navigator.storage && navigator.storage.estimate ? navigator.storage.estimate() : null);
  console.log('kept: ' + kept + ' files' + (est ? ', ' + Math.round(est.usage / 1e6) + ' MB used of ' + Math.round(est.quota / 1e6) + ' MB' : ''));
  await ctx.close();
  if (!PROFILE) fs.rmSync(dir, { recursive: true, force: true });
  if (server) server.close();
  if (fails.length) { console.log('WRONG: ' + fails.join(', ')); process.exit(1); }
  console.log('all ok');
})().catch(e => { console.error(e); process.exit(1); });
