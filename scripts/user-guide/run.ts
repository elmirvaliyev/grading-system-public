// npm run guide:screenshots
//
// Captures the screenshots of the user guide from a DEMO copy of the database:
//   1. copies the database to a temporary file and starts a server on it (scripts/isolated.ts);
//   2. replaces everything real in that copy with fictional demo data (demo-data.ts);
//   3. captures the screens twice: "admin" (complete) and "general" (confidential figures masked).
// The live database and the live server are never touched; the copy is deleted at the end.

import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { startIsolated } from '../isolated';

const root = path.resolve(__dirname, '../..');
const variants = process.argv.slice(2).filter((a) => a === 'admin' || a === 'general');

async function main() {
  // a throw-away password for the demo users of this run; it exists only in the temporary copy
  const password = `${randomBytes(9).toString('base64url')}aA1#`;
  const iso = await startIsolated('guide', async (run, env) => {
    env.GUIDE_PASSWORD = password;
    if (await run(['scripts/user-guide/demo-data.ts'])) throw new Error('Could not write the demo data.');
  });
  const snapshot = `${iso.copy}.snapshot`;
  let failed = 0;
  try {
    fs.copyFileSync(iso.copy, snapshot);
    for (const [i, variant] of (variants.length ? variants : ['admin', 'general']).entries()) {
      // every variant starts from the same demo data
      if (i > 0) await iso.restart(() => fs.copyFileSync(snapshot, iso.copy));
      console.log(`\n=== screenshots: ${variant} ===`);
      const code = await new Promise<number>((resolve) => {
        const child = spawn(process.execPath, [path.join(root, 'scripts/user-guide/capture.mjs')], { cwd: root, env: { ...iso.env, GUIDE_VARIANT: variant }, stdio: 'inherit' });
        child.on('exit', (c) => resolve(c ?? 1));
      });
      if (code) failed++;
    }
  } finally {
    await iso.stop();
    fs.rmSync(snapshot, { force: true });
  }
  console.log(failed ? '\nScreenshots finished with problems (see above).' : '\nScreenshots are ready. Run "npm run guide:build" to rebuild the guides.');
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error(e.message ?? e); process.exit(1); });
