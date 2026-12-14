// Safety gate of the HTTP checks.
//
// The checks post forms and change data, so they may only ever talk to the throw-away server that
// "scripts/isolated.ts" started for this very run. Before anything is sent, the target must prove
// that it is (1) the Grading Management System, (2) running in isolated mode on a database copy and
// (3) the instance started by this run (a one-time token). Otherwise: ABORT TEST, nothing is sent.

export const APP_ID = 'grading-management-system';

export function abortTest(reason: string): never {
  console.error(`\nABORT TEST — ${reason}\nNo test submissions were sent.`);
  process.exit(2);
}

/** The address under test. There is deliberately no default: it is set only by scripts/isolated.ts. */
export function baseUrl(): string {
  const url = process.env.BASE_URL;
  if (process.env.CHECK_ISOLATED !== '1' || !url || !process.env.CHECK_TOKEN) {
    abortTest('this script must be started through "npm run check:*" (or "npm run guide:screenshots"), which serves a copy of the database on its own port.');
  }
  return url;
}

export interface Identity { app?: string; isolated?: boolean; check?: string | null }

export async function readIdentity(url: string): Promise<Identity | null> {
  try {
    const res = await fetch(`${url}/api/identity`, { redirect: 'manual', signal: AbortSignal.timeout(5000) });
    if (!res.ok || !(res.headers.get('content-type') ?? '').includes('json')) return null;
    return (await res.json()) as Identity;
  } catch {
    return null;
  }
}

export const isOurServer = (id: Identity | null, token: string) => !!id && id.app === APP_ID && id.isolated === true && id.check === token;

let verified = false;
export const targetVerified = () => verified;

/** Call first in every check script. Returns the verified base address. */
export async function assertTarget(): Promise<string> {
  const url = baseUrl();
  const id = await readIdentity(url);
  if (!id || id.app !== APP_ID) abortTest(`the application at ${url} is not the Grading Management System${id?.app ? ` (it answers as "${id.app}")` : ''}. Another program is using this port; set CHECK_PORT to a free port.`);
  if (id.isolated !== true) abortTest(`the Grading Management System at ${url} is not running in isolated mode — it may be the live system.`);
  if (id.check !== process.env.CHECK_TOKEN) abortTest(`the server at ${url} was not started by this check run.`);
  verified = true;
  console.log(`Target verified: ${APP_ID} (isolated copy) at ${url}`);
  return url;
}
