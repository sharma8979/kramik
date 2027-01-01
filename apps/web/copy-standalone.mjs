// Next leaves static files out of the standalone server; put them where it serves them from.
import { cpSync, readFileSync, writeFileSync } from 'node:fs';
cpSync('.next/static', '.next/standalone/apps/web/.next/static', { recursive: true });
cpSync('public', '.next/standalone/apps/web/public', { recursive: true });
// The service worker names its storage after this version.
const sw = '.next/standalone/apps/web/public/sw.js';
writeFileSync(
  sw,
  readFileSync(sw, 'utf8').replace("'__BUILD__'", `'${readFileSync('.next/BUILD_ID', 'utf8').trim()}'`),
);
