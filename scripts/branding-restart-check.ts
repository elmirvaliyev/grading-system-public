// Proves that branding survives a server restart:
//   tsx scripts/branding-restart-check.ts set      (then restart the server)
//   tsx scripts/branding-restart-check.ts verify   (asks the restarted server for a page)
//   tsx scripts/branding-restart-check.ts reset

import { db } from '@/server/db';
import { resetBranding, saveBranding } from '@/server/branding';

import { assertTarget } from './target';

let BASE = '';
const user = { name: 'Restart check' };
const COLOR = '#a22a2c';
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(300, 5)]);

async function main() {
  BASE = await assertTarget();
  // changes the branding, so it only runs on the copy used by "npm run check:restart"
  if (process.env.CHECK_ISOLATED !== '1') {
    console.error('Refusing to run against the live database. Use "npm run check:restart" (it runs on a copy).');
    process.exit(2);
  }
  const step = process.argv[2];
  if (step === 'set') {
    await saveBranding({ colors: { primaryColor: COLOR }, logo: { name: 'restart-logo.png', bytes: PNG } }, user);
    console.log(`saved primary ${COLOR} and a logo; restart the server, then run "verify"`);
  } else if (step === 'verify') {
    const html = await (await fetch(`${BASE}/login`)).text();
    const logo = await fetch(`${BASE}/api/branding/logo`);
    const ok = html.includes(`--color-primary:${COLOR}`) && logo.status === 200 && Buffer.from(await logo.arrayBuffer()).equals(PNG);
    console.log(ok ? 'ok   after the restart the server still serves the saved color and the identical logo' : 'FAIL branding was not served after the restart');
    if (!ok) process.exitCode = 1;
  } else if (step === 'reset') {
    const b = await resetBranding(user);
    console.log(`reset; default theme: ${b.isDefault}`);
  } else {
    console.log('usage: set | verify | reset');
  }
}

main().catch((e) => { console.error(e); process.exit(1); }).finally(() => db.$disconnect());
