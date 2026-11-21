import { statSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { NextFunction, Request, Response } from 'express';

/** One public origin for the production SPA and authenticated /api routes. */
export function serveWeb(app: INestApplication, root = resolve(__dirname, '../../../web/dist')): void {
  const index = join(root, 'index.html');
  try {
    if (!statSync(index).isFile()) throw new Error('Missing index');
  } catch {
    throw new Error('Production web assets are missing. Run pnpm build before starting CareDesk.');
  }

  // Only the compiled asset directory is exposed. Never serve the repository,
  // .env, migration files or an API-shaped path from a general static root.
  (app as NestExpressApplication).useStaticAssets(join(root, 'assets'), {
    prefix: '/assets/', index: false, fallthrough: false, dotfiles: 'deny', redirect: false,
  });
  app.use((request: Request, response: Response, next: NextFunction) => {
    if (!['GET', 'HEAD'].includes(request.method)) return next();
    const path = request.path;
    if (path === '/favicon.svg') {
      response.sendFile(join(root, 'favicon.svg'), { headers: { 'Cache-Control': 'no-cache' } }, (error) => {
        if (error) next(error);
      });
      return;
    }
    // API/health errors must remain API errors, never a misleading HTML 200.
    if (path === '/api' || path.startsWith('/api/') || path === '/health'
      || path === '/assets' || path.startsWith('/assets/') || extname(path)
      || path.split('/').some((part) => part.startsWith('.')) || !request.accepts('html')) return next();
    response.sendFile(index, { headers: { 'Cache-Control': 'no-store' } }, (error) => {
      if (error) next(error);
    });
  });
}
