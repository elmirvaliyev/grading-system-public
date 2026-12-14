// A portable PostgreSQL 17 server for development and automated tests on a computer without its own
// PostgreSQL installation ("npm run pg:local"). It keeps running until the process is stopped.
//
//   data directory  PG_LOCAL_DIR      (default: ../_postgres next to the project, outside the repository)
//   port            PG_LOCAL_PORT     (default 5433, so an existing PostgreSQL on 5432 is never touched)
//   superuser       postgres / PG_LOCAL_PASSWORD (default "nexora_local"); listens on localhost only
//
// Production and customer servers use a normally installed PostgreSQL (docs/04-postgresql-local-setup.md).

import fs from 'node:fs';
import path from 'node:path';
import EmbeddedPostgres from 'embedded-postgres';

const dir = path.resolve(process.env.PG_LOCAL_DIR ?? path.join(__dirname, '../../_postgres'));
const port = Number(process.env.PG_LOCAL_PORT ?? 5433);
const password = process.env.PG_LOCAL_PASSWORD ?? 'nexora_local';

async function main() {
  const pg = new EmbeddedPostgres({
    databaseDir: dir, port, user: 'postgres', password, persistent: true,
    initdbFlags: ['--encoding=UTF8', '--locale=C'],
    onLog: () => undefined,
  });
  if (!fs.existsSync(path.join(dir, 'PG_VERSION'))) {
    console.log(`Initialising a new PostgreSQL data directory in ${dir}`);
    await pg.initialise();
  }
  await pg.start();
  console.log(`PostgreSQL is running on localhost:${port} (data: ${dir}). Stop with Ctrl+C.`);
  const stop = async () => { await pg.stop(); process.exit(0); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  setInterval(() => undefined, 1 << 30);
}

main().catch((e) => { console.error(e); process.exit(1); });
