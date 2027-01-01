import {
  Catch,
  HttpException,
  applyDecorators,
  createParamDecorator,
  SetMetadata,
  StreamableFile,
  UseInterceptors,
  type ArgumentsHost,
  type CallHandler,
  type ExceptionFilter,
  type ExecutionContext,
  type NestInterceptor,
  type PipeTransform,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBody, ApiConsumes, ApiCookieAuth, ApiHeader, ApiResponse } from '@nestjs/swagger';
import { AppError, type Config, type Logger } from '@kramik/server';
import type { ApiErrorBody, ErrorCode } from '@kramik/shared';
import type { NextFunction, Request, Response } from 'express';
import { randomUUID } from 'node:crypto';
import { map } from 'rxjs';
import { z } from 'zod';
import { observeRefusal, observeRequest } from './metrics';
import { requestStats } from './stats';

export interface Principal {
  userId: string;
  sessionId: string;
}
/** Someone who verified a phone number for bookings without an account. */
export interface Guest {
  guestId: string;
  phone: string;
}
/** Whoever is acting on a customer booking: an account or a guest. */
export type Party = Principal | Guest;
export type AppRequest = Request & { traceId: string; principal?: Principal; guest?: Guest };

export const IS_PUBLIC = 'isPublic';
export const Public = () => SetMetadata(IS_PUBLIC, true);
export const GUEST_OK = 'guestOk';
/** The route also accepts a guest session. It must check ownership through the party, never the user alone. */
export const GuestOk = () => SetMetadata(GUEST_OK, true);
export const CurrentParty = createParamDecorator((_: unknown, ctx: ExecutionContext): Party => {
  const r = ctx.switchToHttp().getRequest<AppRequest>();
  const p = r.principal ?? r.guest;
  if (!p) throw new AppError('UNAUTHENTICATED', 'Please sign in');
  return p;
});
/** Required on writes that must not happen twice when a phone retries. */
export const IdempotencyKey = createParamDecorator((_: unknown, ctx: ExecutionContext): string => {
  const key = ctx.switchToHttp().getRequest<AppRequest>().header('idempotency-key');
  if (!key || !/^[\w-]{8,100}$/.test(key))
    throw new AppError('VALIDATION_FAILED', 'Send an Idempotency-Key header', {
      fieldErrors: { 'idempotency-key': ['Required'] },
    });
  return key;
});
export const CurrentUser = createParamDecorator((_: unknown, ctx: ExecutionContext): Principal => {
  const p = ctx.switchToHttp().getRequest<AppRequest>().principal;
  if (!p) throw new AppError('UNAUTHENTICATED', 'Please sign in');
  return p;
});
export const TraceId = createParamDecorator(
  (_: unknown, ctx: ExecutionContext) => ctx.switchToHttp().getRequest<AppRequest>().traceId,
);

export class Zod<T extends z.ZodType> implements PipeTransform<unknown, z.output<T>> {
  constructor(private readonly schema: T) {}
  transform(value: unknown): z.output<T> {
    const r = this.schema.safeParse(value ?? {});
    if (r.success) return r.data;
    const fieldErrors: Record<string, string[]> = {};
    for (const i of r.error.issues) (fieldErrors[i.path.join('.') || '_'] ??= []).push(i.message);
    throw new AppError('VALIDATION_FAILED', 'Please check the highlighted fields', { fieldErrors });
  }
}
/** A malformed id is indistinguishable from an unknown one. */
export class IdParam implements PipeTransform<string, string> {
  transform(v: string) {
    if (!z.uuid().safeParse(v).success) throw new AppError('NOT_FOUND', 'Resource not found');
    return v;
  }
}

type JsonSchema = Record<string, unknown>;
const toSchema = (s: z.ZodType, io: 'input' | 'output') => {
  const { $schema: _ignored, ...rest } = z.toJSONSchema(s, {
    io,
    target: 'openapi-3.0',
    unrepresentable: 'any',
  }) as JsonSchema;
  return rest;
};
export interface UploadedFileData {
  buffer: Buffer;
  size: number;
}
/** One in-memory file, 8 MB at most, in the multipart field "file". */
export const FileUpload = () =>
  applyDecorators(
    UseInterceptors(FileInterceptor('file', { limits: { fileSize: 8 * 1024 * 1024, files: 1, fields: 5 } })),
    ApiConsumes('multipart/form-data'),
    ApiHeader({ name: 'X-Kramik-Client', required: true, schema: { type: 'string', example: 'web' } }),
  );

