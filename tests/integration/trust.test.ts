import { createDb, type Db } from '@kramik/server';
import type {
  AdminCase,
  AdminReview,
  BusinessDetail,
  ComplaintRow,
  ComplaintView,
  MoneyView,
  MyReview,
  NoticePage,
  Page,
  ReviewPage,
  ShopReviews,
} from '@kramik/shared';
import { seedId } from '../../prisma/seed';
import { startApi, config, testPhone, type Client } from './helpers';
import { act, actAs, addMember, book, bringIn, code, data, holdBody, makeShop, pinOf } from './shop';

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
const kramik = async (role: string) =>
  signedIn(
    (
      await db.user.create({
        data: { phone: testPhone(), name: role, memberships: { create: { roleId: seedId(`role:${role}`) } } },
      })
    ).id,
  );
const open = async () => {
  const shop = await makeShop(db);
  return { shop, staff: await signedIn(shop.ownerId) };
};
/** A finished visit, with the whole way through the shop. */
const visit = async (shop: Awaited<ReturnType<typeof makeShop>>, staff: Client, c: Client) => {
  const { id } = await book(c, holdBody(shop));
  await bringIn(staff, id);
  data(await act(staff, id, 'start', { pin: await pinOf(c, id) }));
  data(await act(staff, id, 'complete', { outcome: 'DONE' }));
  return id;
};
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

describe('reviews', () => {
  it('come only from finished visits, once each, and keep every version', async () => {
    const { shop, staff } = await open();
    const [c, stranger] = [await signedIn(), await signedIn()];
    const early = await book(c, holdBody(shop));
    expect((await c.post(`/bookings/${early.id}/review`, { rating: 5 })).status).toBe(409);
    data(await c.post(`/bookings/${early.id}/cancel`, { acceptedFeeMinor: 0 }));
    expect((await c.post(`/bookings/${early.id}/review`, { rating: 1 })).status).toBe(409);
    const id = await visit(shop, staff, c);
    expect((await stranger.post(`/bookings/${id}/review`, { rating: 5 })).status).toBe(404);
    expect((await staff.post(`/bookings/${id}/review`, { rating: 5 })).status).toBe(404);
    expect((await c.post(`/bookings/${id}/review`, { rating: 0 })).status).toBe(422);
    const both = await Promise.all([
      c.post(`/bookings/${id}/review`, { rating: 2, comment: 'Slow' }),
      c.post(`/bookings/${id}/review`, { rating: 2, comment: 'Slow' }),
    ]);
    expect(both.map((r) => r.status)).toEqual([201, 201]);
    const mine = data<MyReview>(await c.get(`/bookings/${id}/review`));
    data(await c.patch(`/reviews/${mine.review!.id}`, { rating: 3, comment: 'Slow but friendly' }));
    expect((await stranger.patch(`/reviews/${mine.review!.id}`, { rating: 1 })).status).toBe(404);
    const page = data<ReviewPage>(await api.client().get(`/businesses/${shop.businessId}/reviews`));
    expect(page.summary).toEqual({ average: 3, count: 1, stars: [0, 0, 1, 0, 0] });
    // Only a first name is public.
    expect(page.items).toMatchObject([{ author: 'Asha', rating: 3, edited: true }]);
    expect(await db.reviewVersion.count({ where: { reviewId: mine.review!.id } })).toBe(2);
    const past = new Date(Date.now() - 31 * 86_400_000);
    await db.booking.update({ where: { id }, data: { startedAt: past, completedAt: past } });
    expect((await c.post(`/bookings/${id}/review`, { rating: 5 })).status).toBe(409);
  });

  it('cannot be written by the shop about itself', async () => {
    const { shop, staff } = await open();
    const c = await signedIn(await addMember(db, shop, 'receptionist'));
    const id = await visit(shop, staff, c);
    expect((await c.post(`/bookings/${id}/review`, { rating: 5 })).status).toBe(409);
  });

  it('can be answered and reported by the shop, but only Kramik hides one, for a published reason', async () => {
    const { shop, staff } = await open();
    const [other, c] = [await open(), await signedIn()];
    const id = await visit(shop, staff, c);
    data(await c.post(`/bookings/${id}/review`, { rating: 1, comment: 'Call him on 98xxxx' }), 201);
    const list = `/provider/businesses/${shop.businessId}/reviews`;
    const [r] = data<ShopReviews>(await staff.get(list)).items;
    expect((await other.staff.get(list)).status).toBe(404);
    expect((await other.staff.post(`/provider/reviews/${r!.id}/response`, { text: 'Lies' })).status).toBe(
      404,
    );
    data(await staff.post(`/provider/reviews/${r!.id}/response`, { text: 'We are sorry.' }));
    // "I do not like it" is not a reason that can be chosen.
    expect((await staff.post(`/reviews/${r!.id}/report`, { reason: 'NEGATIVE' })).status).toBe(422);
    data(await staff.post(`/reviews/${r!.id}/report`, { reason: 'PRIVATE_DETAILS', note: 'A phone number' }));
    expect((await staff.post(`/reviews/${r!.id}/report`, { reason: 'SPAM' })).status).toBe(409);
    const shown = () =>
      api
        .client()
        .get(`/businesses/${shop.businessId}/reviews`)
        .then((x) => data<ReviewPage>(x));
    expect((await shown()).items).toMatchObject([{ rating: 1, response: 'We are sorry.' }]);

    const support = await kramik('support_agent');
    expect((await staff.get('/admin/reviews')).status).toBe(403);
    const reported = data<Page<AdminReview>>(await support.get('/admin/reviews?limit=50')).items;
    expect(reported.find((x) => x.id === r!.id)).toMatchObject({
      reports: [{ reason: 'PRIVATE_DETAILS', byShop: true }],
    });
    const decide = (body: object) => support.post(`/admin/reviews/${r!.id}/decision`, body);
    expect((await decide({ action: 'HIDE', note: 'They asked for it' })).status).toBe(422);
    data(await decide({ action: 'HIDE', fault: 'PRIVATE_DETAILS', note: 'Contains a phone number' }));
    expect(await shown()).toMatchObject({ items: [], summary: { count: 0, average: null } });
    // The writer is told why, and cannot bring it back by writing it again.
    expect(data<MyReview>(await c.get(`/bookings/${id}/review`))).toMatchObject({
      allowed: false,
      review: { hidden: 'PRIVATE_DETAILS' },
    });
    expect((await c.post(`/bookings/${id}/review`, { rating: 1 })).status).toBe(409);
    expect(await db.auditEvent.count({ where: { targetId: r!.id, action: 'review.hidden' } })).toBe(1);
  });
});

