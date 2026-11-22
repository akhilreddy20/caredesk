import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import { UnauthorizedException, type INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { CAPTURE_MAX_IMAGE_BYTES } from '@caredesk/shared';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthGuard } from '../auth/auth.guard';
import type { AuthService } from '../auth/auth.service';
import { configureApp } from '../common/configure-app';
import { emptyExtraction } from '../extraction/extraction-output';
import type { LocalRulesExtractor } from '../extraction/local-rules.extractor';
import type { UsersService } from '../users/users.service';
import { CaptureController, CaptureUploadCleanupInterceptor } from './capture.controller';
import { CaptureService, type CaptureImage } from './capture.service';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==', 'base64');
const origin = 'http://localhost:5173';
const headers = { Cookie: 'caredesk_session=valid-session', 'X-CSRF-Token': 'test-csrf-token', Origin: origin };
const prepare = vi.fn().mockResolvedValue({ text: 'Health insurance policy\nPrivate holder: Ramesh', reviewReasons: [],
  complete: true, ocrUsed: true, ocrConfidence: 0.91 });
const fromPrepared = vi.fn().mockReturnValue({ data: { ...emptyExtraction(), doc_type: 'health_insurance', confidence: 0.8 },
  reviewReasons: [], attempts: 1, sourceText: 'Private output', externalAttempted: false });
const service = new CaptureService({ prepare, fromPrepared } as unknown as LocalRulesExtractor);
const buffers: Buffer[] = [];
const preview = vi.fn(async (userId: string, body: unknown, image: CaptureImage | undefined) => {
  if (image) buffers.push(image.buffer);
  return service.preview(userId, body, image);
});
let app: INestApplication;
let server: Server;

beforeAll(async () => {
  const config = new ConfigService({ WEB_ORIGIN: origin });
  const auth = { verifySession: async (token: string) => {
    if (token !== 'valid-session') throw new UnauthorizedException('Invalid session.');
    return { sub: 'user-a', csrf: 'test-csrf-token' };
  } } as unknown as AuthService;
  const users = { getById: async () => ({ id: 'user-a', email: 'user@example.test', language: 'en' }) } as unknown as UsersService;
  const module = await Test.createTestingModule({ controllers: [CaptureController], providers: [
    { provide: CaptureService, useValue: { preview } }, CaptureUploadCleanupInterceptor,
    { provide: ConfigService, useValue: config },
  ] }).compile();
  app = module.createNestApplication();
  configureApp(app);
  app.useGlobalGuards(new AuthGuard(new Reflector(), auth, users, config));
  await app.init();
  server = app.getHttpServer() as Server;
});

beforeEach(() => { buffers.length = 0; preview.mockClear(); prepare.mockClear(); fromPrepared.mockClear(); });
afterAll(async () => { await app?.close(); });

function photoUpload(selectionId = randomUUID()) {
  return request(server).post('/api/capture/preview').set(headers)
    .field('selectionId', selectionId).field('channel', 'camera')
    .attach('image', Buffer.from(PNG), { filename: 'photo.png', contentType: 'image/png' });
}

