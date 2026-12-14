// Lists UI texts that have no Azerbaijani translation yet.

import path from 'node:path';
import { scanKeys } from '@/i18n/scan';
import { DYNAMIC_KEYS } from '@/i18n/dynamic-keys';
import { az } from '@/i18n/az';

const keys = scanKeys(path.resolve(__dirname, '../src'));
for (const k of DYNAMIC_KEYS) if (!keys.has(k)) keys.set(k, 'dynamic-keys.ts');
const missing = [...keys.keys()].filter((k) => !(k in az));
console.log(`${keys.size} keys, ${missing.length} missing`);
if (process.argv.includes('--json')) console.log(JSON.stringify(missing, null, 1));
