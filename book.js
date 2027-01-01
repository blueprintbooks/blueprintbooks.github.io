// Blueprint books: reads its books from a private repository with the visitor's read-only token, in the browser.
// The repository's top-level folders are the books; each holds nav.json (title and menu) and its pages (.md or .html).
// Addresses: #/<book> its first page, #/<book>/<page> a page; #/ opens the book last read in this browser, else
// the first. The top bar holds the book's name (its menu lists every book); #/<book>/<page>#<heading> opens a
// page at a heading (headings get GitHub's ids), and a link #<heading> in a page goes to that heading of the page
// shown. The side menu is the book's contents, as a book's: every section of nav.json with its pages, always whole;
// an entry in a section's pages is a page ({page, title}) or a section of its own ({section, pages}), so a book has
// up to three layers (part, chapter, page); a section of one page named as the page is that page's line alone. A file
// is fetched by its git blob sha and kept in the browser's IndexedDB (database bb: files by <book>:<sha>, and which
// version of each <book>/<name> is kept), across visits and reloads, so it is downloaded once until it changes. The
// kept copy is never dropped when GitHub refuses (its hourly allowance spent, 403, 429, no connection, the token not
// accepted): the pages are then shown from it, with one quiet line saying so and when they were kept. Only sign-out,
// or a visit with no token, clears it (a closed site's pages must not stay readable in a browser without a token).
(function () {
  'use strict';
  var API = 'https://api.github.com/repos/';
  // Every failure the page handles quietly is noted here, where a test or a look in the browser's console can read it
  // (window.bbFailures, the last 100, each { at, where, message }): a refused store or request must never look like
  // success. What a reader must know is shown on the page by fail() or the line over a page from the kept copy.
  var failures = window.bbFailures = [];
  function note(where, err) {
    failures.push({ at: new Date().toISOString(), where: where, message: String(err && (err.message || err.name) || err || 'failed') });
    if (failures.length > 100) failures.shift();
  }
  var $ = function (id) { return document.getElementById(id); };
  var store = {
    get: function (k) { try { return localStorage.getItem(k); } catch (e) { note('localStorage read ' + k, e); return null; } },
    set: function (k, v) {
      try { localStorage.setItem(k, v); return true; } catch (e) {
        note('localStorage write ' + k + ' (' + v.length + ' characters)', e);
        if (k.slice(0, 3) === 'bb:') return false;  // a page not kept: read again next time
        try { clearPages(); localStorage.setItem(k, v); return true; } catch (e2) { note('localStorage write ' + k + ', again after clearing', e2); return false; }
      }
    },
    del: function (k) { try { localStorage.removeItem(k); } catch (e) { note('localStorage remove ' + k, e); } },
    keys: function () { try { return Object.keys(localStorage); } catch (e) { note('localStorage keys', e); return []; } }
  };
  // The kept copy: IndexedDB (localStorage holds about 5 MB, the books about 160 MB). files: '<book>:<sha>' ->
  // { text, at }; names: '<book>/<name>' -> { sha, at }, the version of each file kept, so a page whose newer version
  // cannot be read now is shown as it was kept. Without IndexedDB (some private windows) nothing is kept: pages are read
  // once a visit, as before.
  var kept = (function () {
    var opening = null;
    function db() {
      if (opening) return opening;
      return (opening = new Promise(function (resolve) {
        try {
          var rq = indexedDB.open('bb', 2);
          rq.onupgradeneeded = function () {
            var d = rq.result;
            ['files', 'names'].forEach(function (n) { if (!d.objectStoreNames.contains(n)) d.createObjectStore(n); });
          };
          rq.onsuccess = function () { resolve(rq.result); };
          rq.onerror = rq.onblocked = function (ev) { note('IndexedDB open (' + ev.type + ')', rq.error || ev.type); resolve(null); };
        } catch (e) { note('IndexedDB open', e); resolve(null); }
      }));
    }
    function run(stores, mode, work) {
      return db().then(function (d) {
        if (!d) return null;
        return new Promise(function (resolve) {
          var tx, out;
          try { tx = d.transaction(stores, mode); } catch (e) { note('IndexedDB ' + mode + ' ' + stores, e); return resolve(null); }
          tx.oncomplete = function () { resolve(out === undefined ? true : out); };
          var noted = false;   // an error aborts the transaction: one note for both
          tx.onerror = tx.onabort = function (ev) {
            if (!noted) note('IndexedDB ' + mode + ' ' + stores + ' (' + ev.type + ')', tx.error || ev.type);
            noted = true;
            resolve(null);
          };
          out = work(tx);
          if (out && typeof out === 'object' && 'onsuccess' in out) { var rq = out; out = undefined; rq.onsuccess = function () { out = rq.result === undefined ? null : rq.result; }; }
        });
      });
    }
    function range(prefix) { return IDBKeyRange.bound(prefix, prefix + '\uffff'); }
    return {
      file: function (book, sha) { return run('files', 'readonly', function (tx) { return tx.objectStore('files').get(book + ':' + sha); }); },
      name: function (book, name) { return run('names', 'readonly', function (tx) { return tx.objectStore('names').get(book + '/' + name); }); },
      // A file's new version kept, and the one it replaces dropped, in one step.
      put: function (book, name, sha, text) {
        var at = Date.now();
        return run(['files', 'names'], 'readwrite', function (tx) {
          var names = tx.objectStore('names'), files = tx.objectStore('files');
          files.put({ text: text, at: at }, book + ':' + sha);
          if (!name) return;
          var rq = names.get(book + '/' + name);
          rq.onsuccess = function () {
            var old = rq.result;
            if (old && old.sha !== sha) files.delete(book + ':' + old.sha);
            names.put({ sha: sha, at: at }, book + '/' + name);
          };
        });
      },
      // Many files kept in one step (a pack's pages): [{ book, name, sha, text }], each replacing its older version.
      putMany: function (list) {
        var at = Date.now();
        return run(['files', 'names'], 'readwrite', function (tx) {
          var names = tx.objectStore('names'), files = tx.objectStore('files');
          list.forEach(function (f) {
            files.put({ text: f.text, at: at }, f.book + ':' + f.sha);
            var rq = names.get(f.book + '/' + f.name);
            rq.onsuccess = function () {
              var old = rq.result;
              if (old && old.sha !== f.sha) files.delete(f.book + ':' + old.sha);
              names.put({ sha: f.sha, at: at }, f.book + '/' + f.name);
            };
          });
        });
      },
      has: function (book) {   // name -> sha of the book's kept files
        return run('names', 'readonly', function (tx) {
          var map = {}, rq = tx.objectStore('names').openCursor(range(book + '/'));
          rq.onsuccess = function () { var c = rq.result; if (c) { map[c.key.slice(book.length + 1)] = c.value.sha; c.continue(); } };
          return map;
        }).then(function (m) { return m || {}; });
      },
      // Files no longer in the book's listing dropped (only with a fresh listing from GitHub).
      prune: function (book, listing) {
        return run(['files', 'names'], 'readwrite', function (tx) {
          var names = tx.objectStore('names'), files = tx.objectStore('files'), rq = names.openCursor(range(book + '/'));
          rq.onsuccess = function () {
            var c = rq.result;
            if (!c) return;
            var name = c.key.slice(book.length + 1);
            if (!listing[name]) { files.delete(book + ':' + c.value.sha); c.delete(); }
            c.continue();
          };
        });
      },
      pruneBooks: function (list) {   // books no longer in the repository
        var keep = {};
        list.forEach(function (b) { keep[b] = 1; });
        return run(['files', 'names'], 'readwrite', function (tx) {
          var names = tx.objectStore('names'), files = tx.objectStore('files'), rq = names.openCursor();
          rq.onsuccess = function () {
            var c = rq.result;
            if (!c) return;
            var book = c.key.slice(0, c.key.indexOf('/'));
            if (!keep[book]) { files.delete(book + ':' + c.value.sha); c.delete(); }
            c.continue();
          };
        });
      },
      clear: function () {
        return run(['files', 'names'], 'readwrite', function (tx) { tx.objectStore('files').clear(); tx.objectStore('names').clear(); });
      }
    };
  })();

  var books = null;   // the repository's books, read once per visit (also checks repository and token)
  var listings = {};  // book -> {file name: sha}, read once per visit
  var navs = {};      // book -> nav.json
  var current = 0;    // the route being shown; an older one that finishes late is dropped
  var shown = null;   // the book shown, marked in the books menu (null on an error: none marked)

  // Pages kept in localStorage before 2026-12-28 (bb:<book>:<sha>) are dropped: they are in IndexedDB from now on.
  function clearPages() { store.keys().forEach(function (k) { if (k.slice(0, 3) === 'bb:') store.del(k); }); }
  function clearKept() { clearPages(); store.del('bb-tree'); store.del('bb-titles'); return kept.clear(); }
  function forget() { books = null; listings = {}; navs = {}; shelf = null; shelfNow = null; texts = {}; keptAt = {}; offline = null; readAhead = false; shownPage = null; titlesRead = null; titlesDone = false; }
  function show() { document.documentElement.classList.remove('hold'); }
  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function href(book, page) { return esc('#/' + encodeURIComponent(book) + (page ? '/' + encodeURIComponent(page) : '')); }

  function SignInError(message) { this.message = message; }
  // Why GitHub could not be asked, for the line over a page shown from the kept copy.
  function why(err) {
    if (err && err.why) return err.why;
    if (err instanceof SignInError) return err.message ? 'the token was not accepted or cannot read the repository; sign out and in again with a token that can' : '';
    return 'GitHub did not answer';
  }

  // GitHub's hourly allowance is the token owner's, shared by every page and tool that reads with their tokens, so the
  // reader asks as little as it can: the whole repository in one listing (its git tree), answered "not changed" (304,
  // which GitHub does not count) while nothing changed; a file once per version; and nothing at all from the moment
  // GitHub says the allowance is spent until the time it gives (x-ratelimit-reset), which the message names.
  var waitUntil = 0;  // ms: GitHub's allowance spent until then, no request sent before it
  function untilText() {
    var d = new Date(waitUntil), mins = Math.max(1, Math.ceil((waitUntil - Date.now()) / 60000));
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) + ' (in ' + mins + ' minute' + (mins === 1 ? '' : 's') + ')';
  }
  function limitError() {
    var e = new Error('GitHub\'s hourly allowance for this token is spent (it is shared by every page that reads with your tokens). Books open again at ' + untilText() + '.');
    e.why = 'GitHub\'s hourly allowance is spent until ' + untilText();
    return e;
  }
  var remaining = Infinity;   // GitHub's allowance left, as its last answer said
  // What this page has asked GitHub this visit, by kind (a developer reads window.bbReads in the console; the
  // allowance line shows it on hover): tree, packs (their tree and index), pack, blob, contents, rate_limit (free),
  // notModified (answered 304, free), refused.
  var reads = window.bbReads = { tree: 0, packs: 0, pack: 0, blob: 0, contents: 0, rate_limit: 0, notModified: 0, refused: 0, other: 0 };
  function readKind(path) {
    return /^\/git\/trees\/packs/.test(path) ? 'packs' : /^\/git\/trees\//.test(path) ? 'tree' : /^\/git\/blobs\//.test(path) ? (packShas[path.slice(11)] ? packShas[path.slice(11)] : 'blob') : /^\/contents\//.test(path) ? 'contents' : 'other';
  }
  var packShas = {};   // sha -> 'packs' (the index) or 'pack', for counting

  // The allowance line in the top bar: silent while more than ALLOWANCE_SHOW of the hour are left, then "1,200 of
  // 5,000 left, back at 14:01" from GitHub's own answer (x-ratelimit-* headers) or its free /rate_limit.
  var ALLOWANCE_SHOW = 1500, allowance = null;   // { left, limit, reset (s) }
  function allowanceFrom(r) {
    var left = parseInt(r.headers.get('x-ratelimit-remaining'), 10), limit = parseInt(r.headers.get('x-ratelimit-limit'), 10), reset = parseInt(r.headers.get('x-ratelimit-reset'), 10);
    var res = r.headers.get('x-ratelimit-resource');
    if (!(left >= 0) || res && res !== 'core') return;
    remaining = left;
    allowance = { left: left, limit: limit > 0 ? limit : 5000, reset: reset > 0 ? reset : 0 };
    allowanceLine();
  }
  function allowanceLine() {
    var el = $('allowance');
    if (!el) return;
    var counts = Object.keys(reads).filter(function (k) { return reads[k]; }).map(function (k) { return k + ' ' + reads[k]; }).join(', ');
    el.title = 'GitHub requests of the hour left for your tokens, shared by every page and tool that reads with them. This page asked this visit: ' + (counts || 'nothing') + '.';
    if (!allowance || allowance.left >= ALLOWANCE_SHOW) { el.hidden = true; return; }
    var back = allowance.reset ? ', back at ' + new Date(allowance.reset * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
    el.textContent = allowance.left.toLocaleString('en-US') + ' of ' + allowance.limit.toLocaleString('en-US') + ' left' + back;
    el.hidden = false;
  }
  // GitHub's /rate_limit, which GitHub does not count: asked once a visit, so the line is right before any page is read.
  var rateAsked = false;
  function rateLimit() {
    var token = store.get('bb-token');
    if (rateAsked || !token) return;
    rateAsked = true;
    fetch('https://api.github.com/rate_limit', { headers: { Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json' }, cache: 'no-store' }).then(function (r) {
      reads.rate_limit++;
      if (!r.ok) throw new Error('GitHub answered ' + r.status + ' to /rate_limit');
      return r.json();
    }).then(function (d) {
      var c = d && d.resources && d.resources.core;
      if (!c) return;
      remaining = c.remaining;
      allowance = { left: c.remaining, limit: c.limit, reset: c.reset };
      allowanceLine();
    }).catch(function (err) { note('rate_limit', err); });
  }

  function api(path, raw, etag) {
    var repo = store.get('bb-repo'), token = store.get('bb-token');
    if (!repo || !token) return Promise.reject(new SignInError(''));
    if (Date.now() < waitUntil) return Promise.reject(limitError());
    if (offline && Date.now() < offline.retry) { var off = new Error('GitHub cannot be asked now.'); off.why = offline.why; return Promise.reject(off); }   // nothing sent while the books come from the kept copy
    var headers = { Authorization: 'Bearer ' + token, Accept: raw ? 'application/vnd.github.raw' : 'application/vnd.github+json' };
    if (etag) headers['If-None-Match'] = etag;
    return fetch(API + repo + path, { headers: headers, cache: 'no-store' }).catch(function () {
      var e = new Error('GitHub could not be reached. Check the connection and reload.');
      e.why = 'GitHub could not be reached';
      throw e;
    }).then(function (r) {
      allowanceFrom(r);
      if (r.status === 304) reads.notModified++; else if (r.ok) reads[readKind(path)]++; else reads.refused++;
      allowanceLine();
      if (r.status === 304) return null;   // not changed since etag: the caller keeps what it has
      if (r.status === 401) throw new SignInError('The token was not accepted.');
      var spent = r.headers.get('x-ratelimit-remaining') === '0', after = parseInt(r.headers.get('retry-after'), 10);
      if ((r.status === 403 || r.status === 429) && (spent || after > 0)) {
        var reset = parseInt(r.headers.get('x-ratelimit-reset'), 10);
        waitUntil = spent && reset > 0 ? reset * 1000 : Date.now() + (after > 0 ? after : 60) * 1000;
        throw limitError();
      }
      if ((r.status === 403 || r.status === 404) && (path === '/contents/' || path.indexOf('/git/trees/HEAD') === 0)) throw new SignInError('The repository was not found, or the token cannot read it.');
      if (!r.ok) throw new Error('GitHub answered ' + r.status + '.');
      return raw ? r.text() : r.json().then(function (d) { if (etag !== undefined) d = { body: d, etag: r.headers.get('etag') }; return d; });
    });
  }

  // The repository's books and every book's files (name -> sha) from its git tree, one request a visit, kept in the
  // browser with its etag (bb-tree) so a reload asks only whether it changed. A tree GitHub cuts short (past about
  // 100,000 entries) is not used: then the folders are listed one by one, as before.
  var shelfNow = null;   // the shelf as last read
  var shelf = null;   // this visit's reading: { books: [...], files: { book: { name: sha } } } or null
  function readShelf() {
    if (shelf) return shelf;
    var last = null;
    try { last = JSON.parse(store.get('bb-tree')); } catch (e) { note('kept listing unreadable', e); last = null; }
    if (last && last.repo !== store.get('bb-repo')) last = null;
    var ask = function (tag) { return api('/git/trees/HEAD?recursive=1', false, tag); };
    var cut = function (err) { return err instanceof SignInError && !err.message || !last || !last.books; };
    return (shelf = ask(last && last.etag || '').catch(function (err) {
      if (err instanceof SignInError || err.why || !last) throw err;
      note('listing asked again without its etag', err);
      return ask('');   // the conditional request refused on its way (not by GitHub): asked plainly
    }).catch(function (err) {
      // GitHub refused or could not be reached: the books as last read, shown from the kept copy.
      if (cut(err)) throw err;
      note('listing from the kept copy', err);
      offline = { why: why(err), retry: Math.max(waitUntil, Date.now() + 60000) };
      return 'last';
    }).then(function (d) {
      if (d === 'last') return (shelfNow = last);
      if (d === null) return (shelfNow = last);
      if (!d.body || !Array.isArray(d.body.tree) || d.body.truncated) return null;
      var files = {}, sizes = {};
      d.body.tree.forEach(function (e) {
        var parts = e.path.split('/');
        if (parts[0].charAt(0) === '.') return;   // .github and the like: not a book
        if (e.type === 'tree' && parts.length === 1) { files[e.path] = files[e.path] || {}; sizes[e.path] = sizes[e.path] || {}; }
        else if (e.type === 'blob' && parts.length === 2) {
          (files[parts[0]] = files[parts[0]] || {})[parts[1]] = e.sha;
          (sizes[parts[0]] = sizes[parts[0]] || {})[parts[1]] = e.size;
        }
      });
      var got = { repo: store.get('bb-repo'), etag: d.etag, books: Object.keys(files).sort(), files: files, sizes: sizes };
      if (d.etag) store.set('bb-tree', JSON.stringify(got));
      kept.pruneBooks(got.books);
      return (shelfNow = got);
    }).catch(function (err) { shelf = null; throw err; }));
  }

  function shelfList() {
    if (books) return Promise.resolve(books);
    return readShelf().then(function (t) {
      if (t) return (books = t.books);
      return api('/contents/').then(function (items) {
        return (books = items.filter(function (it) { return it.type === 'dir' && it.name.charAt(0) !== '.'; }).map(function (it) { return it.name; }));
      });
    });
  }

  function listing(book) {
    if (listings[book]) return Promise.resolve(listings[book]);
    return shelfList().then(function (list) {
      if (list.indexOf(book) < 0) throw new Error('There is no book "' + book + '".');
      return readShelf().then(function (t) {
        if (t) return t.files[book] || {};
        return api('/contents/' + encodeURIComponent(book)).then(function (items) {
          var m = {};
          items.forEach(function (it) { if (it.type === 'file') m[it.name] = it.sha; });
          return m;
        });
      });
    }).then(function (map) {
      if (!offline) kept.prune(book, map);
      return (listings[book] = map);
    });
  }

  // A file by its sha: from this visit's memory, else the kept copy, else GitHub once (and kept). When GitHub cannot
  // be asked, the version of the file kept last is shown, with the time it was kept (keptAt).
  var texts = {};    // book:sha -> promise of its text, this visit
  var keptAt = {};   // book:sha -> when the version shown was kept, for a page shown while GitHub cannot be asked
  var offline = null;   // { why, retry }: GitHub could not be asked this visit, the books come from the kept copy
  function blob(book, sha, name) {
    var key = book + ':' + sha;
    if (texts[key]) return texts[key];
    return (texts[key] = kept.file(book, sha).then(function (v) {
      if (v) { keptAt[key] = v.at; return v.text; }
      return api('/git/blobs/' + sha, true).then(function (text) {
        delete keptAt[key];
        kept.put(book, name, sha, text);
        return text;
      }, function (err) {
        if (!name || err instanceof SignInError && !err.message) throw err;
        note('page ' + book + '/' + name + ' from the kept copy', err);
        return kept.name(book, name).then(function (n) { return n && kept.file(book, n.sha); }).then(function (old) {
          if (!old) throw err;
          if (!offline) offline = { why: why(err), retry: Math.max(waitUntil, Date.now() + 60000) };
          keptAt[key] = old.at;
          return old.text;
        });
      });
    }).catch(function (err) { delete texts[key]; throw err; }));
  }

  function nav(book) {
    if (navs[book]) return Promise.resolve(navs[book]);
    return listing(book).then(function (files) {
      if (!files['nav.json']) throw new Error('This book has no menu.');
      return blob(book, files['nav.json'], 'nav.json');
    }).then(function (text) { return (navs[book] = JSON.parse(text)); });
  }

  // Every book's files read ahead quietly once a page is shown, so any page opens at once and stays readable while
  // GitHub cannot be asked: the open book first, then the others; only files not kept in their current version (after
  // the first fill, the few changed since: about 100 a day across all books in December 2026). Three at a time; stopped
  // when the tab is hidden, GitHub refuses, the browser's store will not take more, a visit has asked READ_AHEAD_MAX, or
  // GitHub's allowance left (shared by every page reading with the owner's tokens) falls under KEEP_FREE. (Until
  // 2026-12-28 every file of a book larger than localStorage was read again at every page shown: the viewer book,
  // 295 files and 86 MB, cost about 300 of GitHub's 5,000 requests an hour a page.)
  //
  // Packs: when many pages are not kept (a first visit, a new browser, after sign-out), they are read
  // from the packs of the books' repository, its branch packs (built every three hours by the repository's workflow with
  // tools/packs.py): navs.json with every book's menu, and about a dozen packs of about 24 MB holding all the pages,
  // each a JSON object {git blob sha: text}, listed in index.json. A pack is read only when it holds at least
  // PACK_WANT pages not kept in their current version; pages changed after the packs were built, and any page the packs
  // lack, are read one by one as before. So a first visit costs about 20 requests where it cost 468, and the reloads
  // after it cost nothing while nothing changed (both trees answered 304). Without the branch (GitHub answers 404) the
  // reader reads page by page, as before.
  var PACK_MIN = 20, PACK_WANT = 20, packsRead = null;   // bulk only when many pages are wanted at once
  function packIndex() {
    if (packsRead) return packsRead;
    var last = null;
    try { last = JSON.parse(store.get('bb-packs')); } catch (e) { note('kept packs index unreadable', e); last = null; }
    if (last && last.repo !== store.get('bb-repo')) last = null;
    return (packsRead = api('/git/trees/packs', false, last && last.etag || '').then(function (d) {
      if (d === null) return last;
      var files = {};
      (d.body && d.body.tree || []).forEach(function (e) { if (e.type === 'blob') files[e.path] = e.sha; });
      if (!files['index.json']) return null;
      if (last && last.files && last.files['index.json'] === files['index.json'] && last.index) {
        last.etag = d.etag; last.files = files;
        store.set('bb-packs', JSON.stringify(last));
        return last;
      }
      packShas[files['index.json']] = 'packs';
      return api('/git/blobs/' + files['index.json'], true).then(function (text) {
        var got = { repo: store.get('bb-repo'), etag: d.etag, files: files, index: JSON.parse(text) };
        store.set('bb-packs', JSON.stringify(got));
        return got;
      });
    }).then(function (p) {
      if (p) Object.keys(p.files).forEach(function (n) { if (n !== 'index.json') packShas[p.files[n]] = 'pack'; });
      return p;
    }, function (err) { note('packs', err); return null; }));
  }
  // The pages not kept in their current version: sha -> [{ book, name }].
  function missing(only) {
    var all = shelfNow.files, list = shelfNow.books;
    return Promise.all(list.map(function (b) { return kept.has(b); })).then(function (haves) {
      var miss = {}, n = 0;
      list.forEach(function (b, i) {
        var files = all[b] || {}, have = haves[i];
        Object.keys(files).forEach(function (name) {
          if (!/\.(md|html|json)$/.test(name) || have[name] === files[name] || only && !only(name)) return;
          (miss[files[name]] = miss[files[name]] || []).push({ book: b, name: name });
          n++;
        });
      });
      return { by: miss, count: n };
    });
  }
  // Pages read from the packs: only the menus (which = 'navs') or all; the packs holding most of the open book first.
  function fromPacks(which, first, go) {
    var only = which === 'navs' ? function (n) { return n === 'nav.json'; } : null;
    return missing(only).then(function (m) {
      if (m.count < (which === 'navs' ? PACK_WANT : PACK_MIN) || !go()) return false;
      return packIndex().then(function (p) {
        if (!p || !p.index || !p.index.packs) return false;
        var jobs = Object.keys(p.index.packs).filter(function (n) { return p.files[n] && (which !== 'navs' || n === 'navs.json'); }).map(function (n) {
          var want = p.index.packs[n].filter(function (sha) { return m.by[sha]; });
          var mine = want.filter(function (sha) { return m.by[sha].some(function (f) { return f.book === first; }); }).length;
          return { name: n, want: want, mine: mine };
        }).filter(function (j) { return j.want.length >= PACK_WANT || j.name === 'navs.json' && j.want.length; });
        jobs.sort(function (x, y) { return (y.name === 'navs.json') - (x.name === 'navs.json') || y.mine - x.mine || y.want.length - x.want.length; });
        function lane() {
          if (!jobs.length) return Promise.resolve(true);
          if (!go()) return Promise.resolve(false);
          var j = jobs.shift();
          return api('/git/blobs/' + p.files[j.name], true).then(function (text) {
            var body = JSON.parse(text), list = [];
            j.want.forEach(function (sha) { if (typeof body[sha] === 'string') m.by[sha].forEach(function (f) { list.push({ book: f.book, name: f.name, sha: sha, text: body[sha] }); }); });
            body = null;
            return kept.putMany(list);
          }).then(function (ok) { return ok ? lane() : false; }, function (err) { note('pack ' + j.name, err); return false; });
        }
        return Promise.all([lane(), lane()]).then(function (r) { return r.every(Boolean); });
      });
    });
  }
  function fetching() { return !document.hidden && !offline && remaining > KEEP_FREE; }
  // The menus of every book, for the books menu: from the packs when several are not kept, before they are asked one by
  // one. Also while little of the allowance is left (under KEEP_FREE): the menus are read in any case, and their pack
  // is one request where they are one a book.
  function menusFirst(book) {
    if (offline || !shelfNow || !shelfNow.files) return Promise.resolve();
    return fromPacks('navs', book, function () { return !offline; }).catch(function (err) { note('menus from the packs', err); });
  }

  var READ_AHEAD_MAX = 400, KEEP_FREE = 2500, readAhead = false;
  function readAll(first) {
    if (readAhead || offline || !shelfNow || !shelfNow.files) return;
    readAhead = true;
    var all = shelfNow.files, order = [first].concat(shelfNow.books.filter(function (b) { return b !== first; })), asked = 0;
    try { if (navigator.storage && navigator.storage.persist && !/Firefox\//.test(navigator.userAgent)) navigator.storage.persist(); } catch (e) { note('storage.persist', e); }
    function go() { return fetching() && asked < READ_AHEAD_MAX; }
    fromPacks('all', first, fetching).catch(function (err) { note('read-ahead from the packs', err); }).then(function () { return order.reduce(function (p, book) {
      return p.then(function (on) {
        if (!on || !go()) return false;
        return kept.has(book).then(function (have) {
          var files = all[book] || {}, todo = Object.keys(files).filter(function (n) { return /\.(md|html|json)$/.test(n) && have[n] !== files[n]; });
          function lane() {
            if (!todo.length) return Promise.resolve(true);
            if (!go()) return Promise.resolve(false);
            var n = todo.shift(), sha = files[n];
            asked++;
            // Not through blob(): nothing of it stays in this visit's memory, only in the kept copy.
            return api('/git/blobs/' + sha, true).then(function (text) { return kept.put(book, n, sha, text); }).then(function (ok) { return ok ? lane() : false; }, function (err) { note('read-ahead ' + book + '/' + n, err); return false; });
          }
          return Promise.all([lane(), lane(), lane()]).then(function (r) { return r.every(Boolean); });
        });
      });
    }, Promise.resolve(true)); }).catch(function (err) { note('read-ahead', err); });   // the rest read when opened
  }

  function signedIn(on) {
    $('signin').hidden = on;
    $('layout').hidden = !on;
    $('signout').hidden = !on;
  }

  function signIn(message) {
    shownPage = null;
    signedIn(false);
    $('menu-toggle').hidden = true;
    $('books').hidden = true;
    $('repo').value = store.get('bb-repo') || '';
    $('signin-error').textContent = message || '';
    $('signin-error').hidden = !message;
    show();
  }

  function fail(id, err) {
    if (id !== current) return;
    note('shown on the page', err);
    shownPage = null;
    if (err instanceof SignInError) return signIn(err.message);
    $('main').innerHTML = '<p class="note">' + esc(err.message || err) + '</p>';
    // No book's contents beside the error; the books menu stays, as the way to a book that opens.
    shown = null;
    $('book-title').textContent = 'Books';
    $('books').hidden = false;
    signedIn(true);
    $('side').hidden = true;
    $('menu-toggle').hidden = true;
    document.title = 'Books';
    show();
  }

  // #/ opens a book: the one last read in this browser, else the first.
  function openDefault(id) {
    return shelfList().then(function (list) {
      if (id !== current) return;
      if (!list.length) throw new Error('There are no books yet.');
      var last = store.get('bb-last');
      location.replace(href(list.indexOf(last) >= 0 ? last : list[0]));
    });
  }

  // The book's name opens a menu of every book, listed by title, the open one on a pale grey row.
  // The titles are kept in the browser (bb-titles) and read again quietly once per visit after the first page is
  // shown, so the menu opens at once with what is kept and changes only if a book was added, renamed or removed.
  var titlesRead = null;  // this visit's reading of the titles, started once
  var titlesDone = false; // and finished
  function keptTitles() { try { return JSON.parse(store.get('bb-titles')) || {}; } catch (e) { note('kept titles unreadable', e); return {}; } }
  function menuHtml() {
    var titles = keptTitles(), html = '';
    Object.keys(titles).sort(function (x, y) { return titles[x].localeCompare(titles[y]); }).forEach(function (b) { html += '<a href="' + href(b) + '"' + (b === shown ? ' class="open"' : '') + '>' + esc(titles[b]) + '</a>'; });
    return html || (titlesDone ? '<span>No books yet</span>' : '<span>Reading the books</span>');
  }
  function readTitles() {
    if (titlesRead) return titlesRead;
    return (titlesRead = shelfList().then(function (list) {
      return Promise.all(list.map(function (b) { return nav(b).catch(function (err) { note('menu of ' + b, err); return null; }); })).then(function (navList) {
        var titles = {};
        list.forEach(function (b, i) { if (navList[i]) titles[b] = navList[i].title; });
        titlesDone = true;
        if (offline) return;   // some books may not be kept: the menu keeps the titles it has
        var text = JSON.stringify(titles);
        if (text !== store.get('bb-titles')) store.set('bb-titles', text);
        if (!$('books-menu').hidden) $('books-menu').innerHTML = menuHtml();
      });
    }).catch(function (err) { note('books menu', err); titlesRead = null; }));
  }

  // Headings get the ids GitHub gives them, so links to a section of a page (#a-heading) find it.
  // Duplicates as github-slugger numbers them: a, a-1, a-2, never an id already given.
  function headingIds() {
    var hs = $('main').querySelectorAll('h1, h2, h3, h4, h5, h6'), seen = {};
    hs.forEach(function (h) { if (h.id) seen[h.id] = 1; });
    hs.forEach(function (h) {
      if (h.id) return;
      var base = h.textContent.replace(/\s+/g, ' ').trim().toLowerCase().replace(/[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu, '').replace(/ /g, '-');
      var slug = base, n = 0;
      while (seen[slug]) slug = base + '-' + (++n);
      seen[slug] = 1;
      h.id = slug;
    });
  }

  // A page's own scripts (an HTML page that draws its figure) run once it is in place.
  // An inline classic script runs in its own function, so a page opened again does not redeclare its names; a data
  // block (type application/json, ...) is left as it is.
  function runScripts() {
    $('main').querySelectorAll('script').forEach(function (old) {
      var type = (old.getAttribute('type') || '').trim().toLowerCase();
      if (type && type !== 'module' && !/^(text|application)\/(java|ecma)script$/.test(type)) return;
      var s = document.createElement('script');
      Array.prototype.forEach.call(old.attributes, function (a) { s.setAttribute(a.name, a.value); });
      s.textContent = old.src || type === 'module' ? old.textContent : '(function () {\n' + old.textContent + '\n})();';
      old.replaceWith(s);
    });
  }

  function scrollToHeading(anchor) {
    var main = $('main'), el = null;
    if (anchor) {
      try {
        el = main.querySelector('[id="' + CSS.escape(anchor) + '"]') || main.querySelector('[id="' + CSS.escape(anchor.toLowerCase()) + '"]');
      } catch (e) { note('heading ' + anchor, e); el = null; }
    }
    if (el) el.scrollIntoView(); else window.scrollTo(0, 0);
  }

  function closeBooks() { $('books-menu').hidden = true; $('book-title').setAttribute('aria-expanded', 'false'); }

  // The book's contents: each section as a heading with its entries set in under it, a page or a section of its own
  // (as deep as nav.json goes); a section of one page with the page's own title is the page's line alone
  // (Architecture), so a heading never sits over a single line repeating it.
  // The page shown has the class here (its look in book.css).
  function contents(book, n, name) {
    function entries(list) {
      return list.map(function (e) {
        if (!e.section) return '<a href="' + href(book, e.page) + '"' + (e.page === name ? ' class="here" aria-current="page"' : '') + '>' + esc(e.title) + '</a>';
        var inner = entries(e.pages || []);
        if (!inner) return '';
        if (e.pages.length === 1 && !e.pages[0].section && e.pages[0].title === e.section) return '<div class="part">' + inner + '</div>';
        return '<div class="part"><div class="part-name">' + esc(e.section) + '</div><div class="part-pages">' + inner + '</div></div>';
      }).join('');
    }
    return entries(n.sections);
  }

  // The page shown kept in sight in a long side menu: scrolled into it only when it is outside.
  function hereInView() {
    var side = $('side'), a = side.querySelector('a.here');
    if (!a || side.hidden) return;
    var box = side.getBoundingClientRect(), r = a.getBoundingClientRect();
    var top = Math.max(box.top, 0), bottom = Math.min(box.bottom, window.innerHeight);
    if (r.top < top || r.bottom > bottom) side.scrollTop += r.top - (top + bottom) / 2 + r.height / 2;   // to the middle of what is seen
  }

  // Every page of a book in the order of its contents.
  function pagesOf(n) {
    var out = [];
    (function walk(list) { list.forEach(function (e) { if (e.section) walk(e.pages || []); else out.push(e); }); })(n.sections);
    return out;
  }

  var shownPage = null;   // book/page shown, so a link to another heading of it only scrolls
  var shownBy = 0;        // the route that showed it

  function page(id, book, name, anchor) {
    if (shownPage === book + '/' + name && name) { shownBy = id; scrollToHeading(anchor); return Promise.resolve(); }
    return nav(book).then(function (n) {
      var first = pagesOf(n)[0];
      name = name || (first && first.page) || 'index';
      var files = listings[book];
      var file = files[name + '.md'] ? name + '.md' : files[name + '.html'] ? name + '.html' : null;
      if (!file) throw new Error('There is no page "' + name + '" in this book.');
      return blob(book, files[file], file).catch(function (err) {
        if (err instanceof SignInError || !err.why) throw err;
        throw new Error('This page is not kept in this browser yet, and it cannot be read now: ' + err.why + '.');
      }).then(function (text) {
        if (id !== current) return;
        $('side').innerHTML = contents(book, n, name);
        $('main').innerHTML = file.slice(-3) === '.md' ? marked.parse(text) : text;
        var at = keptAt[book + ':' + files[file]];
        if (offline && at) {
          var line = document.createElement('p');
          line.className = 'kept-note';
          line.textContent = 'Shown from the copy kept in this browser on ' + new Date(at).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) + ': ' + offline.why + '.';
          $('main').insertBefore(line, $('main').firstChild);
        }
        headingIds();
        shownPage = book + '/' + name;
        shownBy = id;
        $('book-title').textContent = n.title;
        $('books').hidden = false;
        shown = book;
        store.set('bb-last', book);
        signedIn(true);
        var count = pagesOf(n).length;
        $('side').hidden = count < 2;
        $('menu-toggle').hidden = count < 2;
        if (window.matchMedia('(max-width: 760px)').matches) $('side').classList.add('closed');
        var h1 = $('main').querySelector('h1');
        document.title = h1 && h1.textContent !== n.title ? h1.textContent + ' · ' + n.title : n.title;
        runScripts();   // with the page in view, so a script can measure
        scrollToHeading(anchor);
        hereInView();
        show();
        menusFirst(book).then(readTitles).then(function () { readAll(book); });
      });
    });
  }

  function route() {
    var id = ++current, parts, anchor;
    closeBooks();
    if (!store.get('bb-repo') || !store.get('bb-token')) { clearKept(); return signIn(''); }
    if (offline && Date.now() > offline.retry) forget();   // GitHub asked again, at most once a minute
    rateLimit();
    try {
      var hash = location.hash.replace(/^#\/?/, ''), at = hash.indexOf('#');
      if (at >= 0) { anchor = decodeURIComponent(hash.slice(at + 1)); hash = hash.slice(0, at); }
      parts = hash.split('/').filter(Boolean).map(decodeURIComponent);
    } catch (e) {
      return fail(id, new Error('This address cannot be read.'));
    }
    (parts.length ? page(id, parts[0], parts[1], anchor) : openDefault(id)).catch(function (err) { fail(id, err); });
  }

  // The side menu's width, as the viewer's list: dragged by the gap after it to any width up to 600 px, out of sight
  // under 60 px (the gap stays at the page's edge and a click on it brings the menu back), a double click gives the
  // usual width back; kept in the browser (bb-side-w, 0 when out of sight).
  function splitter() {
    var side = $('side'), split = $('split'), layout = $('layout'), drag = null, USUAL = 240, last = USUAL;
    split.title = 'Drag to change the width of the menu; double-click for the usual width';
    function setW(w, save) {
      w = Math.round(Math.max(0, Math.min(600, w)));
      var shut = w < 60;
      if (shut) w = 0; else last = w;
      layout.classList.toggle('side-shut', shut);
      if (w === USUAL) document.documentElement.style.removeProperty('--side-w');
      else document.documentElement.style.setProperty('--side-w', w + 'px');
      if (save) { if (w === USUAL) store.del('bb-side-w'); else store.set('bb-side-w', String(w)); }
    }
    var kept = parseFloat(store.get('bb-side-w'));
    if (kept >= 0) setW(kept, false);
    split.addEventListener('pointerdown', function (e) {
      if (e.button !== 0) return;
      e.preventDefault();
      split.setPointerCapture(e.pointerId);
      var shut = layout.classList.contains('side-shut');
      drag = { x: e.clientX, w: shut ? 0 : side.getBoundingClientRect().width, moved: false };
      document.body.classList.add('splitting');
    });
    split.addEventListener('pointermove', function (e) {
      if (!drag) return;
      if (Math.abs(e.clientX - drag.x) > 3) drag.moved = true;
      if (drag.moved) setW(drag.w + e.clientX - drag.x, false);
    });
    function end() {
      if (!drag) return;
      var d = drag;
      drag = null;
      document.body.classList.remove('splitting');
      if (!d.moved && layout.classList.contains('side-shut')) setW(last, true);
      else setW(layout.classList.contains('side-shut') ? 0 : side.getBoundingClientRect().width, true);
    }
    split.addEventListener('pointerup', end);
    split.addEventListener('pointercancel', end);
    split.addEventListener('dblclick', function () { setW(USUAL, true); });
  }

  function start() {
    clearPages();   // the localStorage copies of before 2026-12-28; the pages are kept in IndexedDB now
    $('signin').addEventListener('submit', function (e) {
      e.preventDefault();
      store.set('bb-repo', $('repo').value.trim().replace(/^https:\/\/github\.com\//, '').replace(/\/+$/, ''));
      store.set('bb-token', $('token').value.trim());
      $('token').value = '';
      forget();
      route();
    });
    $('signout').addEventListener('click', function () {
      store.del('bb-token');
      clearKept();
      forget();
      current++;
      signIn('');
    });
    $('book-title').addEventListener('click', function (e) {
      e.stopPropagation();
      var open = $('books-menu').hidden;
      if (open) {
        $('books-menu').innerHTML = menuHtml();
        readTitles();
      }
      $('books-menu').hidden = !open;
      $('book-title').setAttribute('aria-expanded', String(open));
    });
    document.addEventListener('click', function (e) { if (!e.target.closest('#books-menu')) closeBooks(); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeBooks(); });
    // Left and right arrows step to the previous or next page of the book, in the order of its contents, as the arrows
    // step through the viewer's map list; wraps around. Up and down still scroll the page. The address is replaced, so
    // stepping does not fill the browser history. Not while typing in a field or with a modifier key.
    document.addEventListener('keydown', function (e) {
      var dir = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
      if (!dir || e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      if (e.target.closest && e.target.closest('input, select, textarea, [contenteditable]')) return;
      if (!shownPage || !$('signin').hidden) return;
      var cut = shownPage.indexOf('/'), book = shownPage.slice(0, cut), name = shownPage.slice(cut + 1);
      if (!navs[book]) return;
      var list = pagesOf(navs[book]), n = list.length;
      if (n < 2) return;
      var i = list.findIndex(function (p) { return p.page === name; });
      var next = list[i < 0 ? (dir > 0 ? 0 : n - 1) : (i + dir + n) % n];
      e.preventDefault();
      closeBooks();
      location.replace('#/' + encodeURIComponent(book) + '/' + encodeURIComponent(next.page));
    });
    splitter();
    $('menu-toggle').addEventListener('click', function () { $('side').classList.toggle('closed'); });
    // A link to a heading of the page shown (#a-heading) scrolls there; the address keeps the page.
    $('main').addEventListener('click', function (e) {
      if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || e.button !== 0) return;
      var a = e.target.closest('a'), XLINK = 'http://www.w3.org/1999/xlink';
      var h = a && (a.getAttribute('href') || a.getAttributeNS(XLINK, 'href') || '');
      if (!h || h.charAt(0) !== '#' || h.charAt(1) === '/') return;
      e.preventDefault();
      var anchor;
      try { anchor = decodeURIComponent(h.slice(1)); } catch (err) { note('link ' + h, err); anchor = h.slice(1); }
      if (shownPage && shownBy === current) history.replaceState(null, '', '#/' + shownPage.split('/').map(encodeURIComponent).join('/') + '#' + encodeURIComponent(anchor));
      scrollToHeading(anchor);
    });
    $('side').addEventListener('click', function (e) {
      if (e.target.closest('a') && window.matchMedia('(max-width: 760px)').matches) $('side').classList.add('closed');
    });
    window.addEventListener('hashchange', route);
    route();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
