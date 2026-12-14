// Creates a Platform Owner account. This is deliberately a command on the server, not a screen:
// nobody inside the application — including a Company Administrator — can create one.
//
//   npm run platform:owner -- owner@example.com "Full Name"
//
// Prints a temporary password once; change it after the first sign-in (Platform → My account).

import { randomBytes } from 'node:crypto';
import { db } from '@/server/db';
import { createPlatformOwner, ensureLicensing } from '@/server/licensing';

async function main() {
  const [email, ...rest] = process.argv.slice(2);
  const name = rest.join(' ').trim() || 'Platform Owner';
  if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error('usage: npm run platform:owner -- <e-mail> "<name>"');
  await ensureLicensing();
  const password = `${randomBytes(12).toString('base64url')}#7a`;
  const user = await createPlatformOwner(email, name, password);
  console.log(`Platform Owner created: ${user.email} (${user.name})`);
  console.log(`Temporary password: ${password}`);
  console.log('Sign in and change it under Platform → My account. It is not stored anywhere else.');
}

main().catch((e) => { console.error(e.message ?? e); process.exit(1); }).finally(() => db.$disconnect());
