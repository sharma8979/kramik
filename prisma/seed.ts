/** Deterministic, re-runnable, FICTIONAL demo data. Refuses to run against a deployed environment. */
import { createDb, digest, loadConfig, type Db } from '@kramik/server';
import { ROLE_DEFINITIONS } from '@kramik/shared';

/** Stable UUIDs so links and tests survive re-seeding. */
export const seedId = (name: string) => {
  const h = digest(`kramik-seed:${name}`);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
};

export async function seedReference(db: Db) {
  for (const [key, r] of Object.entries(ROLE_DEFINITIONS))
    await db.role.upsert({ where: { key }, create: { id: seedId(`role:${key}`), key, ...r }, update: r });
  const cats = [
    [
      'salons',
      'Salons & barbers',
      'सैलून और नाई',
      'scissors',
      'ENABLED',
      ['LIVE_QUEUE', 'FIXED', 'HYBRID'],
      false,
    ],
    [
      'clinics',
      'Clinics & doctors',
      'क्लिनिक और डॉक्टर',
      'stethoscope',
      'PILOT_DISABLED',
      ['LIVE_QUEUE', 'FIXED', 'HYBRID'],
      true,
    ],
    [
      'diagnostics',
      'Diagnostic labs',
      'जाँच केंद्र',
      'test-tube',
      'PILOT_DISABLED',
      ['LIVE_QUEUE', 'FIXED'],
      true,
    ],
    [
      'vehicles',
      'Vehicle services',
      'वाहन सेवा',
      'car',
      'PILOT_DISABLED',
      ['FIXED', 'LIVE_QUEUE', 'DROP_OFF'],
      false,
    ],
    [
      'pet-care',
      'Pet care',
      'पालतू देखभाल',
      'paw-print',
      'PILOT_DISABLED',
      ['LIVE_QUEUE', 'FIXED', 'HYBRID'],
      false,
    ],
  ] as const;
  for (const [i, [slug, name, nameHi, icon, status, modes, clinical]] of cats.entries()) {
    const data = { name, nameHi, icon, status, sortOrder: i, requiresClinicalVerification: clinical };
    await db.category.upsert({
      where: { slug },
      create: { id: seedId(`cat:${slug}`), slug, ...data },
      update: data,
    });
    await db.policyVersion.upsert({
      where: { id: seedId(`policy:${slug}:1`) },
      create: {
        id: seedId(`policy:${slug}:1`),
        categoryId: seedId(`cat:${slug}`),
        version: 1,
        rules: {
          bookingModes: [...modes],
          graceMinutes: 7,
          holdSeconds: 180,
          bufferMinutes: 0,
          reminderMinutes: [15],
          pin: { required: true, digits: 6, ttlMinutes: 15, maxAttempts: 5, cooldownMinutes: 5 },
          cancellation: { freeUntilMinutesBefore: 60, lateFeePercent: 0 },
          automaticNoShow: !clinical,
        },
      },
      update: {},
    });
  }
}

