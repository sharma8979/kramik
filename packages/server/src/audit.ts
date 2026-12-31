import type { Prisma } from '@prisma/client';
import type { Tx } from './db';

export interface AuditInput {
  actorId: string | null;
  action: string;
  targetType: string;
  targetId?: string;
  businessId?: string;
  branchId?: string;
  /** Safe fields only: never codes, tokens, documents or full phone numbers. */
  changes?: Prisma.InputJsonObject;
  reason?: string;
  traceId?: string;
}
export const audit = (tx: Tx, data: AuditInput) => tx.auditEvent.create({ data });
