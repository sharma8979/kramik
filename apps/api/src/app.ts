import 'reflect-metadata';
import { Module, type DynamicModule } from '@nestjs/common';
import { APP_GUARD, NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import type { Config, Logger } from '@kramik/server';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import type { Server as HttpServer } from 'node:http';
import { CoreModule } from './common/core';
import { LOGGER } from './common/tokens';
import { csrf, EnvelopeInterceptor, ErrorFilter, requestContext } from './common/http';
import { AdminController } from './modules/admin/admin.controller';
import { CategoriesController } from './modules/admin/categories.controller';
import { FinanceController } from './modules/admin/finance.controller';
import { OperationsController } from './modules/admin/operations.controller';
import { AvailabilityController, BookingsController } from './modules/bookings/bookings.controller';
import { BookingsService } from './modules/bookings/bookings.service';
import {
  GuestController,
  MyBookingsController,
  SharedController,
} from './modules/bookings/customer.controller';
import { VerificationController } from './modules/admin/verification.controller';
import { AuthController } from './modules/auth/auth.controller';
import { AuthGuard } from './modules/auth/auth.guard';
import { AuthService } from './modules/auth/auth.service';
import { SecondStepController } from './modules/auth/second-step.controller';
import { SecondStepService } from './modules/auth/second-step.service';
import { DevController } from './modules/dev/dev.controller';
import { DisplayController } from './modules/display/display.controller';
import { NoticesController } from './modules/notices/notices.controller';
import { MoneyService } from './modules/payments/money.service';
import {
  PaymentsController,
  ShopMoneyController,
  TestPayController,
  WebhookController,
} from './modules/payments/payments.controller';
import { ComplaintsController } from './modules/trust/complaints.controller';
import { ReviewsController } from './modules/trust/reviews.controller';
import { ReportsController } from './modules/provider/reports.controller';
import { PrivacyController } from './modules/users/privacy.controller';
import { JobsController } from './modules/provider/jobs.controller';
import { DirectoryController } from './modules/directory/directory.controller';
import { DirectoryService } from './modules/directory/directory.service';
import { FavouritesController } from './modules/directory/favourites.controller';
import { HealthController, MetricsController } from './modules/health/health.controller';
import { BusinessController } from './modules/provider/business.controller';
import { BusinessService } from './modules/provider/business.service';
import { InvitationsController, MembersController } from './modules/provider/members.controller';
import { ProviderController } from './modules/provider/provider.controller';
import { QueueController } from './modules/provider/queue.controller';
import { QueueService } from './modules/provider/queue.service';
import { SetupController } from './modules/provider/setup.controller';
import { SetupService } from './modules/provider/setup.service';
import { createStorage } from './common/storage';
import { RealtimeService } from './modules/realtime/realtime.service';
import { MeController } from './modules/users/me.controller';

@Module({
  controllers: [AuthController, SecondStepController],
  providers: [AuthService, SecondStepService],
  exports: [AuthService, SecondStepService],
})
class AuthModule {}
@Module({ imports: [AuthModule], controllers: [MeController, PrivacyController] })
class UsersModule {}
@Module({ controllers: [DirectoryController, FavouritesController], providers: [DirectoryService] })
class DirectoryModule {}
@Module({
  controllers: [
    ProviderController,
    BusinessController,
    SetupController,
    QueueController,
    JobsController,
    MembersController,
    InvitationsController,
  ],
  providers: [BusinessService, SetupService, QueueService],
  exports: [BusinessService],
})
class ProviderModule {}
@Module({
  imports: [AuthModule],
  controllers: [
    AvailabilityController,
    BookingsController,
    GuestController,
    SharedController,
    MyBookingsController,
    NoticesController,
    DisplayController,
  ],
  providers: [BookingsService, RealtimeService],
  exports: [BookingsService],
})
class BookingModule {}
/** Money and trust: payments, receipts, reviews, complaints and the shop's numbers. */
@Module({
  imports: [BookingModule],
  controllers: [
    PaymentsController,
    ShopMoneyController,
    WebhookController,
    ReviewsController,
    ComplaintsController,
    ReportsController,
  ],
  providers: [MoneyService],
  exports: [MoneyService],
})
class TrustModule {}
@Module({
  imports: [ProviderModule, TrustModule],
  controllers: [
    AdminController,
    VerificationController,
    CategoriesController,
    OperationsController,
    FinanceController,
  ],
})
class AdminModule {}
@Module({ controllers: [HealthController, MetricsController] })
class HealthModule {}
@Module({ imports: [TrustModule], controllers: [DevController, TestPayController] })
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
        BookingModule,
        TrustModule,
        AdminModule,
        HealthModule,
        ...(config.deployed ? [] : [DevModule]),
      ],
      providers: [{ provide: APP_GUARD, useClass: AuthGuard }],
    };
  }
}

export { createStorage, RealtimeService };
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
  // Outside /api, so that the web server never passes it on to the internet.
  app.setGlobalPrefix('api/v1', { exclude: ['metrics'] });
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
  // Longer than any proxy in front keeps a connection open. Otherwise the proxy can reuse one just as it closes
  // here, and a request is lost.
  const http = app.getHttpServer() as HttpServer;
  http.keepAliveTimeout = 65_000;
  http.headersTimeout = 66_000;
  app.enableShutdownHooks();
  return app;
}
