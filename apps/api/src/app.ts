import 'reflect-metadata';
import { Module, type DynamicModule } from '@nestjs/common';
import { APP_GUARD, NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import type { Config, Logger } from '@kramik/server';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { CoreModule } from './common/core';
import { LOGGER } from './common/tokens';
import { csrf, EnvelopeInterceptor, ErrorFilter, requestContext } from './common/http';
import { AdminController } from './modules/admin/admin.controller';
import { AuthController } from './modules/auth/auth.controller';
import { AuthGuard } from './modules/auth/auth.guard';
import { AuthService } from './modules/auth/auth.service';
import { DevController } from './modules/dev/dev.controller';
import { DirectoryController } from './modules/directory/directory.controller';
import { HealthController } from './modules/health/health.controller';
import { ProviderController } from './modules/provider/provider.controller';
import { MeController } from './modules/users/me.controller';

@Module({ controllers: [AuthController], providers: [AuthService], exports: [AuthService] })
class AuthModule {}
@Module({ imports: [AuthModule], controllers: [MeController] })
class UsersModule {}
@Module({ controllers: [DirectoryController] })
class DirectoryModule {}
@Module({ controllers: [ProviderController] })
class ProviderModule {}
@Module({ controllers: [AdminController] })
class AdminModule {}
@Module({ controllers: [HealthController] })
class HealthModule {}
@Module({ controllers: [DevController] })
class DevModule {}

@Module({})
class AppModule {
  static forRoot(config: Config): DynamicModule {
    return {
      module: AppModule,
      imports: [
        CoreModule.forRoot(config),
        AuthModule,
        UsersModule,
        DirectoryModule,
        ProviderModule,
        AdminModule,
        HealthModule,
        ...(config.deployed ? [] : [DevModule]),
      ],
      providers: [{ provide: APP_GUARD, useClass: AuthGuard }],
    };
  }
}

export async function createApp(config: Config): Promise<NestExpressApplication> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule.forRoot(config), {
    logger: ['error', 'warn'],
    rawBody: true,
    abortOnError: false,
  });
  const log = app.get<Logger>(LOGGER);
  app.set('trust proxy', config.TRUST_PROXY_HOPS);
  app.disable('x-powered-by');
  app.use(requestContext(log), helmet(), cookieParser(), csrf(config));
  app.enableCors({
    origin: config.CORS_ORIGINS,
    credentials: true,
    allowedHeaders: ['content-type', 'x-kramik-client', 'idempotency-key', 'x-request-id'],
  });
  app.setGlobalPrefix('api/v1');
  app.useGlobalFilters(new ErrorFilter(log));
  app.useGlobalInterceptors(new EnvelopeInterceptor());
  if (!config.deployed) {
    const doc = new DocumentBuilder()
      .setTitle('Kramik API')
      .setVersion('1.0')
      .addCookieAuth('kramik_at')
      .build();
    SwaggerModule.setup('api/docs', app, () => SwaggerModule.createDocument(app, doc), {
      jsonDocumentUrl: 'api/docs/json',
    });
  }
  app.enableShutdownHooks();
  return app;
}
