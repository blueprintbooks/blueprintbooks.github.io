// Blueprint books: reads its books from a private repository with the visitor's read-only token, in the browser.
// The repository's top-level folders are the books; each holds nav.json (title and menu) and its pages (.md or .html).
// Addresses: #/<book> its first page, #/<book>/<page> a page; #/ opens the book last read in this browser, else
// the first. The top bar holds the book's name (its menu lists every book); #/<book>/<page>#<heading> opens a
// page at a heading (headings get GitHub's ids), and a link #<heading> in a page goes to that heading of the page
// shown. The side menu is the book's contents, as a book's: every section of nav.json with its pages, always whole;
// an entry in a section's pages is a page ({page, title}) or a section of its own ({section, pages}), so a book has
// up to three layers (part, chapter, page); a section of one page named as the page is that page's line alone. A file
// is fetched by its git blob sha and kept in localStorage as bb:<book>:<sha>, so it is downloaded once until it
// changes; keys of a book no longer in its listing are dropped, and sign-out drops them all.
(function () {
  'use strict';
  var API = 'https://api.github.com/repos/';
  var $ = function (id) { return document.getElementById(id); };
  var store = {
    get: function (k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set: function (k, v) {
      try { localStorage.setItem(k, v); return true; } catch (e) {
        if (k.slice(0, 3) === 'bb:') return false;  // a page not kept: read again next time
        try { clearPages(); localStorage.setItem(k, v); return true; } catch (e2) { return false; }
      }
    },
    del: function (k) { try { localStorage.removeItem(k); } catch (e) { /* nothing kept */ } },
    keys: function () { try { return Object.keys(localStorage); } catch (e) { return []; } }
  };
  var books = null;   // the repository's books, read once per visit (also checks repository and token)
  var listings = {};  // book -> {file name: sha}, read once per visit
  var navs = {};      // book -> nav.json
  var current = 0;    // the route being shown; an older one that finishes late is dropped
  var shown = null;   // the book shown, marked in the books menu (null on an error: none marked)

  function clearPages() { store.keys().forEach(function (k) { if (k.slice(0, 3) === 'bb:') store.del(k); }); }
  function forget() { books = null; listings = {}; navs = {}; shelf = null; shelfNow = null; texts = {}; prefetched = {}; shownPage = null; titlesRead = null; titlesDone = false; }
  function show() { document.documentElement.classList.remove('hold'); }
  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function href(book, page) { return esc('#/' + encodeURIComponent(book) + (page ? '/' + encodeURIComponent(page) : '')); }

  function SignInError(message) { this.message = message; }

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
    return new Error('GitHub\'s hourly allowance for this token is spent (it is shared by every page that reads with your tokens). Books open again at ' + untilText() + '.');
  }
  function api(path, raw, etag) {
    var repo = store.get('bb-repo'), token = store.get('bb-token');
    if (!repo || !token) return Promise.reject(new SignInError(''));
    if (Date.now() < waitUntil) return Promise.reject(limitError());
    var headers = { Authorization: 'Bearer ' + token, Accept: raw ? 'application/vnd.github.raw' : 'application/vnd.github+json' };
    if (etag) headers['If-None-Match'] = etag;
    return fetch(API + repo + path, { headers: headers, cache: 'no-store' }).catch(function () {
      throw new Error('GitHub could not be reached. Check the connection and reload.');
    }).then(function (r) {
      if (r.status === 304) return null;   // not changed since etag: the caller keeps what it has
      if (r.status === 401) throw new SignInError('The token was not accepted.');
      var spent = r.headers.get('x-ratelimit-remaining') === '0', after = parseInt(r.headers.get('retry-after'), 10);
      if ((r.status === 403 || r.status === 429) && (spent || after > 0)) {
        var reset = parseInt(r.headers.get('x-ratelimit-reset'), 10);
        waitUntil = spent && reset > 0 ? reset * 1000 : Date.now() + (after > 0 ? after : 60) * 1000;
        throw limitError();
      }
      if ((r.status === 403 || r.status === 404) && (path === '/contents/' || path.indexOf('/git/trees/') === 0)) throw new SignInError('The repository was not found, or the token cannot read it.');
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
    var kept = null;
    try { kept = JSON.parse(store.get('bb-tree')); } catch (e) { kept = null; }
    if (kept && kept.repo !== store.get('bb-repo')) kept = null;
    var ask = function (tag) { return api('/git/trees/HEAD?recursive=1', false, tag); };
    return (shelf = ask(kept && kept.etag || '').catch(function (err) {
      if (err instanceof SignInError || /allowance/.test(err.message) || !kept) throw err;
      return ask('');   // the conditional request refused on its way (not by GitHub): asked plainly
    }).then(function (d) {
      if (d === null) return (shelfNow = kept);
      if (!d.body || !Array.isArray(d.body.tree) || d.body.truncated) return null;
      var files = {}, sizes = {};
      d.body.tree.forEach(function (e) {
        var parts = e.path.split('/');
        if (e.type === 'tree' && parts.length === 1) { files[e.path] = files[e.path] || {}; sizes[e.path] = sizes[e.path] || {}; }
        else if (e.type === 'blob' && parts.length === 2) {
          (files[parts[0]] = files[parts[0]] || {})[parts[1]] = e.sha;
          (sizes[parts[0]] = sizes[parts[0]] || {})[parts[1]] = e.size;
        }
      });
      var got = { repo: store.get('bb-repo'), etag: d.etag, books: Object.keys(files).sort(), files: files, sizes: sizes };
      if (d.etag) store.set('bb-tree', JSON.stringify(got));
      return (shelfNow = got);
    }).catch(function (err) { shelf = null; throw err; }));
  }

  function shelfList() {
    if (books) return Promise.resolve(books);
    return readShelf().then(function (t) {
      if (t) return (books = t.books);
      return api('/contents/').then(function (items) {
        return (books = items.filter(function (it) { return it.type === 'dir'; }).map(function (it) { return it.name; }));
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
      var keep = {}, prefix = 'bb:' + book + ':';
      Object.keys(map).forEach(function (n) { keep[prefix + map[n]] = 1; });
      store.keys().forEach(function (k) { if (k.indexOf(prefix) === 0 && !keep[k]) store.del(k); });
      return (listings[book] = map);
    });
  }

  // A file by its sha: from this visit's memory, else the browser's store, else GitHub once. A page too large for the
  // store (the browser keeps about 5 MB in all) is still read only once a visit.
  var texts = {};   // sha -> promise of its text, this visit
  function blob(book, sha) {
    if (texts[sha]) return texts[sha];
    var key = 'bb:' + book + ':' + sha, kept = store.get(key);
    if (kept !== null) return (texts[sha] = Promise.resolve(kept));
    return (texts[sha] = api('/git/blobs/' + sha, true).then(function (text) { store.set(key, text); return text; }, function (err) { delete texts[sha]; throw err; }));
  }

  function nav(book) {
    if (navs[book]) return Promise.resolve(navs[book]);
    return listing(book).then(function (files) {
      if (!files['nav.json']) throw new Error('This book has no menu.');
      return blob(book, files['nav.json']);
    }).then(function (text) { return (navs[book] = JSON.parse(text)); });
  }

  // A book's pages downloaded quietly once its first page is shown, so the next pages open at once: once a visit, only
  // pages small enough to keep (PREFETCH_MAX), and stopped as soon as the browser's store is full, a read fails or the
  // tab is hidden. (Until 2026-12-28 every file of the book was read again at every page shown when the book was larger
  // than the store: the viewer book, 295 files and 86 MB, cost about 300 of GitHub's 5,000 requests an hour a page.)
  var PREFETCH_MAX = 150000, prefetched = {};
  function prefetch(book) {
    if (prefetched[book]) return;
    prefetched[book] = true;
    var files = listings[book] || {}, sizes = sizesOf(book);
    Object.keys(files).reduce(function (p, name) {
      return p.then(function (go) {
        if (!go || document.hidden) return false;
        var key = 'bb:' + book + ':' + files[name];
        if (store.get(key) !== null) return true;
        if (!/\.(md|html|json)$/.test(name) || !(sizes[name] <= PREFETCH_MAX)) return true;
        return blob(book, files[name]).then(function () { return store.get(key) !== null; });   // not kept: the store is full, so no more
      });
    }, Promise.resolve(true)).catch(function () { /* fetched when opened */ });
  }
  function sizesOf(book) { return (shelfNow && shelfNow.sizes && shelfNow.sizes[book]) || {}; }   // name -> bytes (none without the tree: nothing read ahead)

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
  function keptTitles() { try { return JSON.parse(store.get('bb-titles')) || {}; } catch (e) { return {}; } }
  function menuHtml() {
    var titles = keptTitles(), html = '';
    Object.keys(titles).sort(function (x, y) { return titles[x].localeCompare(titles[y]); }).forEach(function (b) { html += '<a href="' + href(b) + '"' + (b === shown ? ' class="open"' : '') + '>' + esc(titles[b]) + '</a>'; });
    return html || (titlesDone ? '<span>No books yet</span>' : '<span>Reading the books</span>');
  }
  function readTitles() {
    if (titlesRead) return titlesRead;
    return (titlesRead = shelfList().then(function (list) {
      return Promise.all(list.map(function (b) { return nav(b).catch(function () { return null; }); })).then(function (navList) {
        var titles = {};
        list.forEach(function (b, i) { if (navList[i]) titles[b] = navList[i].title; });
        titlesDone = true;
        var text = JSON.stringify(titles);
        if (text !== store.get('bb-titles')) store.set('bb-titles', text);
        if (!$('books-menu').hidden) $('books-menu').innerHTML = menuHtml();
      });
    }).catch(function () { titlesRead = null; }));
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
      } catch (e) { el = null; }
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
      return blob(book, files[file]).then(function (text) {
        if (id !== current) return;
        $('side').innerHTML = contents(book, n, name);
        $('main').innerHTML = file.slice(-3) === '.md' ? marked.parse(text) : text;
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
        readTitles().then(function () { prefetch(book); });
      });
    });
  }

  function route() {
    var id = ++current, parts, anchor;
    closeBooks();
    if (!store.get('bb-repo') || !store.get('bb-token')) return signIn('');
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
      clearPages();
      store.del('bb-titles');
      store.del('bb-tree');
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
      try { anchor = decodeURIComponent(h.slice(1)); } catch (err) { anchor = h.slice(1); }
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
