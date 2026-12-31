import '../env';
// Browser runs sign the same demo users in repeatedly; limits themselves are covered by integration tests.
Object.assign(process.env, {
  OTP_MAX_PER_PHONE_HOUR: '500',
  OTP_MAX_PER_IP_HOUR: '1000',
  OTP_RESEND_SECONDS: '1',
  QUEUE_SWEEP_SECONDS: '3',
});
import { loadConfig } from '@kramik/server';
import { createApp } from '@kramik/api';
import { periodicWork, queueConsumers, startWorker } from '@kramik/worker';
import setup from '../global-setup';

/** API and worker for browser tests: always the disposable *_test database, never the development one. */
async function main() {
  await setup();
  const config = loadConfig();
  await startWorker(config, (redis) => queueConsumers(config, redis), {
    periodic: (redis) => periodicWork(config, redis),
  });
  const app = await createApp(config);
  await app.listen(4100, '127.0.0.1');
}
void main();
