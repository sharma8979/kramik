import { createDb, createRedis, EICAR } from '@kramik/server';
import type { BranchSetupView, ProviderBusinessView, VerificationDetail } from '@kramik/shared';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { seedId } from '../../prisma/seed';
import { config, startApi, testPhone, type Client } from './helpers';

const db = createDb(config.DATABASE_URL);
const redis = createRedis(config.REDIS_URL);
let api: Awaited<ReturnType<typeof startApi>>;
let admin: Client;
const PDF = Buffer.from('%PDF-1.4\n% fictional test document\n');
const WEEK = Object.fromEntries(
  ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((d) => [d, [['09:00', '18:00']]]),
);
const place = {
  name: 'Main',
  addressLine: '1 Test Road',
  locality: 'Adyar',
  city: 'Chennai',
  pinCode: '600020',
  lat: 13.0012,
  lng: 80.2565,
};
const terms = (rupees: number) => ({
  pricing: { mode: 'FIXED', priceMinor: rupees * 100 },
  durationMin: 20,
  durationLowMin: 15,
  durationHighMin: 30,
  requiredResourceTypes: ['STAFF'],
});
const data = <T>(r: { body: unknown }) => (r.body as { data: T }).data;
const today = () => new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
const person = async () => {
  const c = api.client();
  const phone = testPhone();
  await c.signIn(phone, redis);
  return Object.assign(c, { phone });
};
const register = async (owner: Client, categorySlug = 'salons', extra: object = {}) =>
  data<{ businessId: string; branchId: string }>(
    await owner
      .post('/provider/businesses', {
        name: 'Test Salon',
        categorySlug,
        description: 'A test salon',
        branch: { ...place, ...extra },
      })
      .expect(201),
  );
/** Completes one branch: hours, a service, a person and a schedule. */
async function fit(owner: Client, branchId: string) {
  await owner.patch(`/provider/branches/${branchId}`, { openingRules: WEEK }).expect(200);
  let v = data<BranchSetupView>(
    await owner.post('/provider/services', { branchId, name: 'Haircut', terms: terms(150) }).expect(201),
  );
  const serviceId = v.services[0]!.id;
  v = data<BranchSetupView>(
    await owner
      .post('/provider/staff', { branchId, displayName: 'Asha', serviceIds: [serviceId] })
      .expect(201),
  );
  const resource = v.resources[0]!;
  await owner
    .post('/provider/shifts', { resourceId: resource.id, from: today(), weeks: 2, hours: WEEK })
    .expect(200);
  return { serviceId, resourceId: resource.id, staffId: resource.staffId! };
}
const documents = async (owner: Client, businessId: string, kinds = ['IDENTITY', 'BUSINESS_PROOF']) => {
  for (const kind of kinds)
    await owner.upload(`/provider/businesses/${businessId}/evidence`, { kind }, PDF).expect(201);
};
const pendingCase = async (businessId: string) =>
  (await db.verificationCase.findFirstOrThrow({ where: { businessId, status: 'PENDING' } })).id;
const APPROVE = { decision: 'APPROVE', identityChecked: true, addressChecked: true };
/** A listed business, made only through the public API. */
async function verified() {
  const owner = await person();
  const ids = await register(owner);
  const parts = await fit(owner, ids.branchId);
  await documents(owner, ids.businessId);
  await owner.post(`/provider/businesses/${ids.businessId}/submit`).expect(200);
  await admin.post(`/admin/verification/${await pendingCase(ids.businessId)}/decision`, APPROVE).expect(200);
  return { owner, ...ids, ...parts };
}

beforeAll(async () => {
  await redis.connect();
  api = await startApi();
  admin = api.client();
  // A separate admin, because the seeded one is subject to the sign-in limit in other suites.
  const reviewer = testPhone();
  await admin.signIn(reviewer, redis);
  const user = await db.user.findUniqueOrThrow({ where: { phone: reviewer } });
  await db.membership.create({ data: { userId: user.id, roleId: seedId('role:platform_admin') } });
});
afterAll(async () => {
  await api.app.close();
  await db.$disconnect();
  redis.disconnect();
});

