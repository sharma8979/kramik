import { loadConfig } from '@kramik/server';
import { queueConsumers, sweep } from './consumers';
import { startWorker } from './worker';

Promise.resolve()
  .then(() => {
    const config = loadConfig();
    return startWorker(config, (redis) => queueConsumers(config, redis), { periodic: sweep });
  })
  .then((w) => {
    for (const s of ['SIGINT', 'SIGTERM'] as const)
      process.once(s, () => void w.stop().then(() => process.exit(0)));
  })
  .catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
