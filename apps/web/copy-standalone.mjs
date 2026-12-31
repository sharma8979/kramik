// Next leaves static files out of the standalone server; put them where it serves them from.
import { cpSync } from 'node:fs';
cpSync('.next/static', '.next/standalone/apps/web/.next/static', { recursive: true });
cpSync('public', '.next/standalone/apps/web/public', { recursive: true });