it('takes a new business from draft to listed, and only after review', async () => {
  const owner = await person();
  const guest = api.client();
  const { businessId, branchId } = await register(owner);
  const early = await owner.post(`/provider/businesses/${businessId}/submit`).expect(422);
  expect(
    (early.body as { error: { fieldErrors: { checklist: string[] } } }).error.fieldErrors.checklist,
  ).toEqual(['HOURS', 'SERVICE', 'TEAM', 'SCHEDULE', 'IDENTITY', 'BUSINESS_PROOF']);
  await fit(owner, branchId);
  await documents(owner, businessId);
  await guest.get(`/businesses/${businessId}`).expect(404);

  const sent = data<ProviderBusinessView>(
    await owner.post(`/provider/businesses/${businessId}/submit`).expect(200),
  );
  expect(sent).toMatchObject({ status: 'PENDING', underReview: true, canSubmit: false });
  await owner.post(`/provider/businesses/${businessId}/submit`).expect(409);
  await owner.upload(`/provider/businesses/${businessId}/evidence`, { kind: 'IDENTITY' }, PDF).expect(409);
  await guest.get(`/businesses/${businessId}`).expect(404);

  const caseId = await pendingCase(businessId);
  await admin
    .post(`/admin/verification/${caseId}/decision`, { decision: 'REQUEST_INFO', reason: 'short' })
    .expect(422);
  await admin
    .post(`/admin/verification/${caseId}/decision`, {
      decision: 'REQUEST_INFO',
      reason: 'The proof is not readable',
    })
    .expect(200);
  const asked = data<ProviderBusinessView>(await owner.get(`/provider/businesses/${businessId}`).expect(200));
  expect(asked).toMatchObject({
    status: 'REVERIFY',
    reviewReason: 'The proof is not readable',
    canSubmit: true,
  });

  await owner.post(`/provider/businesses/${businessId}/submit`).expect(200);
  const second = await pendingCase(businessId);
  await admin.post(`/admin/verification/${second}/decision`, { decision: 'APPROVE' }).expect(422);
  const answers = await Promise.all(
    [1, 2, 3].map(() => admin.post(`/admin/verification/${second}/decision`, APPROVE)),
  );
  expect(answers.map((r) => r.status).sort()).toEqual([200, 409, 409]);
  await guest.get(`/businesses/${businessId}`).expect(200);
  const actions = (await db.auditEvent.findMany({ where: { businessId }, select: { action: true } })).map(
    (e) => e.action,
  );
  expect(actions).toEqual(
    expect.arrayContaining([
      'business.created',
      'business.submitted',
      'verification.request_info',
      'verification.approve',
    ]),
  );
  expect(actions.filter((x) => x === 'verification.approve')).toHaveLength(1);
});

it('needs a professional registration for clinics', async () => {
  const owner = await person();
  const { businessId, branchId } = await register(owner, 'clinics');
  await fit(owner, branchId);
  await documents(owner, businessId);
  await owner.post(`/provider/businesses/${businessId}/submit`).expect(422);
  await documents(owner, businessId, ['PROFESSIONAL_REGISTRATION']);
  await owner.post(`/provider/businesses/${businessId}/submit`).expect(200);
  const id = await pendingCase(businessId);
  await admin.post(`/admin/verification/${id}/decision`, APPROVE).expect(422);
  await admin.post(`/admin/verification/${id}/decision`, { ...APPROVE, credentialChecked: true }).expect(200);
});