describe('authenticated bounded multipart photo preview', () => {
  it('uses the real guard/CSRF check and returns only ephemeral metadata for a valid image', async () => {
    const selectionId = randomUUID();
    const response = await photoUpload(selectionId).expect(200);
    expect(response.body).toEqual({ selectionId, channel: 'camera', ocrConfidence: 0.91, quality: 'readable',
      docType: 'health_insurance', extractionConfidence: 0.8, reviewReasons: [], stored: false, aiBytesSent: 0 });
    expect(response.headers['cache-control']).toBe('no-store');
    expect(preview.mock.calls[0]?.[0]).toBe('user-a');
    expect(buffers).toHaveLength(1);
    expect(buffers[0]?.every((value) => value === 0)).toBe(true);
    expect(JSON.stringify(response.body)).not.toMatch(/Ramesh|Private|buffer|sourceText/);
  });
  it('rejects unauthenticated uploads before the controller or OCR executes', async () => {
    await request(server).post('/api/capture/preview').field('selectionId', randomUUID()).field('channel', 'camera')
      .attach('image', PNG, 'photo.png').expect(401);
    expect(preview).not.toHaveBeenCalled();
    expect(prepare).not.toHaveBeenCalled();
  });
  it('rejects missing CSRF and foreign origins before processing the image', async () => {
    await request(server).post('/api/capture/preview').set('Cookie', headers.Cookie)
      .field('selectionId', randomUUID()).field('channel', 'camera').attach('image', PNG, 'photo.png').expect(403);
    await request(server).post('/api/capture/preview').set({ ...headers, Origin: 'https://elsewhere.example' })
      .field('selectionId', randomUUID()).field('channel', 'camera').attach('image', PNG, 'photo.png').expect(403);
    expect(preview).not.toHaveBeenCalled();
  });
  it('rejects an image MIME that is not JPEG/PNG before OCR', async () => {
    await request(server).post('/api/capture/preview').set(headers).field('selectionId', randomUUID()).field('channel', 'camera')
      .attach('image', PNG, { filename: 'photo.gif', contentType: 'image/gif' }).expect(400);
    expect(prepare).not.toHaveBeenCalled();
  });
  it('rejects fake image bytes and scrubs the allocated upload buffer', async () => {
    await request(server).post('/api/capture/preview').set(headers).field('selectionId', randomUUID()).field('channel', 'camera')
      .attach('image', Buffer.from('%PDF-1.0 fake PNG'), { filename: 'photo.png', contentType: 'image/png' }).expect(400);
    expect(prepare).not.toHaveBeenCalled();
    expect(buffers[0]?.every((value) => value === 0)).toBe(true);
  });
  it('enforces the 10 MiB multipart limit', async () => {
    const overLimit = Buffer.alloc(CAPTURE_MAX_IMAGE_BYTES + 1, 1);
    await request(server).post('/api/capture/preview').set(headers).field('selectionId', randomUUID()).field('channel', 'camera')
      .attach('image', overLimit, { filename: 'large.png', contentType: 'image/png' }).expect(413);
    expect(preview).not.toHaveBeenCalled();
    expect(prepare).not.toHaveBeenCalled();
  });
  it('rejects two images and extra fields/parts', async () => {
    await request(server).post('/api/capture/preview').set(headers).field('selectionId', randomUUID()).field('channel', 'camera')
      .attach('image', PNG, 'one.png').attach('image', PNG, 'two.png').expect(400);
    await request(server).post('/api/capture/preview').set(headers).field('selectionId', randomUUID()).field('channel', 'camera')
      .field('extra', 'not accepted').attach('image', PNG, 'photo.png').expect(400);
    expect(preview).not.toHaveBeenCalled();
    expect(prepare).not.toHaveBeenCalled();
  });
  it('rejects duplicate or invalid request fields and releases buffers', async () => {
    await photoUpload('not-a-uuid').expect(400);
    expect(buffers[0]?.every((value) => value === 0)).toBe(true);
    await request(server).post('/api/capture/preview').set(headers).field('selectionId', randomUUID())
      .field('selectionId', randomUUID()).attach('image', PNG, 'photo.png').expect(400);
    expect(prepare).not.toHaveBeenCalled();
  });
  it('does not accept JSON or an absent image as a photo upload', async () => {
    await request(server).post('/api/capture/preview').set(headers).send({ selectionId: randomUUID(), channel: 'camera' }).expect(400);
    expect(prepare).not.toHaveBeenCalled();
  });
  it('rejects a pixel bomb independently of the small compressed byte size', async () => {
    const bomb = Buffer.from(PNG); bomb.writeUInt32BE(10001, 16);
    await request(server).post('/api/capture/preview').set(headers).field('selectionId', randomUUID()).field('channel', 'camera')
      .attach('image', bomb, { filename: 'bomb.png', contentType: 'image/png' }).expect(400);
    expect(prepare).not.toHaveBeenCalled();
    expect(buffers[0]?.every((value) => value === 0)).toBe(true);
  });
});
