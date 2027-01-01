import { audit, createDb, loadConfig, seedReference, withTx, type Db } from '@kramik/server';
import { PLATFORM_ROLES } from '@kramik/shared';

const say = (line: string) => process.stdout.write(`${line}\n`);
const USAGE = `Use one of:
  reference                          the roles and the first categories, before the first start
  grant +91XXXXXXXXXX <role>         a role at Kramik: ${PLATFORM_ROLES.join(', ')}`;

/**
 * Gives somebody their first role at Kramik. After that, roles are given in Admin, Settings. Nobody becomes an
 * administrator by default.
 */
async function grant(db: Db, phone = '', role = '') {
  if (!/^\+91[6-9]\d{9}$/.test(phone) || !PLATFORM_ROLES.some((r) => r === role)) throw new Error(USAGE);
  const user = await db.user.findUnique({ where: { phone } });
  if (user?.status !== 'ACTIVE') throw new Error('This person has to sign in to Kramik once first');
  const r = await db.role.findUnique({ where: { key: role } });
  if (!r) throw new Error('The roles are missing. Run "reference" first');
  const where = { userId: user.id, roleId: r.id, businessId: null };
  await withTx(db, async (tx) => {
    const had = await tx.membership.findFirst({ where });
    if (had?.status === 'ACTIVE') return;
    if (had)
      await tx.membership.update({ where: { id: had.id }, data: { status: 'ACTIVE', revokedAt: null } });
    else await tx.membership.create({ data: where });
    await audit(tx, {
      actorId: null,
      action: 'platform.role_given',
      targetType: 'user',
      targetId: user.id,
      changes: { role, by: 'command line' },
      reason: 'Given from the command line of the server',
      traceId: 'command-line',
    });
  });
  say(`${phone.slice(0, 3)}••••••${phone.slice(-4)} has the role ${role}`);
}

/** Work that is done from the command line of a server, with the same settings as the API. */
async function main([command, ...args]: string[]) {
  if (command !== 'reference' && command !== 'grant') throw new Error(USAGE);
  const db = createDb(loadConfig().DATABASE_URL);
  try {
    if (command === 'grant') return await grant(db, ...args);
    await seedReference(db);
    say('Roles and categories are in place');
  } finally {
    await db.$disconnect();
  }
}
main(process.argv.slice(2)).catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