it('keeps documents private, checks real file types and records admin access', async () => {
  const owner = await person();
  const stranger = await person();
  const { businessId } = await register(owner);
  const url = `/provider/businesses/${businessId}/evidence`;
  await owner
    .upload(url, { kind: 'IDENTITY' }, Buffer.from('<script>alert(1)</script>'), 'id.pdf')
    .expect(422);
  await owner.upload(url, { kind: 'IDENTITY' }, Buffer.alloc(9 * 1024 * 1024, 1), 'big.pdf').expect(413);
  await owner.upload(url, { kind: 'SELFIE' }, PDF).expect(422);
  // The test file every virus scanner knows, hidden in a document that is otherwise fine. It must leave no trace.
  await owner.upload(url, { kind: 'IDENTITY' }, Buffer.concat([PDF, Buffer.from(EICAR)])).expect(422);
  expect(await db.verificationEvidence.count({ where: { case: { businessId } } })).toBe(0);
  await stranger.upload(url, { kind: 'IDENTITY' }, PDF).expect(404);
  const view = data<ProviderBusinessView>(await owner.upload(url, { kind: 'IDENTITY' }, PDF).expect(201));
  const id = view.evidence[0]!.id;
  const own = await owner.get(`/provider/evidence/${id}`).expect(200);
  expect(own.headers['content-disposition']).toMatch(/^attachment/);
  expect(own.body).toEqual(PDF);
  await stranger.get(`/provider/evidence/${id}`).expect(404);
  await stranger.get(`/admin/evidence/${id}`).expect(403);
  await owner.get(`/admin/evidence/${id}`).expect(403);
  await api.client().get(`/provider/evidence/${id}`).expect(401);
  await admin.get(`/admin/evidence/${id}`).expect(200);
  expect(await db.auditEvent.count({ where: { action: 'evidence.viewed', targetId: id } })).toBe(1);
});

it('strips location data from photos and serves them publicly only when listed', async () => {
  const owner = await person();
  const { businessId } = await register(owner);
  const shot = await sharp({ create: { width: 40, height: 30, channels: 3, background: '#2563eb' } })
    .withExif({ IFD0: { Copyright: 'SECRET-HOME' }, IFD3: { GPSLatitude: '13/1 0/1 0/1' } })
    .jpeg()
    .toBuffer();
  expect(shot.includes('SECRET-HOME')).toBe(true);
  const url = `/provider/businesses/${businessId}/photos`;
  await owner.upload(url, { alt: 'Front' }, PDF).expect(422);
  await owner
    .upload(url, { alt: 'Front' }, Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.from('broken')]))
    .expect(422);
  const id = data<ProviderBusinessView>(await owner.upload(url, { alt: 'Front' }, shot, 'a.jpg').expect(201))
    .photos[0]!.id;
  await api.client().get(`/photos/${id}`).expect(404);
  const body = (await owner.get(`/provider/photos/${id}`).expect(200)).body as Buffer;
  expect(body.includes('SECRET-HOME')).toBe(false);
  expect(await sharp(body).metadata()).toMatchObject({ format: 'webp', width: 40 });
  await db.business.update({ where: { id: businessId }, data: { verificationStatus: 'VERIFIED' } });
  await api.client().get(`/photos/${id}`).expect(200);
  await owner.del(`/provider/photos/${id}`).expect(200);
  await api.client().get(`/photos/${id}`).expect(404);
});

