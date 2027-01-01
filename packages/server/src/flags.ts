import type { FeatureKey } from '@kramik/shared';
import type { Db, Tx } from './db';

/** Off unless someone with the right has switched it on. A missing row counts as off. */
export const flagOn = async (db: Db | Tx, key: FeatureKey) =>
  !!(await db.featureFlag.findUnique({ where: { key } }))?.enabled;
