// Checks a running container stack from the outside, the way a browser would reach it. Development stacks only: it
// reads the sign-in code from the simulated messages.
//   docker compose --profile app up -d --build --wait api worker web && node infrastructure/scripts/smoke.mjs +919000000005
// With the number of an administrator it also reads the health page, and expects a backup with --backup.
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';

const web = process.env.WEB_URL ?? 'http://localhost:3100';
const [phone = '+919000000005'] = process.argv.slice(2).filter((a) => a.startsWith('+91'));
const jar = new Map();
async function call(method, path, body, expected = 200) {
  const form = body instanceof FormData;
  const r = await fetch(`${web}/api/v1${path}`, {
    method,
    headers: {
      origin: new URL(web).origin,
      'x-kramik-client': 'web',
      cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; '),
      ...(body && !form && { 'content-type': 'application/json' }),
    },
    body: form ? body : body && JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  });
  for (const c of r.headers.getSetCookie()) {
    const [pair] = c.split(';');
    jar.set(pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1));
  }
  // Kramik makes people wait between two codes for the same number.
  const wait = Number(r.headers.get('retry-after'));
  if (r.status === 429 && wait > 0 && wait <= 60) {
    await new Promise((done) => setTimeout(done, wait * 1000));
    return call(method, path, body, expected);
  }
  if (r.status !== expected)
    throw new Error(`${method} ${path}: ${r.status} ${(await r.text()).slice(0, 300)}`);
  return r.headers.get('content-type')?.includes('json')
    ? (await r.json()).data
    : Buffer.from(await r.arrayBuffer());
}
const step = async (name, fn) => {
  const started = performance.now();
  try {
    await fn();
  } catch (e) {
    // GitHub shows this line on the page of the run.
    if (process.env.GITHUB_ACTIONS)
      console.log(`::error::${name}: ${e.message.slice(0, 400).replaceAll('\n', ' ')}`);
    throw e;
  }
  console.log(`ok   ${name} (${Math.round(performance.now() - started)} ms)`);
};

await step('web page', async () => {
  const r = await fetch(web);
  assert.equal(r.status, 200);
  assert.match(await r.text(), /Kramik/);
  const sw = await (await fetch(`${web}/sw.js`)).text();
  assert.doesNotMatch(sw, /__BUILD__/, 'the service worker has no version');
});
await step('sign in through the web server', async () => {
  const { challengeId } = await call('POST', '/auth/otp/request', { phone });
  const { code } = await call('GET', `/dev/sms?phone=${encodeURIComponent(phone)}`);
  await call('POST', '/auth/otp/verify', { challengeId, code });
  await call('GET', '/me');
});
if (process.argv.includes('--only-sign-in')) process.exit(0);
await step('keep a document and read it back', async () => {
  const { businessId } = await call(
    'POST',
    '/provider/businesses',
    {
      name: `Container check ${randomUUID().slice(0, 8)}`,
      categorySlug: 'salons',
      description: 'Made by an automatic check',
      branch: {
        name: 'Main',
        addressLine: '1 Test Road',
        locality: 'Adyar',
        city: 'Chennai',
        pinCode: '600020',
        lat: 13.0012,
        lng: 80.2565,
      },
    },
    201,
  );
  const file = Buffer.from('%PDF-1.4\n% fictional test document\n');
  const form = new FormData();
  form.set('kind', 'IDENTITY');
  form.set('file', new Blob([file]), 'id.pdf');
  const view = await call('POST', `/provider/businesses/${businessId}/evidence`, form, 201);
  assert.deepEqual(await call('GET', `/provider/evidence/${view.evidence[0].id}`), file);
});
await step('every part is well', async () => {
  const backup = process.argv.includes('--backup');
  // The worker reports every 15 seconds.
  for (let i = 0; ; i++) {
    const { parts } = await call('GET', '/admin/health');
    const bad = parts.filter((p) => p.ok !== true && (backup || p.key !== 'BACKUP'));
    if (!bad.length) break;
    if (i === 20) throw new Error(`Not well: ${bad.map((p) => p.key).join(', ')}`);
    await new Promise((r) => setTimeout(r, 2000));
  }
});