it('versions prices, locks reviewed facts, and delists while re-verifying', async () => {
  const { owner, businessId, branchId, serviceId } = await verified();
  const guest = api.client();
  await Promise.all(
    [200, 250, 300].map((r) =>
      owner.patch(`/provider/services/${serviceId}`, { terms: terms(r) }).expect(200),
    ),
  );
  const versions = await db.serviceVersion.findMany({ where: { serviceId }, orderBy: { version: 'asc' } });
  expect(versions.map((v) => v.version)).toEqual([1, 2, 3, 4]);
  expect(versions[0]!.priceMinor).toBe(15_000);
  expect(versions.filter((v) => v.active)).toHaveLength(1);
  await owner.patch(`/provider/services/${serviceId}`, { description: 'Wash included' }).expect(200);
  expect(await db.serviceVersion.count({ where: { serviceId } })).toBe(4);
  await owner
    .patch(`/provider/services/${serviceId}`, { terms: { ...terms(1), durationMin: 60 } })
    .expect(422);

  await owner.patch(`/provider/branches/${branchId}`, { addressLine: 'Somewhere else' }).expect(409);
  await owner.patch(`/provider/branches/${branchId}`, { lat: 13.1, lng: 80.2 }).expect(409);
  await owner.patch(`/provider/businesses/${businessId}`, { name: 'Other name' }).expect(409);
  await owner
    .patch(`/provider/branches/${branchId}`, { contactPhone: '9812345678', availability: 'BUSY' })
    .expect(200);
  await owner.post(`/provider/businesses/${businessId}/reverify`).expect(200);
  await guest.get(`/businesses/${businessId}`).expect(404);
  await owner.patch(`/provider/branches/${branchId}`, { addressLine: 'Somewhere else' }).expect(200);
});

it('holds back a new branch of a verified business until it is reviewed', async () => {
  const { owner, businessId } = await verified();
  const guest = api.client();
  const add = await owner
    .post('/provider/branches', { businessId, ...place, name: 'Second', locality: 'Mylapore' })
    .expect(201);
  const { branchId } = data<{ branchId: string }>(add);
  const listed = async () =>
    data<{ branches: unknown[] }>(await guest.get(`/businesses/${businessId}`).expect(200)).branches.length;
  expect(await listed()).toBe(1);
  await owner.post(`/provider/businesses/${businessId}/submit`).expect(422);
  await fit(owner, branchId);
  await owner.post(`/provider/businesses/${businessId}/submit`).expect(200);
  await admin
    .post(`/admin/verification/${await pendingCase(businessId)}/decision`, {
      decision: 'REJECT',
      reason: 'Address could not be found',
    })
    .expect(200);
  expect(await listed()).toBe(1);
  await owner.post(`/provider/businesses/${businessId}/submit`).expect(200);
  const detail = data<VerificationDetail>(
    await admin.get(`/admin/verification/${await pendingCase(businessId)}`).expect(200),
  );
  expect(detail.branches.map((b) => b.active)).toEqual([true, false]);
  await admin.post(`/admin/verification/${detail.id}/decision`, APPROVE).expect(200);
  expect(await listed()).toBe(2);
});

it('suspension needs a reason, delists at once, and can be reversed', async () => {
  const { businessId, owner } = await verified();
  const url = `/admin/businesses/${businessId}/status`;
  await owner.post(url, { action: 'SUSPEND', reason: 'I would like to suspend' }).expect(403);
  await admin.post(url, { action: 'SUSPEND' }).expect(422);
  await admin.post(url, { action: 'REACTIVATE', reason: 'It was never suspended' }).expect(409);
  await admin.post(url, { action: 'SUSPEND', reason: 'Reported as a fake listing' }).expect(200);
  await api.client().get(`/businesses/${businessId}`).expect(404);
  await admin.post(url, { action: 'REACTIVATE', reason: 'Checked and found genuine' }).expect(200);
  await api.client().get(`/businesses/${businessId}`).expect(200);
});

