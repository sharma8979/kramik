import { jobStep, type JobAction, type JobStage } from '@kramik/domain';
import type { JobActionInput } from '@kramik/shared';
import type { Booking, JobStatusEvent, Prisma, Quote } from '@prisma/client';
import type { Db, Tx } from './db';
import { AppError } from './errors';
import { finishMoney } from './receipts';
import { mayExcept, usePin, type Checked, type PinConfig, type Rights } from './service';
import { bump, clock, open, openForStaff, record, type Actor } from './steps';

/** Drop-off work. Handing over, agreeing a price and collecting are separate from waiting for a turn. */
export interface JobFacts {
  stage: JobStage | null;
  events: JobStatusEvent[];
  estimatedPickup: Date | null;
  pending: Quote | null;
  /** What the customer has agreed to pay so far; null while the price is open. */
  agreedMinor: number | null;
  priceAgreed: boolean;
}
export const JOB_INCLUDE = {
  jobStatusEvents: { orderBy: { createdAt: 'asc' } },
  quotes: { orderBy: { version: 'asc' } },
  bookingItems: { include: { serviceVersion: true } },
} satisfies Prisma.BookingInclude;
type WithJob = Prisma.BookingGetPayload<{ include: typeof JOB_INCLUDE }>;

export function jobFacts(
  b: Pick<WithJob, 'jobStatusEvents' | 'quotes' | 'bookingItems' | 'totalAmountMinor'>,
): JobFacts {
  const events = b.jobStatusEvents;
  const pending = b.quotes.find((q) => q.approval === 'PENDING') ?? null;
  const approved = b.quotes.filter((q) => q.approval === 'APPROVED').at(-1);
  const exact = b.bookingItems.every((i) => i.serviceVersion.pricingMode === 'FIXED');
  const agreedMinor = approved?.amountMinor ?? (exact ? b.totalAmountMinor : null);
  return {
    stage: events.at(-1)?.stage ?? null,
    events,
    estimatedPickup: events.filter((e) => e.estimatedPickup).at(-1)?.estimatedPickup ?? null,
    pending,
    agreedMinor,
    priceAgreed: agreedMinor !== null && !pending,
  };
}
const facts = async (tx: Db | Tx, bookingId: string) =>
  jobFacts(await tx.booking.findUniqueOrThrow({ where: { id: bookingId }, include: JOB_INCLUDE }));

function next(f: JobFacts, action: JobAction) {
  const r = jobStep(f, action);
  if (r.ok) return r.next;
  throw r.code === 'PRICE_NOT_AGREED'
    ? new AppError('CONFLICT', 'The customer has to agree to a price first')
    : new AppError('INVALID_TRANSITION', 'This job has already moved on. Refresh to see its latest state.');
}
async function move(
  tx: Tx,
  b: Pick<Booking, 'id' | 'branchId'>,
  stage: JobStage,
  actor: Actor,
  o: {
    note?: string | null;
    estimatedPickup?: string | null;
    data?: Prisma.BookingUncheckedUpdateInput;
    metadata?: Prisma.InputJsonObject;
  } = {},
) {
  const now = await clock(tx);
  await tx.jobStatusEvent.create({
    data: {
      bookingId: b.id,
      stage,
      note: o.note,
      estimatedPickup: o.estimatedPickup ? new Date(o.estimatedPickup) : null,
      actorId: actor.userId,
      createdAt: now,
    },
  });
  await record(tx, await bump(tx, b.id, o.data ?? {}), 'JOB_UPDATED', actor, {
    reason: o.note ?? undefined,
    metadata: { stage, ...o.metadata },
    payload: { stage },
  });
}
const owned = (b: Pick<Booking, 'customerId' | 'guestSessionId'>) => !!b.customerId || !!b.guestSessionId;

