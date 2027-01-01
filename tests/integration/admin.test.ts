import { createDb, csvCell, signal, type Db } from '@kramik/server';
import type {
  AdminBooking,
  AdminBookingRow,
  AdminOverview,
  BusinessStatusResult,
  CustomerRow,
  FlagsView,
  HealthView,
  Me,
  Page,
  PlatformStaffRow,
  ReportView,
  RiskSignal,
  TimeSaved,
} from '@kramik/shared';
import { seedId } from '../../prisma/seed';
import { config, startApi, testPhone, type Client } from './helpers';
import { act, actAs, addMember, book, bringIn, data, holdBody, makeShop, pinOf, type Shop } from './shop';

let api: Awaited<ReturnType<typeof startApi>>;
let db: Db;
beforeAll(async () => {
  api = await startApi();
  db = createDb(config.DATABASE_URL);
});
afterAll(async () => {
  await api.app.close();
  await db.$disconnect();
});
const signedIn = async (userId?: string): Promise<Client> => {
  const c = api.client();
  await actAs(db, c, userId);
  return c;
};
const person = async (role?: string) => {
  const phone = testPhone();
  const { id } = await db.user.create({
    data: {
      phone,
      name: role ?? 'Plain Person',
      ...(role ? { memberships: { create: { roleId: seedId(`role:${role}`) } } } : {}),
    },
  });
  return { id, phone, c: await signedIn(id) };
};
const open = async () => {
  const shop = await makeShop(db);
  return { shop, staff: await signedIn(shop.ownerId) };
};
const visit = async (shop: Shop, staff: Client, c: Client, serviceIds = [shop.services.cut]) => {
  const { id } = await book(c, holdBody(shop, { serviceIds }));
  await bringIn(staff, id);
  data(await act(staff, id, 'start', { pin: await pinOf(c, id) }));
  data(await act(staff, id, 'complete', { outcome: 'DONE' }));
  return id;
};

describe('reports', () => {
  it('match the bookings and the money behind them', async () => {
    const { shop, staff } = await open();
    const [a, b] = [await signedIn(), await signedIn()];
    const done = [await visit(shop, staff, a), await visit(shop, staff, b, [shop.services.beard])];
    const gone = await book(a, holdBody(shop));
    data(await a.post(`/bookings/${gone.id}/cancel`, { acceptedFeeMinor: 0 }));
    await book(b, holdBody(shop));
    data(
      await staff.keyed(`/provider/bookings/${done[0]}/payments`, { amountMinor: 15_000, means: 'CASH' }),
      201,
    );
    data(
      await staff.keyed(`/provider/bookings/${done[0]}/refund`, { amountMinor: 5_000, note: 'Not happy' }),
      201,
    );
    const path = `/provider/branches/${shop.branchId}/reports`;
    const r = data<ReportView>(await staff.get(path));
    expect(r.counts).toEqual({
      booked: 4,
      completed: 2,
      cancelled: 1,
      noShow: 0,
      open: 1,
      online: 4,
      walkIn: 0,
      qr: 0,
    });
    expect(r.days).toHaveLength(30);
    expect(r.days.at(-1)).toMatchObject({ completed: 2, cancelled: 1, open: 1 });
    expect(r.money).toMatchObject({
      serviceValueMinor: 23_000,
      paidAtShopMinor: 15_000,
      refundPendingMinor: 5_000,
      refundedMinor: 0,
      dueMinor: 8_000,
    });
    // Two visits say nothing about how long a cut takes.
    expect(r.services.find((s) => s.name === 'cut')).toMatchObject({
      completed: 1,
      medianMin: { value: null, n: 1 },
    });
    const only = data<ReportView>(await staff.get(`${path}?serviceId=${shop.services.beard}`));
    expect(only.counts).toMatchObject({ booked: 1, completed: 1 });
    expect((await staff.get(`${path}?from=2026-01-01&to=2026-12-31`)).status).toBe(422);

    // A manager sees the work, not the takings.
    const manager = await signedIn(await addMember(db, shop, 'branch_manager'));
    expect(data<ReportView>(await manager.get(path)).money).toBeNull();
    expect((await manager.get(`${path}.csv`)).text).not.toContain('Paid (INR)');
    const reception = await signedIn(await addMember(db, shop, 'receptionist'));
    expect((await reception.get(path)).status).toBe(403);
    const other = await open();
    expect((await other.staff.get(path)).status).toBe(404);

    const file = await staff.get(`${path}.csv`);
    const lines = file.text.trim().split('\r\n');
    expect(lines).toHaveLength(5);
    expect(lines[0]).toContain('Paid (INR)');
    expect(file.text).not.toMatch(/Asha|\+91/);
    expect(await db.auditEvent.count({ where: { action: 'report.exported', branchId: shop.branchId } })).toBe(
      2,
    );
  });

  it('never write a cell that a spreadsheet would run', () => {
    expect(csvCell('=HYPERLINK("http://x")')).toBe('"\'=HYPERLINK(""http://x"")"');
    expect(csvCell('@SUM(A1)')).toBe("'@SUM(A1)");
    expect(csvCell('-50.00')).toBe('-50.00');
    expect(csvCell(null)).toBe('');
  });
});

