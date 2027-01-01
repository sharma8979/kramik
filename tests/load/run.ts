import '../env';
// One computer plays everybody, so each reader names an address of their own, as the web server in front would.
Object.assign(process.env, { API_PORT: '4180', LOG_LEVEL: 'warn', TRUST_PROXY_HOPS: '1' });
import { createDb, createRedis, digest, loadConfig, randomToken, type Db } from '@kramik/server';
import type { BookingView, HoldView, ListingView, Page } from '@kramik/shared';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { cpus, totalmem } from 'node:os';
import { io, type Socket } from 'socket.io-client';
import setup from '../global-setup';
import { testPhone } from '../integration/helpers';
import { fixedBody, holdBody, makeShop, slotIn, type Shop } from '../integration/shop';

/**
 * Measures the API and the worker as separate programs, against the disposable test database:
 *   pnpm test:load [seconds]
 * It writes test-results/load.json and prints a table. The targets come from the specification; they are goals to
 * measure, not promises, and the numbers belong to the computer they were measured on.
 */
const SECONDS = Number(process.argv[2] ?? 20);
const SHOPS = 300;
/** People who keep opening pages at the same time: a busy hour for a pilot, and far more than that. */
const CROWDS = [5, 20];
const API = 'http://127.0.0.1:4180/api/v1';
const ORIGIN = 'http://localhost:3100';

const times: Record<string, number[]> = {};
const failures: Record<string, number> = {};
const note = (name: string, ms: number) => (times[name] ??= []).push(ms);
const pct = (v: number[], p: number) =>
  v.length ? Math.round([...v].sort((a, b) => a - b)[Math.max(0, Math.ceil(v.length * p) - 1)]!) : null;
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface Person {
  id: string;
  cookie: string;
}
async function call<T>(name: string, path: string, o: { who?: Person; body?: object; from?: string } = {}) {
  const started = performance.now();
  const res = await fetch(`${API}${path}`, {
    method: o.body ? 'POST' : 'GET',
    headers: {
      'x-kramik-client': 'test',
      ...(o.body && { 'content-type': 'application/json', 'idempotency-key': randomUUID() }),
      ...(o.who && { cookie: o.who.cookie }),
      ...(o.from && { 'x-forwarded-for': o.from }),
    },
    body: o.body && JSON.stringify(o.body),
  });
  const json = (await res.json()) as { data: T; error?: { code: string } };
  note(name, performance.now() - started);
  // A refusal is quick, and would make the times look better than they are. Losing the race is the answer expected there.
  if (res.status >= 500 || (res.status >= 400 && name !== 'race')) failures[name] = (failures[name] ?? 0) + 1;
  return { status: res.status, data: json.data, code: json.error?.code };
}
async function session(db: Db, userId: string): Promise<Person> {
  const access = randomToken();
  await db.authSession.create({
    data: {
      userId,
      accessDigest: digest(access),
      accessExpiresAt: new Date(Date.now() + 3600_000),
      refreshDigest: digest(randomToken()),
      expiresAt: new Date(Date.now() + 3600_000),
    },
  });
  return { id: userId, cookie: `kramik_at=${access}` };
}
const people = (db: Db, n: number) =>
  Promise.all(
    Array.from({ length: n }, async () => {
      const { id } = await db.user.create({ data: { phone: testPhone(), name: 'Load Test' } });
      return session(db, id);
    }),
  );
const inTurn = async <T>(list: T[], width: number, fn: (x: T, i: number) => Promise<void>) => {
  let next = 0;
  await Promise.all(
    Array.from({ length: width }, async () => {
      while (next < list.length) {
        const i = next++;
        await fn(list[i]!, i);
      }
    }),
  );
};

