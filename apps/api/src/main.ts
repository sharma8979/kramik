import { createLogger, loadConfig } from '@kramik/server';
import { createApp } from './app';

async function main() {
  const config = loadConfig();
  const app = await createApp(config);
  await app.listen(config.API_PORT);
  createLogger('api', config.LOG_LEVEL).info({ port: config.API_PORT, env: config.APP_ENV }, 'api listening');
}
main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
