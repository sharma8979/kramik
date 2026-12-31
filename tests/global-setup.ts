import { execFileSync } from 'node:child_process';
import './env';
import { createDb, createRedis } from '@kramik/server';
import { seedDemo, seedReference } from '../prisma/seed';

/** Wipes ONLY databases whose name ends in _test, and only the test Redis index. */
export default async function setup() {
  const url = process.env.DATABASE_URL!;
  if (!/\/[a-z_]+_test(\?|$)/.test(url)) throw new Error('Refusing to reset a database not ending in _test');
  if (!/\/[1-9]\d*$/.test(process.env.REDIS_URL!)) throw new Error('Refusing to flush Redis index 0');
  execFileSync(process.execPath, ['node_modules/prisma/build/index.js', 'migrate', 'deploy'], {
    stdio: 'pipe',
    env: process.env,
  });
  const db = createDb(url);
  const tables = await db.$queryRaw<{ t: string }[]>`
    SELECT quote_ident(tablename) t FROM pg_tables WHERE schemaname = 'public' AND tablename NOT IN ('_prisma_migrations','spatial_ref_sys')`;
  await db.$executeRawUnsafe(`TRUNCATE ${tables.map((x) => x.t).join(',')} CASCADE`);
  await seedReference(db);
  await seedDemo(db);
  await db.$disconnect();
  const redis = createRedis(process.env.REDIS_URL!);
  await redis.connect();
  await redis.flushdb();
  redis.disconnect();
}
