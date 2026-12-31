#!/bin/sh
# Release check, run before every push to main (a session's pre-push hook runs it when it is present):
#  1. the failure handlers check (tests/handlers.js), a second;
#  2. the read-count test (tests/reads.js) on this folder's page, served here, signed in with the real books: a first
#     visit in an empty browser, a reload, ten pages and the index, about 1,300 requests to GitHub and 4 minutes.
#     The books' repository is the organisation's data repository (<org>/<org>-data); the token is BB_TOKEN, else the
#     one gh uses. Skipped with BB_READS=0, or when no browser can be started (said, not silent).
set -e
cd "$(dirname "$0")/.."
node tests/handlers.js
[ "${BB_READS:-1}" = 0 ] && { echo "read-count test skipped (BB_READS=0)"; exit 0; }
org=$(git remote get-url origin | sed -E 's#.*[:/]([^/]+)/[^/]+(\.git)?$#\1#')
BB_REPO=${BB_REPO:-$org/$org-data}
BB_TOKEN=${BB_TOKEN:-$(gh auth token 2>/dev/null || true)}
if [ -z "$BB_TOKEN" ]; then echo "read-count test not run: no token (BB_TOKEN)"; exit 1; fi
if ! node -e "require('playwright')" 2>/dev/null; then echo "read-count test not run: playwright is not installed here"; exit 1; fi
BB_REPO=$BB_REPO BB_TOKEN=$BB_TOKEN node tests/reads.js --local
