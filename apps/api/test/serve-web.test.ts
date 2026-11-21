import 'reflect-metadata';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Controller, Get, Module, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { serveWeb } from '../src/common/serve-web';

@Controller('probe')
class ProbeController {
  @Get() probe() { return { api: true }; }
}
@Module({ controllers: [ProbeController] })
class ProbeModule {}

let root: string;
let app: INestApplication;
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'caredesk-web-'));
  await mkdir(join(root, 'assets'));
  await writeFile(join(root, 'index.html'), '<!doctype html><title>CareDesk test shell</title>');
  await writeFile(join(root, 'favicon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"></svg>');
  await writeFile(join(root, 'assets', 'app-test.js'), 'console.log("synthetic asset")');
  // Even if accidentally present beside the build, this file must not be exposed.
  await writeFile(join(root, '.env'), 'SYNTHETIC_PRIVATE_VALUE=must-not-be-served');
  const module = await Test.createTestingModule({ imports: [ProbeModule] }).compile();
  app = module.createNestApplication();
  app.useLogger(false);
  app.setGlobalPrefix('api');
  serveWeb(app, root);
  await app.init();
});
afterAll(async () => {
  await app?.close();
  if (root) await rm(root, { recursive: true, force: true });
});

describe('production web hosting on the API origin', () => {
  it('serves the SPA for root and client-side navigation without caching its shell', async () => {
    for (const path of ['/', '/sources', '/documents/synthetic-document']) {
      const result = await request(app.getHttpServer()).get(path).set('Accept', 'text/html').expect(200);
      expect(result.text).toContain('CareDesk test shell');
      expect(result.headers['cache-control']).toBe('no-store');
    }
  });
  it('serves compiled assets and the favicon', async () => {
    const script = await request(app.getHttpServer()).get('/assets/app-test.js').expect(200);
    expect(script.text).toContain('synthetic asset');
    await request(app.getHttpServer()).get('/favicon.svg').expect(200).expect('Content-Type', /image\/svg\+xml/);
  });
  it('preserves actual API routes and JSON errors', async () => {
    const api = await request(app.getHttpServer()).get('/api/probe').expect(200);
    expect(api.body).toEqual({ api: true });
    for (const path of ['/api', '/api/missing', '/health']) {
      const missing = await request(app.getHttpServer()).get(path).set('Accept', 'text/html').expect(404);
      expect(missing.body.statusCode).toBe(404);
      expect(missing.text).not.toContain('CareDesk test shell');
    }
  });
  it('does not turn POSTs or missing assets into successful HTML navigation', async () => {
    await request(app.getHttpServer()).post('/sources').expect(404);
    const missing = await request(app.getHttpServer()).get('/assets/missing.js').expect(404);
    expect(missing.text).not.toContain('CareDesk test shell');
  });
  it('does not expose private files, arbitrary root files, or traversal targets', async () => {
    for (const path of ['/.env', '/package.json', '/assets/%2e%2e/.env']) {
      const result = await request(app.getHttpServer()).get(path);
      expect([400, 403, 404]).toContain(result.status);
      expect(result.text).not.toContain('must-not-be-served');
    }
  });
  it('fails fast when the production build is unavailable', () => {
    expect(() => serveWeb(app, join(root, 'does-not-exist'))).toThrow('Run pnpm build');
  });
});