const HOURS = Object.fromEntries(
  ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((d) => [d, [['09:00', '21:00']]]),
);
type Svc = [name: string, hi: string, rupees: number, min: number, low: number, high: number];
interface Demo {
  key: string;
  cat: string;
  name: string;
  about: string;
  locality: string;
  pin: string;
  lat: number;
  lng: number;
  type: 'STAFF' | 'BAY';
  staff: [string, string][];
  services: Svc[];
}
const DEMO: Demo[] = [
  {
    key: 'neem',
    cat: 'salons',
    name: 'Neem Street Salon',
    about: 'Neighbourhood unisex salon.',
    locality: 'Dwarka Sector 10',
    pin: '110075',
    lat: 28.5823,
    lng: 77.0577,
    type: 'STAFF',
    staff: [
      ['Imran', 'Haircuts & fades'],
      ['Farah', 'Styling & colour'],
    ],
    services: [
      ['Haircut', 'हेयरकट', 150, 20, 15, 30],
      ['Beard trim', 'दाढ़ी ट्रिम', 80, 10, 8, 15],
      ['Hair colour', 'हेयर कलर', 600, 60, 45, 80],
    ],
  },
  {
    key: 'kanghi',
    cat: 'salons',
    name: 'Kanghi & Co. Barbers',
    about: 'Quick cuts and classic shaves.',
    locality: 'Dwarka Sector 6',
    pin: '110075',
    lat: 28.5929,
    lng: 77.0561,
    type: 'STAFF',
    staff: [['Suresh', 'Classic cuts']],
    services: [
      ['Haircut', 'हेयरकट', 120, 20, 15, 25],
      ['Shave', 'शेव', 60, 10, 8, 15],
    ],
  },
  {
    key: 'aarogya',
    cat: 'clinics',
    name: 'Aarogya Family Clinic',
    about: 'Non-emergency outpatient consultations.',
    locality: 'Dwarka Sector 12',
    pin: '110078',
    lat: 28.5921,
    lng: 77.0405,
    type: 'STAFF',
    staff: [['Dr. Demo Rao', 'General consultation']],
    services: [['Consultation', 'परामर्श', 500, 15, 8, 30]],
  },
  {
    key: 'suvidha',
    cat: 'diagnostics',
    name: 'Suvidha Diagnostics',
    about: 'Sample collection.',
    locality: 'Dwarka Sector 7',
    pin: '110075',
    lat: 28.5862,
    lng: 77.0712,
    type: 'STAFF',
    staff: [['Collection desk', 'Sample collection']],
    services: [['Sample collection', 'सैंपल संग्रह', 200, 10, 5, 15]],
  },
  {
    key: 'pahiya',
    cat: 'vehicles',
    name: 'Pahiya Auto Care',
    about: 'Wash and periodic service.',
    locality: 'Dwarka Sector 20',
    pin: '110077',
    lat: 28.5688,
    lng: 77.0541,
    type: 'BAY',
    staff: [['Bay 1', 'Wash & service']],
    services: [['Car wash', 'कार वॉश', 350, 40, 30, 60]],
  },
  {
    key: 'mithu',
    cat: 'pet-care',
    name: 'Mithu Pet Studio',
    about: 'Pet grooming.',
    locality: 'Dwarka Sector 5',
    pin: '110075',
    lat: 28.5983,
    lng: 77.0587,
    type: 'STAFF',
    staff: [['Leela', 'Grooming']],
    services: [['Pet grooming', 'पेट ग्रूमिंग', 700, 60, 45, 90]],
  },
];
/** Demo sign-ins for the local simulator, which never sends an SMS. Do not seed these where a real SMS adapter runs. */
export const DEMO_USERS = {
  customer: '+919000000001',
  owner: '+919000000002',
  receptionist: '+919000000003',
  professional: '+919000000004',
  admin: '+919000000005',
  otherOwner: '+919000000006',
  support: '+919000000007',
  finance: '+919000000008',
} as const;

