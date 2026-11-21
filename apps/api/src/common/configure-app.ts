import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import type { Request, Response, NextFunction } from 'express';
import { ApiExceptionFilter } from './api-exception.filter';

/** One HTTP configuration shared by the running server and its integration tests. */
export function configureApp(app: INestApplication): void {
  const config = app.get(ConfigService);
  app.use(helmet({ referrerPolicy: { policy: 'no-referrer' } }));
  app.use(cookieParser());
  app.use((request: Request, response: Response, next: NextFunction) => {
    if (request.url === '/health') request.url = '/api/health';
    response.setHeader('Cache-Control', 'no-store');
    next();
  });
  app.enableCors({ origin: config.getOrThrow<string>('WEB_ORIGIN'), credentials: true,
    allowedHeaders: ['Content-Type', 'X-CSRF-Token', 'If-Match'], exposedHeaders: ['ETag'],
    methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'] });
  app.setGlobalPrefix('api');
  app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true, forbidUnknownValues: true, validationError: { target: false, value: false } }));
  app.useGlobalFilters(new ApiExceptionFilter());
  app.enableShutdownHooks();
}