it('creates shifts in Indian time and protects accepted bookings', async () => {
  const { owner, branchId, resourceId } = await verified();
  const first = await db.shift.findFirstOrThrow({ where: { resourceId }, orderBy: { startAt: 'asc' } });
  expect(first.startAt.toISOString().slice(11, 16)).toBe('03:30');
  expect(await db.shift.count({ where: { resourceId } })).toBe(14);
  await owner.post('/provider/shifts', { resourceId, from: '2020-01-01', weeks: 1, hours: WEEK }).expect(422);

  const day = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
  const startAt = new Date(`${day}T10:00:00+05:30`);
  const endAt = new Date(`${day}T10:30:00+05:30`);
  const hold = await db.bookingHold.create({
    data: {
      branchId,
      customerId: seedId('user:customer'),
      mode: 'FIXED',
      status: 'ACTIVE',
      totalAmountMinor: 100,
      policyVersionId: seedId('policy:salons:1'),
      expiresAt: new Date(Date.now() + 600_000),
      quote: {},
    },
  });
  await db.resourceReservation.create({
    data: { resourceId, holdId: hold.id, startAt, endAt, status: 'HELD', expiresAt: hold.expiresAt },
  });
  const late = Object.fromEntries(Object.keys(WEEK).map((d) => [d, [['12:00', '18:00']]]));
  await owner.post('/provider/shifts', { resourceId, from: today(), weeks: 2, hours: late }).expect(409);
  expect(await db.shift.count({ where: { resourceId } })).toBe(14);
  const off = { branchId, type: 'CLOSURE', startAt: `${day}T09:00:00+05:30`, endAt: `${day}T12:00:00+05:30` };
  await owner.post('/provider/availability-exceptions', off).expect(409);
  await owner.patch(`/provider/resources/${resourceId}`, { status: 'ARCHIVED' }).expect(409);
  const ok = await owner
    .post('/provider/availability-exceptions', {
      ...off,
      startAt: `${day}T11:00:00+05:30`,
      resourceId,
      type: 'BREAK',
    })
    .expect(201);
  await owner
    .del(`/provider/availability-exceptions/${data<BranchSetupView>(ok).exceptions[0]!.id}`)
    .expect(200);
});

it('keeps branch rules inside the category limits and versions them', async () => {
  const { owner, branchId } = await verified();
  const rules = {
    bookingModes: ['LIVE_QUEUE'],
    graceMinutes: 5,
    bufferMinutes: 5,
    reminderMinutes: [15],
    cancellation: { freeUntilMinutesBefore: 30, lateFeePercent: 0 },
  };
  const url = `/provider/branches/${branchId}/policy`;
  const v = data<BranchSetupView>(await owner.post(url, rules).expect(201));
  expect(v.policy).toMatchObject({ version: 1, own: true, rules: { graceMinutes: 5, holdSeconds: 180 } });
  expect(
    data<BranchSetupView>(await owner.post(url, { ...rules, graceMinutes: 10 }).expect(201)).policy.version,
  ).toBe(2);
  await owner.post(url, { ...rules, bookingModes: ['DROP_OFF'] }).expect(422);
  await owner.post(url, { ...rules, graceMinutes: 1 }).expect(422);
  await owner
    .post(url, { ...rules, cancellation: { freeUntilMinutesBefore: 30, lateFeePercent: 50 } })
    .expect(422);
  await owner.post(url, { ...rules, pin: { required: false } }).expect(422);
});

it('stops one business from touching another through any setup route', async () => {
  const mine = await verified();
  const theirs = await verified();
  const p = theirs.owner;
  const { branchId, businessId, serviceId, resourceId, staffId } = mine;
  const attempts = await Promise.all([
    p.get(`/provider/branches/${branchId}/setup`),
    p.get(`/provider/businesses/${businessId}`),
    p.patch(`/provider/businesses/${businessId}`, { description: 'x' }),
    p.patch(`/provider/branches/${branchId}`, { availability: 'BUSY' }),
    p.post('/provider/branches', { businessId, ...place }),
    p.post('/provider/services', { branchId, name: 'X', terms: terms(1) }),
    p.patch(`/provider/services/${serviceId}`, { terms: terms(1) }),
    p.post('/provider/staff', { branchId, displayName: 'X', serviceIds: [] }),
    p.patch(`/provider/staff/${staffId}`, { status: 'ARCHIVED' }),
    p.patch(`/provider/resources/${resourceId}`, { status: 'ARCHIVED' }),
    p.post('/provider/shifts', { resourceId, from: today(), weeks: 1, hours: {} }),
    p.post('/provider/memberships', { businessId, branchId, phone: '9812345678', role: 'receptionist' }),
    p.post(`/provider/businesses/${businessId}/submit`),
    p.post(`/provider/businesses/${businessId}/reverify`),
  ]);
  expect(attempts.map((r) => r.status)).toEqual(attempts.map(() => 404));
  // Their own branch, but a service that belongs to someone else.
  await p
    .post('/provider/staff', { branchId: theirs.branchId, displayName: 'X', serviceIds: [serviceId] })
    .expect(422);
  await p.get('/admin/verification').expect(403);
  await p.get('/admin/categories').expect(403);
});