export async function seedDemo(db: Db) {
  const names = {
    customer: 'Demo Customer',
    owner: 'Demo Owner',
    receptionist: 'Demo Receptionist',
    professional: 'Imran (demo)',
    admin: 'Demo Admin',
    otherOwner: 'Second Owner',
    support: 'Demo Support',
    finance: 'Demo Finance',
  };
  for (const [k, phone] of Object.entries(DEMO_USERS))
    await db.user.upsert({
      where: { phone },
      create: { id: seedId(`user:${k}`), phone, name: names[k as keyof typeof names] },
      update: {},
    });
  const member = (user: keyof typeof DEMO_USERS, role: string, businessId?: string, branchId?: string) => {
    const id = seedId(`member:${user}:${role}:${businessId ?? ''}`);
    return db.membership.upsert({
      where: { id },
      create: { id, userId: seedId(`user:${user}`), roleId: seedId(`role:${role}`), businessId, branchId },
      update: {},
    });
  };
  await member('admin', 'platform_admin');
  await member('support', 'support_agent');
  await member('finance', 'finance_agent');

  for (const d of DEMO) {
    const businessId = seedId(`biz:${d.key}`);
    const branchId = seedId(`branch:${d.key}`);
    const categoryId = seedId(`cat:${d.cat}`);
    const owner = d.key === 'neem' ? 'owner' : 'otherOwner';
    await db.business.upsert({
      where: { id: businessId },
      create: {
        id: businessId,
        ownerId: seedId(`user:${owner}`),
        categoryId,
        name: d.name,
        slug: d.key,
        description: d.about,
        verificationStatus: 'VERIFIED',
        isDemo: true,
      },
      update: {},
    });
    await db.$executeRaw`
      INSERT INTO branches (id, business_id, name, address_line, locality, city, pin_code, location, opening_rules, updated_at)
      VALUES (${branchId}::uuid, ${businessId}::uuid, 'Main branch', 'Demo address, not a real shop', ${d.locality}, 'New Delhi', ${d.pin},
        ST_SetSRID(ST_MakePoint(${d.lng}, ${d.lat}), 4326)::geography, ${JSON.stringify(HOURS)}::jsonb, now())
      ON CONFLICT (id) DO NOTHING`;
    await member(owner, 'owner', businessId);
    for (const [name, nameHi, rupees, durationMin, durationLowMin, durationHighMin] of d.services) {
      const id = seedId(`svc:${d.key}:${name}`);
      await db.service.upsert({
        where: { id },
        create: { id, branchId, categoryId, name, nameHi },
        update: {},
      });
      await db.serviceVersion.upsert({
        where: { serviceId_version: { serviceId: id, version: 1 } },
        create: {
          id: seedId(`sv:${d.key}:${name}:1`),
          serviceId: id,
          version: 1,
          priceMinor: rupees * 100,
          durationMin,
          durationLowMin,
          durationHighMin,
          requiredResourceTypes: [d.type],
        },
        update: {},
      });
    }
    for (const [name, specialty] of d.staff) {
      const staffId = d.type === 'STAFF' ? seedId(`staff:${d.key}:${name}`) : undefined;
      if (staffId)
        await db.staff.upsert({
          where: { id: staffId },
          create: { id: staffId, branchId, displayName: name, specialty },
          update: {},
        });
      const resourceId = seedId(`res:${d.key}:${name}`);
      await db.resource.upsert({
        where: { id: resourceId },
        create: { id: resourceId, branchId, staffId, type: d.type, name },
        update: {},
      });
      await db.resourceService.createMany({
        data: d.services.map(([s]) => ({ resourceId, serviceId: seedId(`svc:${d.key}:${s}`) })),
        skipDuplicates: true,
      });
      // Shifts for the next two weeks, 09:00-21:00 IST. Re-seeding later simply extends the horizon.
      const today = new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
      const base = Date.parse(`${today}T09:00:00+05:30`);
      await db.shift.createMany({
        data: Array.from({ length: 14 }, (_, i) => {
          const startAt = new Date(base + i * 86_400_000);
          return {
            id: seedId(`shift:${resourceId}:${startAt.toISOString()}`),
            resourceId,
            startAt,
            endAt: new Date(startAt.getTime() + 12 * 3600_000),
          };
        }),
        skipDuplicates: true,
      });
    }
  }
  await member('receptionist', 'receptionist', seedId('biz:neem'), seedId('branch:neem'));
  const pro = await member('professional', 'professional', seedId('biz:neem'), seedId('branch:neem'));
  await db.staff.update({ where: { id: seedId('staff:neem:Imran') }, data: { membershipId: pro.id } });
}

if (process.argv[1]?.endsWith('seed.ts')) {
  const config = loadConfig();
  if (config.deployed) throw new Error('Demo seed is not allowed in a deployed environment');
  const db = createDb(config.DATABASE_URL);
  seedReference(db)
    .then(() => seedDemo(db))
    .then(() => console.log('Seeded fictional demo data'))
    .finally(() => db.$disconnect())
    .catch((e: unknown) => {
      console.error(e);
      process.exitCode = 1;
    });
}