/** Derives OpenAPI from the same Zod contracts that validate requests. */
export function Contract(o: { body?: z.ZodType; response?: z.ZodType; status?: number; auth?: boolean }) {
  const d: ((MethodDecorator & ClassDecorator) | MethodDecorator)[] = [
    ApiResponse({
      status: o.status ?? 200,
      schema: {
        type: 'object',
        required: ['success', 'data'],
        properties: { success: { type: 'boolean' }, data: o.response ? toSchema(o.response, 'output') : {} },
      },
    }),
    ApiResponse({
      status: '4XX',
      description: '{ success: false, error: { code, message, fieldErrors?, traceId } }',
    }),
  ];
  if (o.body)
    d.push(
      ApiBody({ schema: toSchema(o.body, 'input') }),
      ApiHeader({ name: 'X-Kramik-Client', required: true, schema: { type: 'string', example: 'web' } }),
    );
  if (o.auth !== false) d.push(ApiCookieAuth());
  return applyDecorators(...(d as MethodDecorator[]));
}

export class EnvelopeInterceptor implements NestInterceptor {
  intercept(_: ExecutionContext, next: CallHandler) {
    return next
      .handle()
      .pipe(
        map((data: unknown) =>
          data instanceof StreamableFile ? data : { success: true, data: data ?? null },
        ),
      );
  }
}

@Catch()
export class ErrorFilter implements ExceptionFilter {
  constructor(private readonly log: Logger) {}
  catch(e: unknown, host: ArgumentsHost) {
    const req = host.switchToHttp().getRequest<AppRequest>();
    const res = host.switchToHttp().getResponse<Response>();
    let status = 500;
    let error: ApiErrorBody = {
      code: 'INTERNAL',
      message: 'Something went wrong. Please try again.',
      traceId: req.traceId,
    };
    if (e instanceof AppError) {
      status = e.status;
      observeRefusal(e.code);
      error = { code: e.code, message: e.message, ...e.extra, traceId: req.traceId };
      if (e.extra.retryAfterSeconds) res.setHeader('Retry-After', e.extra.retryAfterSeconds);
      if (status >= 500) this.log.warn({ traceId: req.traceId, code: e.code }, e.message);
    } else if (e instanceof HttpException && e.getStatus() < 500) {
      status = e.getStatus();
      const code: ErrorCode = status === 404 ? 'NOT_FOUND' : 'MALFORMED_REQUEST';
      error = {
        code,
        message:
          status === 404
            ? 'Resource not found'
            : status === 413
              ? 'This file is too large. Use a file under 8 MB.'
              : 'The request could not be read',
        traceId: req.traceId,
      };
    } else {
      this.log.error(
        {
          traceId: req.traceId,
          err: e instanceof Error ? { name: e.name, message: e.message, stack: e.stack } : 'non-error thrown',
        },
        'unhandled error',
      );
    }
    if (!res.headersSent) res.status(status).json({ success: false, error });
  }
}

export const requestContext = (log: Logger) => (req: Request, res: Response, next: NextFunction) => {
  const incoming = req.header('x-request-id');
  const traceId = incoming && z.uuid().safeParse(incoming).success ? incoming : randomUUID();
  (req as AppRequest).traceId = traceId;
  res.setHeader('X-Request-Id', traceId);
  res.setHeader('Cache-Control', 'no-store');
  const started = performance.now();
  res.on('finish', () => {
    const ms = Math.round(performance.now() - started);
    // Route template only: concrete URLs may contain identifiers or search terms.
    const route = (req.route as { path?: string } | undefined)?.path ?? 'unmatched';
    requestStats.add(ms, res.statusCode);
    observeRequest(req.method, route, res.statusCode, ms);
    log.info({ traceId, method: req.method, route, status: res.statusCode, ms }, 'request');
  });
  next();
};

/**
 * CSRF: cookies are SameSite=Lax, and every unsafe request must also carry a custom header, which a cross-site
 * page cannot send without a CORS preflight we refuse. A present Origin must be allow-listed.
 */
export const csrf = (config: Config) => (req: Request, _res: Response, next: NextFunction) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method) || req.path.startsWith('/api/v1/webhooks/'))
    return next();
  const origin = req.header('origin');
  if (!req.header('x-kramik-client') || (origin && !config.CORS_ORIGINS.includes(origin)))
    return next(new AppError('CSRF_REJECTED', 'Request origin was not accepted'));
  next();
};
