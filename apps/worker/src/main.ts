import { loadConfig } from '@kramik/server';
import { startWorker } from './worker';

Promise.resolve()
  .then(() => startWorker(loadConfig()))
  .then((w) => {
    for (const s of ['SIGINT', 'SIGTERM'] as const)
      process.once(s, () => void w.stop().then(() => process.exit(0)));
  })
  .catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
