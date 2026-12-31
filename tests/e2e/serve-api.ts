import '../env';
// Browser runs sign the same demo users in repeatedly; limits themselves are covered by integration tests.
Object.assign(process.env, {
  OTP_MAX_PER_PHONE_HOUR: '500',
  OTP_MAX_PER_IP_HOUR: '1000',
  OTP_RESEND_SECONDS: '1',
});
import { loadConfig } from '@kramik/server';
import { createApp } from '@kramik/api';
import setup from '../global-setup';

/** API for browser tests: always the disposable *_test database, never the development one. */
async function main() {
  await setup();
  const app = await createApp(loadConfig());
  await app.listen(4100, '127.0.0.1');
}
void main();
