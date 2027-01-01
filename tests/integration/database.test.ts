import {
  consumeOnce,
  createDb,
  dispatchOutbox,
  emit,
  idempotent,
  isOverlap,
  isUnique,
  sqlState,
  withTx,
} from '@kramik/server';
import { startWorker, type EventJob } from '@kramik/worker';
import { randomUUID } from 'node:crypto';
import { seedId } from '../../prisma/seed';
import { config } from './helpers';

const db = createDb(config.DATABASE_URL);
afterAll(() => db.$disconnect());
const branchId = seedId('branch:neem');
const chair = () => db.resource.create({ data: { branchId, type: 'CHAIR', name: 'test chair' } });
const t = (min: number) => new Date(Date.parse('2030-01-01T04:30:00Z') + min * 60_000);
const newHold = () =>
  db.bookingHold.create({
    data: {
      customerId: seedId('user:customer'),
      branchId,
      policyVersionId: seedId('policy:salons:1'),
      mode: 'FIXED',
      quote: {},
      totalAmountMinor: 100,
      expiresAt: t(60),
    },
  });
const reserve = (resourceId: string, holdId: string, from: number, to: number) =>
  db.resourceReservation.create({
    data: { resourceId, holdId, startAt: t(from), endAt: t(to), status: 'HELD', expiresAt: t(3) },
  });
const code = async (p: Promise<unknown>) =>
  sqlState(
    await p.then(
      () => undefined,
      (e: unknown) => e,
    ),
  );

it('undoes a change that takes too long, and says so', async () => {
  const name = `slow ${randomUUID()}`;
  await expect(
    withTx(
      db,
      async (tx) => {
        await tx.resource.create({ data: { branchId, type: 'CHAIR', name } });
        await new Promise((r) => setTimeout(r, 400));
        await tx.resource.count();
      },
      { timeoutMs: 200 },
    ),
  ).rejects.toMatchObject({ code: 'UNAVAILABLE', status: 503 });
  expect(await db.resource.count({ where: { name } })).toBe(0);
});

describe('capacity constraint', () => {
  it('20 concurrent overlapping reservations on one resource yield exactly one', async () => {
    const r = await chair();
    const h = await newHold();
    const out = await Promise.allSettled(
      Array.from({ length: 20 }, (_, i) => reserve(r.id, h.id, i % 10, 30 + (i % 10))),
    );
    expect(out.filter((o) => o.status === 'fulfilled')).toHaveLength(1);
    for (const o of out)
      if (o.status === 'rejected') expect(isOverlap(o.reason) || sqlState(o.reason) === '40P01').toBe(true);
  });
  it('allows back-to-back and other-resource bookings; released time is reusable', async () => {
    const [a, b, h] = await Promise.all([chair(), chair(), newHold()]);
    const first = await reserve(a.id, h.id, 0, 30);
    await reserve(a.id, h.id, 30, 60);
    await reserve(b.id, h.id, 0, 30);
    expect(await code(reserve(a.id, h.id, 29, 31))).toBe('23P01');
    await db.resourceReservation.update({ where: { id: first.id }, data: { status: 'EXPIRED' } });
    await reserve(a.id, h.id, 0, 30);
  });
  it('rejects inverted ranges', async () => {
    const [a, h] = await Promise.all([chair(), newHold()]);
    expect(await code(reserve(a.id, h.id, 30, 0))).toMatch(/^(23514|22000)$/);
  });
});

