#!/bin/sh
# Release check, run before every push to main (a session's pre-push hook runs it when it is present):
#  1. the failure handlers check (tests/handlers.js), a second;
#  2. the read-count test (tests/reads.js) on this folder's page, served here, with GitHub played from a clone of the
#     books' repository (the organisation's data repository, <org>/<org>-data, beside this folder, or BB_DATA): a first
#     visit in an empty browser, a reload, ten pages and the index, about 4 minutes and no request to GitHub. The clone
#     is used as it is; bring it up to date (git pull in it) only when the test should see newer books.
#     Skipped with BB_READS=0.
#  3. the read-count test again with 1,200 of the hour left, about a minute.
set -e
cd "$(dirname "$0")/.."
node tests/handlers.js
[ "${BB_READS:-1}" = 0 ] && { echo "read-count test skipped (BB_READS=0)"; exit 0; }
org=$(git remote get-url origin | sed -E 's#.*[:/]([^/]+)/[^/]+(\.git)?$#\1#')
BB_DATA=${BB_DATA:-$(cd .. && pwd)/$org-data}
if [ ! -d "$BB_DATA/.git" ]; then echo "read-count test not run: no clone of the books at $BB_DATA (BB_DATA)"; exit 1; fi
if ! node -e "require('playwright')" 2>/dev/null; then echo "read-count test not run: playwright is not installed here"; exit 1; fi
node tests/reads.js --local --data "$BB_DATA"
# 3. the same with little of the hour left (1,200): nothing read ahead, the menus from their pack, about 6 requests.
BB_LEFT=1200 node tests/reads.js --local --data "$BB_DATA"
