import { Global, Inject, Module, type DynamicModule, type OnApplicationShutdown } from '@nestjs/common';
import {
  createDb,
  createGateway,
  createLocalStorage,
  createLogger,
  createPush,
  createRedis,
  createScanner,
  createSms,
  scannedStorage,
  type Config,
  type Db,
  type Gateway,
  type Logger,
  type PushAdapter,
  type SmsAdapter,
  type StorageAdapter,
} from '@kramik/server';
import type { Redis } from '@kramik/server';
import { AccessService } from './access.service';
import { CONFIG, DB, GATEWAY, LOGGER, PUSH, REDIS, SMS, STORAGE } from './tokens';

@Global()
@Module({})
export class CoreModule implements OnApplicationShutdown {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}
  static forRoot(config: Config): DynamicModule {
    return {
      module: CoreModule,
      providers: [
        { provide: CONFIG, useValue: config },
        { provide: DB, useFactory: (): Db => createDb(config.DATABASE_URL) },
        { provide: LOGGER, useFactory: (): Logger => createLogger('api', config.LOG_LEVEL) },
        {
          provide: REDIS,
          inject: [LOGGER],
          useFactory: async (log: Logger): Promise<Redis> => {
            const r = createRedis(config.REDIS_URL);
            r.on('error', (e: Error) => log.warn({ err: e.message }, 'redis error'));
            await r.connect().catch(() => undefined); // readiness reports it; ioredis keeps reconnecting
            return r;
          },
        },
        { provide: SMS, inject: [REDIS], useFactory: (r: Redis): SmsAdapter => createSms(config, r) },
        { provide: PUSH, inject: [REDIS], useFactory: (r: Redis): PushAdapter => createPush(config, r) },
        { provide: GATEWAY, inject: [REDIS], useFactory: (r: Redis): Gateway => createGateway(config, r) },
        {
          provide: STORAGE,
          useFactory: (): StorageAdapter =>
            scannedStorage(createLocalStorage(config.STORAGE_DIR), createScanner(config)),
        },
        AccessService,
      ],
      exports: [CONFIG, DB, REDIS, LOGGER, SMS, PUSH, STORAGE, GATEWAY, AccessService],
    };
  }
  async onApplicationShutdown() {
    await this.db.$disconnect();
    this.redis.disconnect();
  }
}
