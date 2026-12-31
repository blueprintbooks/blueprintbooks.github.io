// Failure handlers check, run before every release: every place the page's own code catches a failure (catch blocks,
// .catch callbacks, the second callback of .then, onerror, onabort and onblocked handlers) either passes the failure on
// (throw), shows it (fail) or notes it with note(), where a test can read it (window.bbFailures). A handler that
// swallows a failure in silence is refused, an empty one above all: a refused store or request then looks like success.
//   node tests/handlers.js [file ...]   (default: the page's own scripts; marked.min.js is a library and not checked)
'use strict';
const fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..');
const files = process.argv.slice(2).length ? process.argv.slice(2) : fs.readdirSync(root).filter(f => /\.js$/.test(f) && !/\.min\.js$/.test(f)).map(f => path.join(root, f));

// The code with strings, template text, regular expressions and comments blanked (same length, lines kept), so braces
// and words inside them are not read as code.
function blank(src) {
  let out = '', i = 0, prev = '';
  const sp = s => s.replace(/[^\n]/g, ' ');
  while (i < src.length) {
    const c = src[i], d = src[i + 1];
    if (c === '/' && d === '/') { const j = src.indexOf('\n', i); const e = j < 0 ? src.length : j; out += sp(src.slice(i, e)); i = e; continue; }
    if (c === '/' && d === '*') { const e = src.indexOf('*/', i + 2) + 2; out += sp(src.slice(i, e)); i = e; continue; }
    if (c === '"' || c === "'" || c === '`') {
      let j = i + 1; while (j < src.length && src[j] !== c) { if (src[j] === '\\') j++; j++; }
      out += c + sp(src.slice(i + 1, j)) + c; i = j + 1; prev = c; continue;
    }
    if (c === '/' && /[(,=:[!&|?{};]|^$|return$/.test(prev)) {   // a regular expression literal
      let j = i + 1, cls = false;
      while (j < src.length && (cls || src[j] !== '/')) { if (src[j] === '\\') j++; else if (src[j] === '[') cls = true; else if (src[j] === ']') cls = false; j++; }
      out += '/' + sp(src.slice(i + 1, j)) + '/'; i = j + 1; prev = '/'; continue;
    }
    out += c;
    if (!/\s/.test(c)) prev = /\w/.test(c) ? (/\w$/.test(prev) ? prev + c : c).slice(-6) : c;
    i++;
  }
  return out;
}
function close(code, open) {   // index of the brace closing the one at open
  let depth = 0;
  for (let i = open; i < code.length; i++) { if (code[i] === '{') depth++; else if (code[i] === '}' && --depth === 0) return i; }
  return -1;
}
function closeParen(code, open) {
  let depth = 0;
  for (let i = open; i < code.length; i++) { if (code[i] === '(') depth++; else if (code[i] === ')' && --depth === 0) return i; }
  return -1;
}
const lineOf = (code, at) => code.slice(0, at).split('\n').length;

function handlers(code) {
  const found = [];
  const body = (at, what) => {   // at: index of the handler's opening brace
    const end = close(code, at);
    found.push({ what, line: lineOf(code, at), start: at, body: code.slice(at + 1, end) });
  };
  let m;
  const rxCatch = /(?<!\.)\bcatch\s*(\([^)]*\))?\s*\{/g;
  while ((m = rxCatch.exec(code))) body(m.index + m[0].length - 1, 'catch block');
  const rxCb = /\.catch\s*\(\s*function\s*\w*\s*\([^)]*\)\s*\{/g;
  while ((m = rxCb.exec(code))) body(m.index + m[0].length - 1, '.catch callback');
  const rxOn = /\.on(error|abort|blocked)\s*=\s*(?:[\w.]+\s*=\s*)*function\s*\w*\s*\([^)]*\)\s*\{/g;
  while ((m = rxOn.exec(code))) body(m.index + m[0].length - 1, 'on' + m[1] + ' handler');
  const rxThen = /\.then\s*\(/g;
  while ((m = rxThen.exec(code))) {   // the second argument of .then(a, b), when it is a function
    const open = m.index + m[0].length - 1, end = closeParen(code, open);
    let depth = 0;
    for (let i = open + 1; i < end; i++) {
      const ch = code[i];
      if ('({['.includes(ch)) depth++; else if (')}]'.includes(ch)) depth--;
      else if (ch === ',' && depth === 0) {
        const rest = code.slice(i + 1, end), f = /^\s*function\s*\w*\s*\([^)]*\)\s*\{/.exec(rest);
        if (f) body(i + 1 + f[0].length - 1, '.then failure callback');
        break;
      }
    }
  }
  return found.sort((a, b) => a.start - b.start);
}

let bad = 0, total = 0, empty = 0;
files.forEach(f => {
  const code = blank(fs.readFileSync(f, 'utf8'));
  handlers(code).forEach(h => {
    total++;
    const isEmpty = !h.body.trim();
    if (isEmpty) empty++;
    if (!isEmpty && /\b(note|throw|fail)\s*\(|\bthrow\b/.test(h.body)) return;
    bad++;
    console.log('WRONG ' + path.basename(f) + ':' + h.line + ' ' + h.what + (isEmpty ? ' is empty' : ' swallows the failure (no note, throw or fail)'));
  });
});
console.log(total + ' failure handlers, ' + empty + ' empty, ' + bad + ' refused');
process.exit(bad ? 1 : 0);