export async function advanceJob(
  tx: Tx,
  o: { bookingId: string; actor: Actor; input: JobActionInput; rights: Rights },
  c: PinConfig,
): Promise<Checked> {
  const b = await openForStaff(tx, o.bookingId);
  const { input, actor } = o;
  if (b.mode !== 'DROP_OFF') throw new AppError('CONFLICT', 'This booking is not a drop-off job');
  if (b.status !== 'SCHEDULED' && b.status !== 'IN_SERVICE' && input.action !== 'CLOSE')
    throw new AppError('INVALID_TRANSITION', 'This job has already ended');
  const f = await facts(tx, b.id);
  const stage = next(f, input.action);
  const now = await clock(tx);
  const later = (at: string) => {
    if (Date.parse(at) <= now.getTime())
      throw new AppError('VALIDATION_FAILED', 'Choose a time in the future', {
        fieldErrors: { estimatedPickup: ['Choose a time in the future'] },
      });
    return at;
  };
  switch (input.action) {
    case 'RECEIVE':
      await move(tx, b, stage, actor, {
        note: input.note,
        estimatedPickup: later(input.estimatedPickup),
        data: { status: 'IN_SERVICE', startedAt: now, startMethod: 'NOT_REQUIRED', checkedInAt: now },
      });
      await tx.checkIn.create({
        data: { bookingId: b.id, method: 'RECEPTIONIST', actorId: actor.userId, recordedAt: now },
      });
      break;
    case 'QUOTE': {
      await tx.quote.updateMany({
        where: { bookingId: b.id, approval: 'PENDING' },
        data: { approval: 'SUPERSEDED', decidedAt: now },
      });
      const last = await tx.quote.aggregate({ where: { bookingId: b.id }, _max: { version: true } });
      const version = (last._max.version ?? 0) + 1;
      await tx.quote.create({
        data: { bookingId: b.id, version, amountMinor: input.amountMinor, description: input.description },
      });
      await move(tx, b, stage, actor, {
        note: input.description,
        metadata: { version, amountMinor: input.amountMinor },
      });
      break;
    }
    case 'APPROVE':
      // Someone who can answer on their own phone must do so themselves.
      if (owned(b)) throw new AppError('CONFLICT', 'The customer has to answer this on their booking page');
      await tx.quote.update({
        where: { id: f.pending!.id },
        data: { approval: 'APPROVED', decidedAt: now },
      });
      await move(tx, b, stage, actor, { note: input.note, metadata: { agreedInPerson: true } });
      break;
    case 'START':
    case 'DELAY':
      await move(tx, b, stage, actor, {
        note: input.note,
        estimatedPickup: input.estimatedPickup ? later(input.estimatedPickup) : null,
      });
      break;
    case 'INSPECT':
    case 'RESUME':
    case 'READY':
      await move(tx, b, stage, actor, { note: input.note });
      break;
    case 'RETURN':
      if (f.pending)
        await tx.quote.update({
          where: { id: f.pending.id },
          data: { approval: 'SUPERSEDED', decidedAt: now },
        });
      await move(tx, b, stage, actor, { note: input.note, metadata: { returned: true } });
      break;
    case 'COLLECT': {
      if (input.exception) {
        if (!mayExcept(b, o.rights, input.exception) || input.exception === 'CLINICAL')
          throw new AppError('FORBIDDEN', 'Your role cannot hand this over without the PIN for this reason');
        if ((input.note?.length ?? 0) < 5)
          throw new AppError('VALIDATION_FAILED', 'Say how you checked who is collecting', {
            fieldErrors: { note: ['Say how you checked who is collecting'] },
          });
      } else {
        if (!input.pin)
          return {
            ok: false,
            error: new AppError('VALIDATION_FAILED', 'Enter the customer’s PIN', {
              fieldErrors: { pin: ['Enter the 6-digit PIN'] },
            }),
          };
        const checked = await usePin(tx, b, input.pin, actor, c);
        if (!checked.ok) return checked;
      }
      const returned = await wasReturned(tx, b.id);
      await move(tx, b, stage, actor, {
        note: input.note,
        data: {
          status: 'COMPLETED',
          completedAt: now,
          outcome: returned ? 'STOPPED_EARLY' : 'DONE',
          finalAmountMinor: returned ? 0 : f.agreedMinor!,
        },
        metadata: { verifiedBy: input.exception ?? 'PIN' },
      });
      await tx.servicePin.updateMany({
        where: { bookingId: b.id, usedAt: null, revokedAt: null },
        data: { revokedAt: now },
      });
      await tx.queueEntry.update({
        where: { bookingId: b.id },
        data: { eligibility: 'DONE', position: null },
      });
      await finishMoney(tx, b.id, 'LOWER_PRICE', actor);
      break;
    }
    case 'CLOSE':
      await move(tx, b, stage, actor);
  }
  return { ok: true };
}
/** Handed back without the work, so nothing is owed. */
const wasReturned = async (tx: Tx, bookingId: string) =>
  !!(await tx.serviceEvent.count({
    where: { bookingId, type: 'JOB_UPDATED', metadata: { path: ['returned'], equals: true } },
  }));

/** The customer's own answer to exactly the price they were shown. */
export async function decideQuote(
  tx: Tx,
  o: { bookingId: string; quoteId: string; approve: boolean; amountMinor: number; actor: Actor },
) {
  const b = await open(tx, o.bookingId);
  const quote = await tx.quote.findFirst({ where: { id: o.quoteId, bookingId: b.id } });
  const wanted = o.approve ? 'APPROVED' : 'REJECTED';
  if (quote?.approval === wanted) return;
  if (!quote || quote.approval !== 'PENDING' || quote.amountMinor !== o.amountMinor)
    throw new AppError('CONFLICT', 'This price has changed. Please look at the latest one.');
  const stage = next(await facts(tx, b.id), o.approve ? 'APPROVE' : 'DECLINE');
  await tx.quote.update({ where: { id: quote.id }, data: { approval: wanted, decidedAt: await clock(tx) } });
  await move(tx, b, stage, o.actor, {
    metadata: { version: quote.version, amountMinor: quote.amountMinor, approved: o.approve },
  });
}