describe('running Kramik', () => {
  it('gives each role only its own pages', async () => {
    const [admin, support, finance, checker, nobody] = [
      await person('platform_admin'),
      await person('support_agent'),
      await person('finance_agent'),
      await person('verification_reviewer'),
      await person(),
    ];
    const status = async (c: Client, paths: string[]) =>
      Promise.all(paths.map((p) => c.get(`/admin/${p}`).then((r) => r.status)));
    const paths = [
      'overview',
      'bookings',
      'customers',
      'cases',
      'reviews',
      'finance',
      'flags',
      'staff',
      'health',
      'risk',
    ];
    expect(await status(admin.c, paths)).toEqual([200, 200, 200, 403, 403, 403, 200, 200, 200, 200]);
    expect(await status(support.c, paths)).toEqual([403, 200, 200, 200, 200, 403, 403, 403, 403, 403]);
    expect(await status(finance.c, paths)).toEqual([403, 403, 403, 200, 403, 200, 403, 403, 403, 403]);
    expect(await status(checker.c, paths)).toEqual(Array(10).fill(403));
    expect(await status(nobody.c, paths)).toEqual(Array(10).fill(403));
    expect(await status(api.client(), paths)).toEqual(Array(10).fill(401));
  });

  it('counts what is really there and says when the worker is silent', async () => {
    const { c } = await person('platform_admin');
    const { shop, staff } = await open();
    await visit(shop, staff, await signedIn());
    await db.systemSignal.deleteMany({ where: { key: 'worker' } });
    const o = data<AdminOverview>(await c.get('/admin/overview'));
    expect(o.totals.customers).toBeGreaterThan(0);
    expect(o.bookings).toHaveLength(14);
    expect(o.demoIncluded).toBe(true);
    expect(o.alerts.map((a) => a.key)).toContain('WORKER_SILENT');
    await signal(db, 'worker');
    const h = data<HealthView>(await c.get('/admin/health'));
    expect(h.parts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: 'DATABASE', ok: true }),
        expect.objectContaining({ key: 'WORKER', ok: true }),
        // Nothing has made a backup, so it must not look as if one existed.
        expect.objectContaining({ key: 'BACKUP', ok: null }),
      ]),
    );
    expect(h.adapters).toMatchObject({ payments: 'simulator', sms: 'dev' });
    expect(h.requests.perMinute).toBeGreaterThan(0);
    data<RiskSignal[]>(await c.get('/admin/risk'));
  });

  it('finds a booking, cancels it with a reason and shows no more of the person than needed', async () => {
    const { c, id: adminId } = await person('platform_admin');
    const support = await person('support_agent');
    const { shop } = await open();
    const who = await person();
    const b = await book(who.c, holdBody(shop));
    const search = async (q: string) =>
      data<Page<AdminBookingRow>>(await c.get(`/admin/bookings?q=${encodeURIComponent(q)}`)).items;
    const { reference } = await db.booking.findUniqueOrThrow({ where: { id: b.id } });
    expect((await search(reference))[0]).toMatchObject({ id: b.id, status: 'WAITING' });
    expect((await search(who.phone.slice(3)))[0]).toMatchObject({ id: b.id });
    expect(JSON.stringify(await search(reference))).not.toContain(who.phone.slice(3));
    const cancel = (by: Client, body: object) => by.post(`/admin/bookings/${b.id}/cancel`, body);
    expect((await cancel(support.c, { reason: 'Shop has closed down' })).status).toBe(403);
    expect((await cancel(c, { reason: 'x' })).status).toBe(422);
    expect(data<AdminBooking>(await cancel(c, { reason: 'Shop has closed down' }))).toMatchObject({
      status: 'CANCELLED',
      canCancel: false,
    });
    expect(
      await db.auditEvent.count({
        where: { targetId: b.id, action: 'booking.cancelled_by_admin', actorId: adminId },
      }),
    ).toBe(1);
  });

  it('blocks and restores an account, which ends its sessions at once', async () => {
    const admin = await person('platform_admin');
    const who = await person();
    const rows = data<Page<CustomerRow>>(await admin.c.get(`/admin/customers?q=${who.phone.slice(3)}`)).items;
    expect(rows).toMatchObject([{ id: who.id, status: 'ACTIVE' }]);
    const set = (id: string, what: string) =>
      admin.c.post(`/admin/customers/${id}/${what}`, { reason: 'Abusive calls' });
    data(await set(who.id, 'suspend'));
    expect((await who.c.get('/me')).status).toBe(401);
    expect((await set(who.id, 'suspend')).status).toBe(409);
    expect((await set(admin.id, 'suspend')).status).toBe(409);
    data(await set(who.id, 'restore'));
    data(await (await signedIn(who.id)).get('/me'));
  });

  it('hides a suspended shop, and can cancel what was booked there', async () => {
    const admin = await person('platform_admin');
    const { shop } = await open();
    const c = await signedIn();
    const b = await book(c, holdBody(shop));
    const set = async (body: object) =>
      data<BusinessStatusResult>(await admin.c.post(`/admin/businesses/${shop.businessId}/status`, body));
    expect(await set({ action: 'SUSPEND', reason: 'Checking a complaint' })).toMatchObject({
      cancelled: 0,
      open: 1,
    });
    expect((await c.get(`/businesses/${shop.businessId}`)).status).toBe(404);
    await set({ action: 'REACTIVATE', reason: 'All was fine' });
    expect(await set({ action: 'SUSPEND', reason: 'Fake address', cancelOpen: true })).toMatchObject({
      cancelled: 1,
      open: 0,
    });
    expect((await db.booking.findUniqueOrThrow({ where: { id: b.id } })).status).toBe('CANCELLED');
  });

  it('moves a business to a new owner', async () => {
    const admin = await person('platform_admin');
    const { shop, staff } = await open();
    const buyer = await person();
    const move = (phone: string) =>
      admin.c.post(`/admin/businesses/${shop.businessId}/transfer`, { phone, reason: 'The shop was sold' });
    expect((await move(testPhone())).status).toBe(409);
    data(await move(buyer.phone));
    const path = `/provider/branches/${shop.branchId}/reports`;
    expect((await staff.get(path)).status).toBe(404);
    expect((await buyer.c.get(path)).status).toBe(200);
  });

  it('gives and takes roles, but never the last administrator', async () => {
    const admin = await person('platform_admin');
    const who = await person();
    const list = data<PlatformStaffRow[]>(
      await admin.c.post('/admin/staff', { phone: who.phone, role: 'support_agent' }),
      201,
    );
    expect((await admin.c.post('/admin/staff', { phone: who.phone, role: 'support_agent' })).status).toBe(
      409,
    );
    expect((await who.c.get('/admin/cases')).status).toBe(200);
    expect((await who.c.post('/admin/staff', { phone: who.phone, role: 'platform_admin' })).status).toBe(403);
    const row = list.find((x) => x.phoneMasked?.endsWith(who.phone.slice(-4)) && x.role === 'support_agent')!;
    data(await admin.c.del(`/admin/staff/${row.id}`));
    expect((await who.c.get('/admin/cases')).status).toBe(403);
  });

  it('lists ideas that are not built as what they are', async () => {
    const { c } = await person('platform_admin');
    const f = data<FlagsView>(await c.get('/admin/flags'));
    expect(f.features).toMatchObject([{ key: 'online_payments', simulated: true }]);
    expect(f.proposals).toContain('commission');
    expect((await c.post('/admin/flags/commission', { enabled: true, reason: 'Let us try' })).status).toBe(
      422,
    );
  });
});