/** A town of shops, spread over about 20 km. */
async function town(db: Db): Promise<Shop[]> {
  const shops: Shop[] = [];
  await inTurn(Array.from({ length: SHOPS }), 4, async (_, i) => {
    const s = await makeShop(db, { staff: [['cut', 'beard', 'colour'], ['cut']] });
    const at = { lng: 77.1 + (i % 20) * 0.01, lat: 28.5 + Math.floor(i / 20) * 0.012 };
    await db.$executeRaw`UPDATE branches SET location = ST_SetSRID(ST_MakePoint(${at.lng}, ${at.lat}), 4326)::geography,
      locality = ${`Area ${i % 30}`} WHERE id = ${s.branchId}::uuid`;
    shops.push(s);
  });
  await db.$executeRaw`ANALYZE`;
  return shops;
}
/** Search, a business page, free times and a live booking, asked by many people at once. */
async function reading(shops: Shop[], mine: { who: Person; id: string }[], readers: number) {
  const end = Date.now() + SECONDS * 1000;
  const any = <T>(v: T[]) => v[Math.floor(Math.random() * v.length)]!;
  await Promise.all(
    Array.from({ length: readers }, async (_, n) => {
      const from = `10.0.${readers}.${n + 1}`;
      while (Date.now() < end) {
        const place = `lat=${28.5 + Math.random() * 0.15}&lng=${77.1 + Math.random() * 0.18}`;
        await call<Page<ListingView>>(
          `search, ${readers} readers`,
          `/businesses?${place}&radiusKm=5&sort=${any(['best', 'wait', 'price'])}`,
          { from },
        );
        const s = any(shops);
        await call(`business page, ${readers} readers`, `/businesses/${s.businessId}`, { from });
        await call(
          `free times, ${readers} readers`,
          `/branches/${s.branchId}/availability?serviceIds=${s.services.cut}`,
          {
            from,
          },
        );
        const b = any(mine);
        await call(`live booking, ${readers} readers`, `/bookings/${b.id}`, { who: b.who, from });
        // A person looks at a page before opening the next one.
        await pause(200 + Math.random() * 400);
      }
    }),
  );
}
async function joining(shops: Shop[], who: Person[]) {
  const out: { who: Person; id: string; shop: Shop }[] = [];
  await inTurn(who, 6, async (p, i) => {
    const shop = shops[i % 12]!;
    const hold = await call<HoldView>('hold', '/booking-holds', { who: p, body: holdBody(shop) });
    const b = await call<BookingView>('confirm', '/bookings', { who: p, body: { holdId: hold.data.id } });
    if (b.status === 201) out.push({ who: p, id: b.data.id, shop });
  });
  return out;
}
/** Everybody wants the same quarter of an hour with the same person. */
async function race(db: Db, who: Person[]) {
  const shop = await makeShop(db);
  const at = slotIn(120);
  const holds = await Promise.all(
    who.map((p) => call<HoldView>('race', '/booking-holds', { who: p, body: fixedBody(shop, at) })),
  );
  const won = holds.flatMap((h, i) => (h.status === 201 ? [{ hold: h.data, p: who[i]! }] : []));
  const made = await Promise.all(
    won.map((w) => call('race', '/bookings', { who: w.p, body: { holdId: w.hold.id } })),
  );
  const [{ n }] = await db.$queryRaw<[{ n: number }]>`
    SELECT count(*)::int n FROM bookings WHERE branch_id = ${shop.branchId}::uuid AND status = 'SCHEDULED'`;
  return {
    asked: who.length,
    held: won.length,
    confirmed: made.filter((m) => m.status === 201).length,
    inDatabase: n,
  };
}
/** How long after a change is saved do the pages of the people waiting in that shop hear about it? */
async function pushing(db: Db, mine: { who: Person; id: string; shop: Shop }[]) {
  const sockets: Socket[] = [];
  const heard = new Map<string, number>();
  await inTurn(mine, 10, async (m) => {
    const s = io('http://127.0.0.1:4180', {
      path: '/api/v1/realtime',
      addTrailingSlash: false,
      transports: ['websocket'],
      extraHeaders: { cookie: m.who.cookie, origin: ORIGIN },
    });
    sockets.push(s);
    await new Promise<void>((ok, no) => (s.once('connect', () => ok()), s.once('connect_error', no)));
    await s.emitWithAck('watch', { kind: 'booking', id: m.id });
    s.on('event', () => {
      if (!heard.has(m.id)) heard.set(m.id, performance.now());
    });
  });
  let lost = 0;
  for (const shop of new Set(mine.map((m) => m.shop))) {
    const waiting = mine.filter((m) => m.shop === shop);
    const owner = await session(db, shop.ownerId);
    for (const step of ['call', 'check-in']) {
      heard.clear();
      const r = await call(step, `/provider/bookings/${waiting[0]!.id}/${step}`, { who: owner, body: {} });
      const saved = performance.now();
      if (r.status >= 400) throw new Error(`${step}: ${r.status} ${r.code}`);
      const all = () => waiting.every((m) => heard.has(m.id));
      for (const end = Date.now() + 15_000; !all() && Date.now() < end;) await pause(10);
      for (const m of waiting)
        if (heard.has(m.id)) note('live update', Math.max(0, heard.get(m.id)! - saved));
        else lost++;
    }
  }
  for (const s of sockets) s.disconnect();
  return { connected: sockets.length, lost };
}

