// Review aid: tiles the screenshots of one variant into contact sheets (4 per sheet).
//   node scripts/user-guide/contact-sheets.mjs admin [outDir]
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import { fileURLToPath, pathToFileURL } from 'node:url';
import { launch } from './lib.mjs';
const here = path.dirname(fileURLToPath(import.meta.url));
const dir = path.resolve(here, '../../docs/user-guide/assets/screenshots', process.argv[2] || 'admin');
const out = path.resolve(process.argv[3] || path.join(os.tmpdir(), 'guide-sheets'));
fs.rmSync(out, { recursive: true, force: true }); fs.mkdirSync(out, { recursive: true });
const files = fs.readdirSync(dir).filter((f) => f.endsWith('.png') && !f.includes('-full')).sort((a, b) => parseInt(a) - parseInt(b) || a.localeCompare(b));
const b = await launch(); const p = await b.newPage(); await p.setViewport({ width: 1700, height: 1040, deviceScaleFactor: 1 });
for (let i = 0; i < files.length; i += 4) {
  const html = `<body style="margin:0;background:#222;display:grid;grid-template-columns:1fr 1fr;gap:6px;font:12px Arial;color:#fff">${files.slice(i, i + 4).map((f) => `<div><div style="padding:2px 6px">${f}</div><img src="${pathToFileURL(path.join(dir, f))}" style="width:100%;height:490px;object-fit:contain;object-position:top left;background:#fff"></div>`).join('')}</body>`;
  fs.writeFileSync(path.join(out, '_s.html'), html); await p.goto(pathToFileURL(path.join(out, '_s.html')).href, { waitUntil: 'load' });
  await p.screenshot({ path: path.join(out, `s${String(i / 4 + 1).padStart(2, '0')}.png`) });
}
await b.close(); console.log(files.length, 'screenshots,', Math.ceil(files.length / 4), 'sheets in', out);