describe('record integrity', () => {
  const booking = (over: object = {}) =>
    db.booking.create({
      data: {
        reference: randomUUID(),
        customerId: seedId('user:customer'),
        branchId,
        policyVersionId: seedId('policy:salons:1'),
        mode: 'LIVE_QUEUE',
        source: 'ONLINE',
        status: 'WAITING',
        totalAmountMinor: 15000,
        ...over,
      },
    });
  it('refuses impossible lifecycle rows', async () => {
    expect(await code(booking({ status: 'IN_SERVICE' }))).toBe('23514');
    expect(await code(booking({ status: 'NO_SHOW', calledAt: t(0), checkedInAt: t(1) }))).toBe('23514');
    expect(await code(booking({ customerId: null }))).toBe('23514');
    await booking({ customerId: null, source: 'WALK_IN' });
  });
  it('allows one live PIN per booking and unique tokens per branch and day', async () => {
    const [a, b] = await Promise.all([booking(), booking()]);
    const pin = (generation: number) =>
      db.servicePin.create({
        data: { bookingId: a.id, generation, pinDigest: 'x', pinCiphertext: 'x', expiresAt: t(9) },
      });
    await pin(1);
    expect(isUnique(await pin(2).catch((e: unknown) => e))).toBe(true);
    const q = (bookingId: string) =>
      db.queueEntry.create({
        data: { bookingId, branchId, queueDate: new Date('2030-01-01'), tokenNumber: 1, orderKey: 1n },
      });
    await q(a.id);
    expect(isUnique(await q(b.id).catch((e: unknown) => e))).toBe(true);
  });
  it('caps cumulative refunds under concurrency', async () => {
    const b = await booking();
    const order = await db.paymentOrder.create({
      data: { bookingId: b.id, provider: 'dev', amountMinor: 1000, method: 'ONLINE' },
    });
    const p = await db.payment.create({
      data: { orderId: order.id, provider: 'dev', amountMinor: 1000, status: 'CAPTURED' },
    });
    const out = await Promise.allSettled(
      [1, 2, 3, 4].map(() => db.refund.create({ data: { paymentId: p.id, amountMinor: 400, reason: 't' } })),
    );
    expect(out.filter((o) => o.status === 'fulfilled')).toHaveLength(2);
  });
  it('keeps audit history append-only', async () => {
    const e = await db.auditEvent.create({ data: { action: 't', targetType: 't' } });
    await expect(db.auditEvent.update({ where: { id: e.id }, data: { action: 'x' } })).rejects.toThrow(
      /append-only/,
    );
    await expect(db.auditEvent.delete({ where: { id: e.id } })).rejects.toThrow(/append-only/);
  });
  it('finds branches by distance with the spatial index available', async () => {
    const rows = await db.$queryRaw<{ id: string; m: number }[]>`
      SELECT id, ST_Distance(location, ST_MakePoint(77.0577, 28.5823)::geography) m FROM branches
      WHERE ST_DWithin(location, ST_MakePoint(77.0577, 28.5823)::geography, 1500) ORDER BY m`;
    expect(rows.map((r) => r.id)).toEqual(
      [seedId('branch:neem'), seedId('branch:kanghi'), seedId('branch:suvidha')].slice(0, rows.length),
    );
    expect(rows[0]!.m).toBeLessThan(1);
  });
});