describe('complaints', () => {
  const write = (c: Client, body: object) =>
    c.post('/complaints', { message: 'They charged me twice for one visit', ...body });

  it('go from the customer to the shop and Kramik, to a decision, an appeal and an end', async () => {
    const { shop, staff } = await open();
    const [c, stranger] = [await signedIn(), await signedIn()];
    const bookingId = await visit(shop, staff, c);
    data(
      await staff.keyed(`/provider/bookings/${bookingId}/payments`, { amountMinor: 15_000, means: 'UPI' }),
      201,
    );
    const both = await Promise.all([
      write(c, { category: 'PAYMENT', bookingId }),
      write(c, { category: 'PAYMENT', bookingId }),
    ]);
    const { id } = data<ComplaintView>(both[0], 201);
    expect((await stranger.get(`/complaints/${id}`)).status).toBe(404);
    expect((await write(stranger, { category: 'PAYMENT', bookingId })).status).toBe(404);
    // The shop reads it and answers; another shop knows nothing of it.
    const other = await open();
    expect((await other.staff.get(`/provider/complaints/${id}`)).status).toBe(404);
    data(
      await staff.post(`/provider/complaints/${id}/messages`, { message: 'We will check our records' }),
      201,
    );

    const [support, support2, finance] = [
      await kramik('support_agent'),
      await kramik('support_agent'),
      await kramik('finance_agent'),
    ];
    const step = (who: Client, body: object) => who.post(`/admin/cases/${id}/actions`, body);
    expect((await step(support, { action: 'REPLY', message: 'We are looking into it' })).status).toBe(409);
    data(await step(support, { action: 'TAKE' }));
    expect((await step(support2, { action: 'RESOLVE', message: 'Nothing was wrong here' })).status).toBe(409);
    data(await step(support, { action: 'NOTE', message: 'Third complaint about them' }));
    data(
      await step(support, {
        action: 'REPLY',
        message: 'Please send the message from your bank',
        waitForCustomer: true,
      }),
    );
    const seen = data<ComplaintView>(await c.get(`/complaints/${id}`));
    expect(seen.status).toBe('AWAITING_CUSTOMER');
    expect(JSON.stringify(seen)).not.toContain('Third complaint');
    expect(JSON.stringify(data(await staff.get(`/provider/complaints/${id}`)))).not.toContain(
      'Third complaint',
    );
    expect(data<NoticePage>(await c.get('/notifications')).items[0]).toMatchObject({
      type: 'CASE_REPLY',
      data: { caseId: id },
    });
    const sent = data<ComplaintView>(await c.upload(`/complaints/${id}/files`, {}, PNG, 'bank.png'), 201);
    const file = sent.events.at(-1)!;
    expect(file).toMatchObject({ hasFile: true, by: 'CUSTOMER' });
    expect((await c.upload(`/complaints/${id}/files`, {}, Buffer.from('<script>'), 'x.png')).status).toBe(
      422,
    );
    expect((await c.get(`/complaints/${id}/files/${file.id}`)).status).toBe(200);
    expect((await stranger.get(`/complaints/${id}/files/${file.id}`)).status).toBe(404);
    expect((await support.get(`/admin/cases/${id}/files/${file.id}`)).status).toBe(200);
    expect(await db.auditEvent.count({ where: { targetId: id, action: 'case.file_viewed' } })).toBe(1);

    // Only finance decides about money, and never more than was paid.
    expect(
      (await step(support, { action: 'REFUND', amountMinor: 5_000, message: 'Half of it back' })).status,
    ).toBe(403);
    expect(
      (await step(finance, { action: 'REFUND', amountMinor: 15_001, message: 'All and more' })).status,
    ).toBe(409);
    data(
      await step(finance, { action: 'REFUND', amountMinor: 5_000, message: 'One part was charged twice' }),
    );
    expect(data<MoneyView>(await c.get(`/bookings/${bookingId}/payments`))).toMatchObject({
      refundPendingMinor: 5_000,
    });

    data(await step(support, { action: 'RESOLVE', message: 'You get 50 rupees back' }));
    expect((await c.post(`/complaints/${id}/messages`, { message: 'But I want more' })).status).toBe(409);
    data(await c.post(`/complaints/${id}/appeal`, { message: 'It was charged three times' }), 201);
    expect((await step(support, { action: 'TAKE' })).status).toBe(409); // someone else must look
    data(await step(support2, { action: 'TAKE' }));
    data(await step(support2, { action: 'RESOLVE', message: 'The records show two charges' }));
    expect((await c.post(`/complaints/${id}/appeal`, { message: 'Once more please' })).status).toBe(409);
    const all = data<AdminCase>(await support2.get(`/admin/cases/${id}`));
    expect(all.booking).toMatchObject({
      paidMinor: 15_000,
      refundableMinor: 10_000,
      startedWithoutPin: false,
    });
    expect(all.events.length).toBeGreaterThan(9);
    // What was said can never be changed.
    await expect(
      db.caseEvent.updateMany({ where: { complaintId: id }, data: { message: 'x' } }),
    ).rejects.toThrow();
  });

  it('about private matters stay between the customer and Kramik', async () => {
    const { shop, staff } = await open();
    const c = await signedIn();
    const id = data<ComplaintView>(
      await write(c, {
        category: 'PRIVACY',
        businessId: shop.businessId,
        message: 'Staff read out my number',
      }),
      201,
    ).id;
    expect((await staff.get(`/provider/complaints/${id}`)).status).toBe(404);
    const list = data<Page<ComplaintRow>>(
      await staff.get(`/provider/businesses/${shop.businessId}/complaints`),
    );
    expect(list.items).toEqual([]);
    const support = await kramik('support_agent');
    data(await support.post(`/admin/cases/${id}/actions`, { action: 'TAKE' }));
    data(
      await support.post(`/admin/cases/${id}/actions`, {
        action: 'ASK_SHOP',
        message: 'How do you call people in?',
      }),
    );
    const theirs = data<ComplaintView>(await staff.get(`/provider/complaints/${id}`));
    // The shop sees the question, not what the customer wrote.
    expect(theirs.events).toHaveLength(1);
    expect(JSON.stringify(theirs)).not.toContain('read out');
    data(await staff.post(`/provider/complaints/${id}/messages`, { message: 'By token number only' }), 201);
    expect(JSON.stringify(data(await c.get(`/complaints/${id}`)))).not.toContain('By token number');
  });

  it('need an account or a booking', async () => {
    const res = await write(api.client(), { category: 'APP' });
    expect([401, 403]).toContain(res.status);
  });
});

it('shows how reliable a shop is only once there are enough visits', async () => {
  const { shop, staff } = await open();
  const c = await signedIn();
  const read = async () => data<BusinessDetail>(await c.get(`/businesses/${shop.businessId}`)).reliability;
  const id = await visit(shop, staff, c);
  expect(await read()).toMatchObject({ completed: { value: null, n: 1 }, minSample: 10 });
  const {
    id: _,
    queueEntry,
    bookingItems,
    ...b
  } = await db.booking.findUniqueOrThrow({
    where: { id },
    include: { queueEntry: true, bookingItems: true },
  });
  void bookingItems;
  for (let i = 0; i < 9; i++)
    await db.booking.create({
      data: {
        ...b,
        holdId: null,
        reference: `REL${shop.branchId.slice(0, 8)}${i}`,
        queueEntry: {
          create: {
            branchId: shop.branchId,
            queueDate: queueEntry!.queueDate,
            tokenNumber: 100 + i,
            orderKey: BigInt(i),
          },
        },
      } as never,
    });
  expect(await read()).toMatchObject({ completed: { value: 100, n: 10 } });
  expect(code(await api.client().get(`/businesses/${seedId('nothing')}/reviews`))).toBe('NOT_FOUND');
});