describe('own data', () => {
  it('can be taken out, and holds nothing about others', async () => {
    const { shop, staff } = await open();
    const [a, b] = [await person(), await person()];
    await visit(shop, staff, a.c);
    await visit(shop, staff, b.c);
    const res = await a.c.post('/me/export');
    expect(res.headers['content-disposition']).toContain('attachment');
    const text = res.text ?? JSON.stringify(res.body);
    expect(text).toContain(a.phone);
    expect(text).not.toContain(b.phone);
    expect(text).not.toMatch(/digest|pin_|ciphertext/i);
    await db.authSession.updateMany({
      where: { userId: a.id },
      data: { createdAt: new Date(Date.now() - 3600_000) },
    });
    expect((await a.c.post('/me/export')).status).toBe(403);
  });

  it('is erased with the account, while the books of the shop stay', async () => {
    const { shop, staff } = await open();
    const who = await person();
    const id = await visit(shop, staff, who.c);
    const waiting = await book(who.c, holdBody(shop));
    expect((await who.c.post('/me/erase', { confirm: 'yes' })).status).toBe(422);
    expect((await who.c.post('/me/erase', { confirm: 'DELETE' })).status).toBe(409);
    data(await who.c.post(`/bookings/${waiting.id}/cancel`, { acceptedFeeMinor: 0 }));
    expect((await staff.post('/me/erase', { confirm: 'DELETE' })).status).toBe(409);
    data(await who.c.post('/me/erase', { confirm: 'DELETE' }));
    expect((await who.c.get('/me')).status).toBe(401);
    expect(await db.user.findUniqueOrThrow({ where: { id: who.id } })).toMatchObject({
      status: 'DELETED',
      name: null,
      phone: null,
    });
    expect((await db.booking.findUniqueOrThrow({ where: { id } })).status).toBe('COMPLETED');
    // The number is free again, and brings nothing back.
    const again = await db.user.create({ data: { phone: who.phone } });
    const c = await signedIn(again.id);
    expect(data<Me>(await c.get('/me'))).toMatchObject({ name: null });
    expect(data<Page<object>>(await c.get('/me/bookings')).items).toEqual([]);
  });

  it('shows the time saved as an estimate, only for turns taken from elsewhere', async () => {
    const { shop, staff } = await open();
    const who = await person();
    const id = await visit(shop, staff, who.c);
    await db.$executeRaw`UPDATE bookings SET created_at = checked_in_at - interval '40 minutes' WHERE id = ${id}::uuid`;
    expect(data<TimeSaved>(await who.c.get('/me/time-saved'))).toMatchObject({ visits: 1, minutes: 40 });
  });
});