it('invites people, limits what a branch manager may grant, and revokes at once', async () => {
  const { owner, businessId, branchId, staffId } = await verified();
  const [manager, helper] = [await person(), await person()];
  const invite = (who: Client, phone: string, role: string, extra: object = {}) =>
    who.post('/provider/memberships', { businessId, branchId, phone, role, ...extra });
  const url = `/provider/branches/${branchId}/setup`;
  await invite(owner, manager.phone, 'branch_manager').expect(201);
  await invite(owner, manager.phone, 'branch_manager').expect(409);
  await manager.get(url).expect(404); // an unanswered invitation gives nothing
  const [open] = data<{ id: string }[]>(await manager.get('/me/invitations').expect(200));
  await helper.post(`/me/invitations/${open!.id}/accept`).expect(404);
  await manager.post(`/me/invitations/${open!.id}/accept`).expect(200);
  await manager.get(url).expect(200);
  await manager.get(`/provider/businesses/${businessId}`).expect(403);

  await invite(manager, helper.phone, 'branch_manager').expect(403);
  await invite(owner, helper.phone, 'owner').expect(422);
  await invite(owner, helper.phone, 'clinical_staff').expect(422);
  await invite(manager, helper.phone, 'professional', { staffId }).expect(201);
  const view = data<BranchSetupView>(await owner.get(url).expect(200));
  const row = view.members.find((m) => m.role === 'professional')!;
  expect(row).toMatchObject({ status: 'INVITED', name: null, staffId });
  expect(row.phoneMasked).not.toContain(helper.phone.slice(3, 9));
  const ownerRow = view.members.find((m) => m.role === 'owner')!;
  await manager.del(`/provider/memberships/${ownerRow.id}`).expect(403);
  await owner.del(`/provider/memberships/${ownerRow.id}`).expect(403);
  await helper.post(`/me/invitations/${row.id}/accept`).expect(200);
  await helper.get(url).expect(403);
  await owner
    .del(`/provider/memberships/${view.members.find((m) => m.role === 'branch_manager')!.id}`)
    .expect(200);
  await manager.get(url).expect(404);
});

it('lets admins version category rules, and hides a category with its subcategories', async () => {
  const parent = await db.category.create({ data: { slug: `t-${randomUUID().slice(0, 8)}`, name: 'Temp' } });
  const sub = { parentId: parent.id, slug: `${parent.slug}-sub`, name: 'Sub' };
  await admin.post('/admin/categories', sub).expect(201);
  await admin.post('/admin/categories', sub).expect(409);
  await admin.patch(`/admin/categories/${parent.id}`, { status: 'DISABLED' }).expect(422);
  await admin
    .patch(`/admin/categories/${parent.id}`, { status: 'DISABLED', reason: 'Closing this trial category' })
    .expect(200);
  expect((await db.category.findUniqueOrThrow({ where: { slug: sub.slug } })).status).toBe('DISABLED');
  const { rules } = await db.policyVersion.findUniqueOrThrow({ where: { id: seedId('policy:salons:1') } });
  const url = `/admin/categories/${parent.id}/policy`;
  await Promise.all(
    [1, 2].map(() => admin.post(url, { rules, reason: 'First rules for the trial' }).expect(201)),
  );
  expect(await db.policyVersion.count({ where: { categoryId: parent.id } })).toBe(2);
  await admin
    .post(url, { rules: { ...(rules as object), graceMinutes: 90 }, reason: 'Far too long a grace' })
    .expect(422);
});
