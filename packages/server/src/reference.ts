import { ROLE_DEFINITIONS } from '@kramik/shared';
import { digest } from './crypto';
import type { Db } from './db';

/** Stable UUIDs so links and tests survive re-seeding. */
export const seedId = (name: string) => {
  const h = digest(`kramik-seed:${name}`);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
};

/**
 * What Kramik needs before anything can work: the roles and the first categories. Safe to run again at any time, also on
 * a live database. Roles follow the code; a category that exists is left as the administrators made it.
 */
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
      update: {},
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
