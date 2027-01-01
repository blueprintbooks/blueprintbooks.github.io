# Blueprint books

A closed reading site for the internal documentation of a set of tools: how each is built, its earlier versions and
its guide. Each tool is one book. The page holds no content: it reads the books from a private repository in the
browser with a read-only GitHub token, which the visitor types once (a password manager can fill both fields).

- `index.html`, `book.css`, `book.js`: the page. Addresses: `#/<book>` its first page,
  `#/<book>/<page>` a page; `#/` opens the book last read in this browser, else the first. The top bar holds the
  book's name (a menu of every book, the open one on a pale grey row); the side menu is the book's contents, every
  section of its `nav.json` with its pages, each title on one line, the page shown filled in blue and kept in sight; the left and right arrow keys step to the previous or next page, wrapping around (its width dragged by the gap after it, as the viewer's list: out of sight
  under 60 px, a click on the gap brings it back, a double click the usual width), where an entry may be a section of its own (up to three layers: part, chapter, page; a section of one
  page named as the page shows as that page alone). `#/<book>/<page>#<heading>` opens a page at a heading (GitHub's heading ids), a link
  `#<heading>` in a page scrolls to it, and an HTML page's own scripts run (a figure drawn by the page). Every book's pages are read ahead quietly and kept in the browser (IndexedDB, about 270 MB for all books), across visits and reloads. When many are not kept (a first visit, a new browser: 20 or more, and a pack only when it holds 20 of them), they are read from the packs: the books' repository keeps, on its branch `packs`, every page gathered into about a dozen files (`tools/packs.py`, run every three hours by that repository's workflow), so a first visit reads about 20 requests where it read one a page; pages changed after the packs were built, and all pages when the branch is missing, are read one by one. After that only the pages changed since are read. The top bar shows GitHub's allowance left for the token's owner ("1,200 of 5,000 left, back at 14:01") only when fewer than 1,500 of the hour are left; on hover, what the page asked this visit by kind, also in `window.bbReads`. When GitHub cannot be asked (its hourly allowance spent, no connection, the token not accepted), the pages are shown from the kept copy, with one line over the page saying so and when it was kept. Sign-out, or a visit with no token, clears it.
- `tools/packs.py`: builds the packs from a clone of the books (its docstring gives the format).
- `marked.min.js`: marked 12.0.2 (MIT licence), turns the Markdown pages into HTML.
- `tests/`: the release check, run before every push to main (`.githooks/pre-push` calls `tests/release-check.sh`).
  `handlers.js` refuses a failure handler that swallows a failure in silence: each one passes it on, shows it, or notes
  it with `note()` in `window.bbFailures`, where a test reads it. `reads.js` plays the page in a browser, signed in with
  a real token and the real books, and counts the requests to GitHub's API (the token owner's hourly allowance): a first
  visit, a reload, ten pages and the index, each against its limit, with GitHub played from a clone of the books (no
  request reaches GitHub; `--live` asks the real one); `--fill` reloads until every page is kept and then
  checks that a reload costs nothing GitHub counts. The release check also plays a first visit with 1,200 of the hour left (`BB_LEFT=1200`), which must cost no more than 10. After the fill it changes one page upstream: the reload must read the listing and that page only, never a pack.

The token is kept in the browser's storage for this origin, which every Pages site of the organisation shares
(`https://blueprintbooks.github.io/<repository>/`). So the organisation has no other Pages site.