/** The worker dies in the middle of the day. Bookings go on; what they caused is passed on once it is back. */
async function recovering(
  db: Db,
  shops: Shop[],
  who: Person[],
  worker: { stop: () => void; start: () => void },
) {
  const waiting = () => db.outboxEvent.count({ where: { processedAt: null, deadAt: null } });
  worker.stop();
  const made = (await joining(shops.slice(20), who)).length;
  const left = await waiting();
  const started = performance.now();
  worker.start();
  while ((await waiting()) && performance.now() - started < 120_000) await pause(100);
  const [{ twice }] = await db.$queryRaw<[{ twice: number }]>`
    SELECT count(*)::int twice FROM (SELECT 1 FROM notification_attempts WHERE status = 'DELIVERED'
      GROUP BY notification_id HAVING count(*) > 1) x`;
  return {
    bookedMeanwhile: made,
    eventsWaiting: left,
    secondsToCatchUp: Math.round((performance.now() - started) / 100) / 10,
    stillWaiting: await waiting(),
    messagesSentTwice: twice,
  };
}

const GOALS: Record<string, number> = {
  search: 500,
  'business page': 500,
  'free times': 500,
  'live booking': 500,
  confirm: 1000,
  'live update': 2000,
};
async function main() {
  await setup();
  const config = loadConfig();
  const db = createDb(config.DATABASE_URL);
  const redis = createRedis(config.REDIS_URL);
  const run = (f: string): ChildProcess =>
    spawn(process.execPath, [f], { env: process.env, stdio: ['ignore', 'inherit', 'inherit'] });
  const api = run('apps/api/dist/main.js');
  let work = run('apps/worker/dist/main.js');
  try {
    for (let i = 0; ; i++) {
      if (
        await fetch(`${API}/health/ready`)
          .then((r) => r.ok)
          .catch(() => false)
      )
        break;
      if (i > 120) throw new Error('The API did not start');
      await pause(500);
    }
    console.log(`Making ${SHOPS} shops…`);
    const shops = await town(db);
    const customers = await people(db, 60);
    console.log('Booking…');
    const mine = await joining(shops, customers);
    console.log('Racing for one place…');
    const raced = await race(db, customers.slice(0, 30));
    for (const readers of CROWDS) {
      console.log(`${readers} people reading for ${SECONDS} seconds…`);
      await reading(shops, mine, readers);
    }
    console.log('Live updates…');
    const live = await pushing(db, mine);
    console.log('Stopping the worker without warning…');
    const recovery = await recovering(db, shops, await people(db, 60), {
      stop: () => void work.kill('SIGKILL'),
      start: () => void (work = run('apps/worker/dist/main.js')),
    });
    const rows = Object.entries(times).map(([name, v]) => ({
      name,
      count: v.length,
      p50: pct(v, 0.5),
      p95: pct(v, 0.95),
      p99: pct(v, 0.99),
      goal: GOALS[name.split(',')[0]!] ?? null,
      failed: failures[name] ?? 0,
    }));
    const report = {
      at: new Date().toISOString(),
      computer: `${cpus().length} × ${cpus()[0]?.model.trim()}, ${Math.round(totalmem() / 2 ** 30)} GB`,
      shops: SHOPS,
      secondsPerCrowd: SECONDS,
      bookings: { asked: customers.length, made: mine.length },
      raceForOnePlace: raced,
      live,
      recovery,
      rows,
    };
    mkdirSync('test-results', { recursive: true });
    writeFileSync('test-results/load.json', JSON.stringify(report, null, 2));
    console.table(rows);
    console.log(JSON.stringify({ ...report, rows: undefined }, null, 2));
    if (
      raced.inDatabase !== 1 ||
      Object.keys(failures).length ||
      recovery.stillWaiting ||
      recovery.messagesSentTwice
    )
      process.exitCode = 1;
  } finally {
    for (const p of [api, work]) p.kill();
    redis.disconnect();
    await db.$disconnect();
  }
}
void main().catch((e: unknown) => {
  console.error(e);
  process.exit(1);
});
