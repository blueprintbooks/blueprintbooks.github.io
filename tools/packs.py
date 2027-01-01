#!/usr/bin/env python3
"""Packs: the books' pages gathered into a few large files, so a browser with nothing kept reads every page in a
handful of requests to GitHub's API, not one request a page.

    python3 tools/packs.py <clone of the books' repository, at the commit to pack> <out folder>

Writes into <out folder>:
  navs.json             every book's nav.json (the menus), read first
  p<i>-of-<k>.json      the other pages (.md, .html, .json one folder deep), each page in the pack its path hashes to,
                        so a page's pack stays the same while the number of packs does (k grows with the books, one
                        pack for about every PACK_MB)
  index.json            {"from": <commit>, "packs": {<pack>: [<git blob sha>, ...]}}

A pack is a JSON object {<git blob sha>: <text>}. The reader keeps pages by their git blob sha, so a pack built from an
older commit is still good for every page that has not changed since; the pages changed after it are read one by one.
A page that is not UTF-8 text is left out (read one by one). Top-level folders starting with a dot are not books.
The same input gives the same files, byte for byte, so an unchanged pack keeps its sha.
"""
import hashlib, json, math, os, subprocess, sys

PACK_MB = 24
TEXT = ('.md', '.html', '.json')


def git(repo, *args, data=None):
    return subprocess.run(['git', '-C', repo, *args], input=data, capture_output=True, check=True).stdout


def pages(repo):
    out = []
    # No -l (sizes): in a partial clone it would fetch every file of the repository, pictures included.
    for line in git(repo, 'ls-tree', '-r', '-z', 'HEAD').split(b'\0'):
        if not line:
            continue
        meta, path = line.split(b'\t', 1)
        mode, typ, sha = meta.split()
        path = path.decode()
        parts = path.split('/')
        if typ != b'blob' or len(parts) != 2 or parts[0].startswith('.') or not path.endswith(TEXT):
            continue
        out.append((path, sha.decode()))
    return sorted(out)


def texts(repo, shas):
    """sha -> text, read in one git cat-file --batch."""
    raw = git(repo, 'cat-file', '--batch', data=('\n'.join(shas) + '\n').encode())
    got, i = {}, 0
    while i < len(raw):
        nl = raw.index(b'\n', i)
        head = raw[i:nl].split()
        sha, size = head[0].decode(), int(head[2])
        body = raw[nl + 1:nl + 1 + size]
        i = nl + 1 + size + 1
        try:
            got[sha] = body.decode('utf-8')
        except UnicodeDecodeError:
            pass
    return got


def build(repo, out):
    os.makedirs(out, exist_ok=True)
    head = git(repo, 'rev-parse', 'HEAD').decode().strip()
    files = pages(repo)
    text = texts(repo, sorted({s for _, s in files}))
    navs = [f for f in files if f[0].endswith('/nav.json')]
    rest = [f for f in files if not f[0].endswith('/nav.json')]
    k = max(1, math.ceil(sum(len(text.get(s, '').encode()) for _, s in rest) / (PACK_MB * 1e6)))
    groups = {'navs.json': navs}
    for f in rest:
        n = int(hashlib.sha1(f[0].encode()).hexdigest()[:8], 16) % k
        groups.setdefault('p%d-of-%d.json' % (n + 1, k), []).append(f)
    index = {'from': head, 'packs': {}}
    for name in sorted(groups):
        body = {}
        for _, sha in groups[name]:
            if sha in text:
                body[sha] = text[sha]
        index['packs'][name] = sorted(body)
        with open(os.path.join(out, name), 'w', encoding='utf-8') as fh:
            json.dump(body, fh, ensure_ascii=False, sort_keys=True, separators=(',', ':'))
    with open(os.path.join(out, 'index.json'), 'w', encoding='utf-8') as fh:
        json.dump(index, fh, sort_keys=True, separators=(',', ':'))
    for name in sorted(os.listdir(out)):
        if name != 'index.json' and name not in groups:
            os.remove(os.path.join(out, name))   # a pack of an earlier number of packs
    sizes = {n: os.path.getsize(os.path.join(out, n)) for n in groups}
    print('%d pages in %d packs from %s, the largest %.1f MB' % (sum(len(v) for v in index['packs'].values()), len(groups), head[:12], max(sizes.values()) / 1e6))


if __name__ == '__main__':
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    build(sys.argv[1], sys.argv[2])
