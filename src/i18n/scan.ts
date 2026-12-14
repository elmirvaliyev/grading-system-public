// Finds every text passed to t() in the UI source (used by the i18n test and scripts/i18n-missing.ts).

import fs from 'node:fs';
import path from 'node:path';

const files = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
  const p = path.join(dir, d.name);
  return d.isDirectory() ? files(p) : /\.tsx?$/.test(d.name) ? [p] : [];
});

/** The argument text of each t( … ) call, found by bracket counting. */
function calls(src: string): string[] {
  const out: string[] = [];
  const re = /(?<![\w.])t\(/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    let depth = 1, i = m.index + 2, quote = '';
    for (; i < src.length && depth > 0; i++) {
      const c = src[i];
      if (quote) { if (c === '\\') i++; else if (c === quote) quote = ''; continue; }
      if (c === "'" || c === '"' || c === '`') quote = c;
      else if (c === '(') depth++;
      else if (c === ')') depth--;
    }
    out.push(src.slice(m.index + 2, i - 1));
  }
  return out;
}

export function scanKeys(root: string): Map<string, string> {
  const keys = new Map<string, string>();
  for (const file of files(root)) {
    if (file.includes(`${path.sep}i18n${path.sep}`)) continue;
    for (const args of calls(fs.readFileSync(file, 'utf8'))) {
      // every plain literal inside the call: the key, and the keys of ternaries such as t(a ? 'X' : 'Y')
      for (const lit of args.matchAll(/'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)"/g)) {
        const text = (lit[1] ?? lit[2]).replace(/\\'/g, "'");
        // skip code values compared inside the call (ACTIVE, percent_x …); single lowercase words are UI text
        if (/[A-Za-z]{2}/.test(text) && !/^[A-Z_]+$/.test(text) && !/_/.test(text)) keys.set(text, path.relative(root, file));
      }
    }
  }
  return keys;
}
