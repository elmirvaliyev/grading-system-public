// Runs once when the server starts: states which database this process uses, and refuses to start
// without a valid DATABASE_ENV (so a production server can never run with test settings by accident).

export async function register() {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  const { databaseEnv, describeUrl, safeLabel } = await import('./server/db-env');
  const env = databaseEnv();
  const target = describeUrl(process.env.DATABASE_URL);
  if (target.provider !== 'postgresql') throw new Error(`DATABASE_URL must be a PostgreSQL connection string (found ${safeLabel(target)}).`);
  console.log(`[nexora] database: ${safeLabel(target)} (${env})`);
}
