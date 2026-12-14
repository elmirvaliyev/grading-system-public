// Vitest global setup: builds the PostgreSQL template database once per run (tests/helpers/database.ts).
import { buildTemplate, dropDatabase, loadTestEnv, TEMPLATE_DB } from './helpers/database';

export async function setup() {
  loadTestEnv();
  await buildTemplate();
}

export async function teardown() {
  await dropDatabase(TEMPLATE_DB);
}
