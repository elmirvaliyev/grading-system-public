// Which database is this process using, and is that allowed?
//
//   DATABASE_ENV = development | test | production   (required for every database tool)
//
// Rules enforced here, so they cannot be forgotten by a script:
//   • test runs (vitest, `npm run check:*`) only ever use databases named nexora_test_* ;
//   • destructive tools (db:reset:dev) refuse DATABASE_ENV=production and any database whose name
//     marks it as production (contains "prod" or "live");
//   • the application prints the environment and the database (never the password) when it starts.

export type DatabaseEnv = 'development' | 'test' | 'production';
export const DATABASE_ENVS: DatabaseEnv[] = ['development', 'test', 'production'];
export const TEST_DB_PREFIX = 'nexora_test_';

export class DatabaseSafetyError extends Error {}

export interface DbTarget { provider: 'postgresql' | 'sqlite' | 'unknown'; host: string; port: string; database: string; user: string }

/** Parses a connection string without ever returning the password. */
export function describeUrl(url: string | undefined): DbTarget {
  if (!url) return { provider: 'unknown', host: '', port: '', database: '', user: '' };
  if (url.startsWith('file:')) return { provider: 'sqlite', host: '', port: '', database: url.slice(5), user: '' };
  try {
    const u = new URL(url);
    if (u.protocol !== 'postgresql:' && u.protocol !== 'postgres:') return { provider: 'unknown', host: u.host, port: u.port, database: '', user: '' };
    return { provider: 'postgresql', host: u.hostname, port: u.port || '5432', database: decodeURIComponent(u.pathname.replace(/^\//, '')), user: decodeURIComponent(u.username) };
  } catch {
    return { provider: 'unknown', host: '', port: '', database: '', user: '' };
  }
}

export const safeLabel = (t: DbTarget) => (t.provider === 'postgresql' ? `postgresql://${t.user ? `${t.user}@` : ''}${t.host}:${t.port}/${t.database}` : t.provider === 'sqlite' ? `sqlite ${t.database}` : 'unknown database');

export function databaseEnv(): DatabaseEnv {
  const v = process.env.DATABASE_ENV;
  if (!v) throw new DatabaseSafetyError('DATABASE_ENV is not set. Set it to development, test or production in .env.');
  if (!(DATABASE_ENVS as string[]).includes(v)) throw new DatabaseSafetyError(`DATABASE_ENV="${v}" is not one of ${DATABASE_ENVS.join(', ')}.`);
  return v as DatabaseEnv;
}

export const looksLikeProduction = (t: DbTarget) => /prod|live/i.test(t.database);

/** For test harnesses: refuses anything but a throw-away test database. */
export function assertTestDatabase(url: string | undefined) {
  const t = describeUrl(url);
  if (t.provider !== 'postgresql' || !t.database.startsWith(TEST_DB_PREFIX)) {
    throw new DatabaseSafetyError(`Tests may only use a PostgreSQL database named ${TEST_DB_PREFIX}* — refusing ${safeLabel(t)}.`);
  }
}

/** For destructive development tools. */
export function assertNotProduction(url: string | undefined) {
  const env = databaseEnv();
  const t = describeUrl(url);
  if (env === 'production') throw new DatabaseSafetyError('DATABASE_ENV=production: this command is not allowed on a production database.');
  if (looksLikeProduction(t)) throw new DatabaseSafetyError(`The database name "${t.database}" marks it as production: this command is not allowed.`);
}
