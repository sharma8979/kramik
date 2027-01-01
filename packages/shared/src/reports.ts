import { z } from 'zod';
import { uuid } from './contracts';

const when = z.iso.datetime();
const count = z.number().int();
const paise = z.number().int();
const DAY = 86_400_000;

/** Whole days in the shop's own time zone, both ends included. */
export const reportQuery = z
  .object({
    from: z.iso.date().optional(),
    to: z.iso.date().optional(),
    serviceId: uuid.optional(),
    staffId: uuid.optional(),
  })
  .refine((v) => !v.from || !v.to || v.from <= v.to, { path: ['to'], message: 'The end is before the start' })
  .refine((v) => !v.from || !v.to || Date.parse(v.to) - Date.parse(v.from) <= 92 * DAY, {
    path: ['to'],
    message: 'Choose at most 92 days',
  });
export type ReportQuery = z.output<typeof reportQuery>;

/** `value` is null when there are too few visits to say anything. `n` always says how many there were. */
export const measured = z.object({ value: z.number().nullable(), n: count });
export type Measured = z.infer<typeof measured>;
export const reportView = z.object({
  branch: z.object({
    id: uuid,
    name: z.string(),
    businessName: z.string(),
    timezone: z.string(),
    isDemo: z.boolean(),
  }),
  from: z.iso.date(),
  to: z.iso.date(),
  now: when,
  minSample: count,
  filters: z.object({
    services: z.array(z.object({ id: uuid, name: z.string(), nameHi: z.string().nullable() })),
    staff: z.array(z.object({ id: uuid, name: z.string() })),
  }),
  counts: z.object({
    booked: count,
    completed: count,
    cancelled: count,
    noShow: count,
    open: count,
    /** By how they came in. */
    online: count,
    walkIn: count,
    qr: count,
  }),
  /** Only shown to people who may see money. */
  money: z
    .object({
      serviceValueMinor: paise,
      feesMinor: paise,
      paidOnlineMinor: paise,
      paidAtShopMinor: paise,
      refundedMinor: paise,
      refundPendingMinor: paise,
      dueMinor: paise,
      settledMinor: paise,
    })
    .nullable(),
  days: z.array(
    z.object({ date: z.iso.date(), completed: count, cancelled: count, noShow: count, open: count }),
  ),
  /** Visits that began in each hour of the working day. After midnight the hours count on: 25 is 1 am. */
  hours: z.array(z.object({ hour: count, visits: count })),
  weekdays: z.array(z.object({ day: count, visits: count })),
  services: z.array(
    z.object({
      id: uuid,
      name: z.string(),
      nameHi: z.string().nullable(),
      completed: count,
      plannedMin: measured,
      medianMin: measured,
      /** Eight of ten visits were done within this time. */
      p80Min: measured,
    }),
  ),
  staff: z.array(
    z.object({
      id: uuid,
      name: z.string(),
      completed: count,
      busyMinutes: count,
      shiftMinutes: count,
    }),
  ),
  quality: z.object({
    /** Share of visits that began inside the range told on joining. */
    withinEstimate: measured,
    /** Median minutes between the expected and the real start, without sign. */
    estimateMissMin: measured,
    /** Share of appointments that began no more than 10 minutes late. */
    onTime: measured,
    waitMedianMin: measured,
    withoutPin: measured,
    repeat: measured,
    rating: measured,
  }),
});
export type ReportView = z.infer<typeof reportView>;

/** What the public page may say about how well a shop keeps its word. Last 90 days. */
export const reliabilityView = z.object({
  days: count,
  minSample: count,
  onTime: measured,
  withinEstimate: measured,
  completed: measured,
});
export type ReliabilityView = z.infer<typeof reliabilityView>;
