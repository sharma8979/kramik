import { execFileSync } from 'node:child_process';
import './env';
import { createDb, createRedis, seedReference } from '@kramik/server';
import { seedDemo } from '../prisma/seed';

/** Wipes ONLY databases whose name ends in _test, and only the test Redis index. */
export default async function setup() {
  const url = process.env.TEST_OWNER_URL!;
  if (!/\/[a-z_]+_test(\?|$)/.test(url)) throw new Error('Refusing to reset a database not ending in _test');
  if (!/\/[1-9]\d*$/.test(process.env.REDIS_URL!)) throw new Error('Refusing to flush Redis index 0');
  const prisma = (...args: string[]) =>
    execFileSync(process.execPath, ['node_modules/prisma/build/index.js', ...args], {
      stdio: 'pipe',
      env: { ...process.env, DATABASE_URL: url },
    });
  prisma('migrate', 'deploy');
  prisma('db', 'execute', '--file', 'infrastructure/postgres/app-role.sql', '--url', url);
  const db = createDb(url);
  const app = new URL(process.env.DATABASE_URL!);
  // Made like the user of the programs on a server. Its password opens only the databases on this computer.
  const [known] = await db.$queryRaw<object[]>`SELECT 1 FROM pg_roles WHERE rolname = ${app.username}`;
  if (!known)
    await db.$executeRawUnsafe(
      `CREATE USER "${app.username}" PASSWORD '${decodeURIComponent(app.password)}' IN ROLE kramik_app`,
    );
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