describe('idempotency', () => {
  const scope = (key: string, request: unknown = { a: 1, b: 2 }) => ({
    actor: 'u',
    operation: 'op',
    key,
    request,
  });
  it('runs concurrent duplicates once and replays the same result', async () => {
    const key = randomUUID();
    let runs = 0;
    const rs = await Promise.all(
      Array.from({ length: 8 }, () =>
        idempotent(db, scope(key), async () => {
          runs++;
          await new Promise((r) => setTimeout(r, 50));
          return { id: randomUUID() };
        }),
      ),
    );
    expect(runs).toBe(1);
    expect(new Set(rs.map((r) => r.result.id)).size).toBe(1);
    expect((await idempotent(db, scope(key, { b: 2, a: 1 }), async () => ({ id: 'other' }))).replayed).toBe(
      true,
    );
    await expect(idempotent(db, scope(key, { a: 9 }), async () => ({}))).rejects.toMatchObject({
      code: 'IDEMPOTENCY_KEY_REUSED',
    });
  });
  it('a failed attempt leaves the key free to retry', async () => {
    const key = randomUUID();
    await expect(
      idempotent(db, scope(key), async () => {
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect((await idempotent(db, scope(key), async () => ({ ok: true }))).replayed).toBe(false);
  });
});

describe('outbox', () => {
  const event = (type: string) => ({
    aggregateType: 'test',
    aggregateId: randomUUID(),
    eventType: type,
    payload: {},
  });
  it('discards events of rolled-back work, retries failures, then dead-letters', async () => {
    const e = event('t.fail');
    await expect(
      withTx(db, async (tx) => {
        await emit(tx, e);
        throw new Error('rollback');
      }),
    ).rejects.toThrow();
    expect(await db.outboxEvent.count({ where: { aggregateId: e.aggregateId } })).toBe(0);
    const row = await db.outboxEvent.create({ data: e });
    for (let i = 0; i < 2; i++) {
      await db.outboxEvent.update({ where: { id: row.id }, data: { availableAt: new Date(0) } });
      await dispatchOutbox(
        db,
        async () => {
          throw new Error('down');
        },
        { maxAttempts: 2, only: ['test'] },
      );
    }
    expect(await db.outboxEvent.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({
      attempts: 2,
      lastError: 'down',
      deadAt: expect.any(Date),
      processedAt: null,
    });
  });
  it('parallel dispatchers never hand over the same event twice', async () => {
    const rows = await Promise.all(
      Array.from({ length: 30 }, () => db.outboxEvent.create({ data: event('t.parallel') })),
    );
    const seen: string[] = [];
    const run = () =>
      dispatchOutbox(
        db,
        async (e) => {
          seen.push(e.id);
        },
        { maxAttempts: 3, batch: 10, only: ['test'] },
      );
    await Promise.all([run(), run(), run(), run()]);
    await run();
    expect(seen.filter((id) => rows.some((r) => r.id === id)).length).toBe(30);
    expect(new Set(seen).size).toBe(seen.length);
  });
  it('one event that cannot be handed over does not hold up the others', async () => {
    const [bad, ...good] = await Promise.all(
      // Due since long ago: this computer's clock can be ahead of the database's.
      Array.from({ length: 5 }, () =>
        db.outboxEvent.create({ data: { ...event('t.mixed'), availableAt: new Date(0) } }),
      ),
    );
    await dispatchOutbox(
      db,
      async (e) => {
        if (e.id === bad!.id) throw new Error('down');
      },
      { maxAttempts: 3, only: ['test'] },
    );
    const state = async (id: string) => db.outboxEvent.findUniqueOrThrow({ where: { id } });
    expect(await state(bad!.id)).toMatchObject({
      attempts: 1,
      processedAt: null,
      deadAt: null,
      lastError: 'down',
    });
    for (const g of good)
      expect(await state(g.id)).toMatchObject({
        attempts: 1,
        processedAt: expect.any(Date),
        lastError: null,
      });
  });
  it('a consumer effect applies once however often the event is redelivered', async () => {
    const id = randomUUID();
    let n = 0;
    const rs = await Promise.all(
      [1, 2, 3].map(() =>
        consumeOnce(db, 'c', id, async () => {
          n++;
        }),
      ),
    );
    expect(rs.filter(Boolean)).toHaveLength(1);
    expect(n).toBe(1);
  });
  it('events committed while the worker is down are processed once after restart', async () => {
    const e = event('t.restart');
    const name = `test-${randomUUID()}`;
    const got: EventJob[] = [];
    const consumer = {
      name: 'restart',
      handles: (x: string) => x === 't.restart',
      effect: async (_: unknown, j: EventJob) => void got.push(j),
    };
    await (await startWorker(config, [consumer], { queueName: name, only: ['test'] })).stop();
    await withTx(db, (tx) => emit(tx, e));
    const w = await startWorker(config, [consumer], { queueName: name, only: ['test'] });
    for (let i = 0; i < 100 && !got.length; i++) await new Promise((r) => setTimeout(r, 50));
    await new Promise((r) => setTimeout(r, 300));
    await w.stop();
    expect(got.map((g) => g.aggregateId)).toEqual([e.aggregateId]);
  });
});

it('does not compile short queries to machine code', async () => {
  expect(await db.$queryRaw`SHOW jit`).toEqual([{ jit: 'off' }]);
});
