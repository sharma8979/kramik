// Checks the running local stack. Exit code 1 if anything is down.
const web = process.env.WEB_URL ?? 'http://127.0.0.1:3100';
const api = process.env.API_INTERNAL_URL ?? 'http://127.0.0.1:4100';
const targets = {
  'api process': `${api}/api/v1/health/live`,
  'api + database + redis': `${api}/api/v1/health/ready`,
  web,
  'web to api proxy': `${web}/api/v1/health/live`,
};
const results = await Promise.all(
  Object.entries(targets).map(async ([name, url]) => {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(10_000) });
      return [name, r.ok, `HTTP ${r.status}`];
    } catch (e) {
      return [name, false, e.cause?.code ?? e.message];
    }
  }),
);
for (const [name, ok, detail] of results) console.log(`${ok ? 'ok  ' : 'DOWN'} ${name} (${detail})`);
console.log('The worker has no HTTP port; check its log.');
process.exit(results.every((r) => r[1]) ? 0 : 1);
