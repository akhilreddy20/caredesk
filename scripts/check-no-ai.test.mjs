import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { inspectRepository, inspectSource, isAiPackage } from './check-no-ai.mjs';
import { databaseTarget, redisTarget } from './storage-policy.cjs';

test('AI SDK names and aliases are rejected without rejecting ordinary local tools', () => {
  for (const name of ['openai', 'openai@4.0.0', '@anthropic-ai/sdk', '@ai-sdk/openai', 'ollama', '@google/genai', '@huggingface/inference', '@aws-sdk/client-bedrock-runtime']) assert.equal(isAiPackage(name), true, name);
  for (const name of ['googleapis', 'mammoth', 'pdf-parse', 'transliteration', 'typescript', 'tailwindcss']) assert.equal(isAiPackage(name), false, name);
});
test('runtime SDK imports, endpoints, direct fetch and computed imports fail inspection', () => {
  for (const source of [
    'import Client from "openai";', 'const client = require("@anthropic-ai/sdk");',
    'const endpoint = "https://api.voyageai.com/v1/embeddings";',
    'const response = await fetch(process.env.REMOTE_URL);',
    'const module = await import(providerName);', 'import { request } from "node:https";',
    'const endpoint = "http://127.0.0.1:11434/api/chat";',
  ]) assert.ok(inspectSource(source, 'apps/api/src/extraction/unsafe.ts').length > 0, source);
  assert.deepEqual(inspectSource('import { PDFParse } from "pdf-parse"; const type = "health_insurance";', 'apps/api/src/extraction/local.ts'), []);
  assert.ok(inspectSource('const { request } = require("node:https");', 'scripts/storage-policy.cjs').length > 0);
  assert.ok(inspectSource('fetch("https://example.test");', 'scripts/storage-policy.cjs').length > 0);
});
test('manifest aliases, transitive lock entries and installed SDKs are detected', async () => {
  const root = await mkdtemp(join(tmpdir(), 'caredesk-no-ai-'));
  try {
    await mkdir(join(root, 'apps/api/src'), { recursive: true });
    await mkdir(join(root, 'packages'), { recursive: true });
    await mkdir(join(root, 'node_modules/.pnpm/@anthropic-ai+sdk@1.0.0'), { recursive: true });
    await writeFile(join(root, 'package.json'), JSON.stringify({ dependencies: { disguised: 'npm:openai@4.0.0' } }));
    await writeFile(join(root, 'pnpm-lock.yaml'), "packages:\n  '@google/genai@1.0.0':\n    resolution: {}\n");
    await writeFile(join(root, 'apps/api/src/index.ts'), 'export const local = true;');
    const result = await inspectRepository(root);
    assert.ok(result.failures.some((entry) => entry.includes('disguised')));
    assert.ok(result.failures.some((entry) => entry.includes('resolved dependency tree')));
    assert.ok(result.failures.some((entry) => entry.includes('remains installed')));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('event storage verification is checked for AI SDKs and endpoints', async () => {
  const root = await mkdtemp(join(tmpdir(), 'caredesk-no-ai-scripts-'));
  try {
    await mkdir(join(root, 'scripts'));
    await writeFile(join(root, 'package.json'), '{}');
    await writeFile(join(root, 'pnpm-lock.yaml'), 'packages: {}\n');
    await writeFile(join(root, 'scripts/storage-policy.cjs'), 'module.exports = {};');
    const withoutVerifier = await inspectRepository(root);
    assert.deepEqual(withoutVerifier.failures, []);
    assert.equal(withoutVerifier.sourceCount, 1);

    await writeFile(join(root, 'scripts/verify-event-storage.mjs'), [
      'import Client from "openai";',
      'const endpoint = "https://api.anthropic.com/v1/messages";',
    ].join('\n'));
    const withVerifier = await inspectRepository(root);
    assert.equal(withVerifier.sourceCount, 2);
    assert.ok(withVerifier.failures.some((entry) => entry.includes('scripts/verify-event-storage.mjs:1: AI SDK import is forbidden.')));
    assert.ok(withVerifier.failures.some((entry) => entry.includes('scripts/verify-event-storage.mjs:2: Language-model endpoint is forbidden.')));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('migration startup rejects unapproved destinations, URL overrides and unverified Supabase TLS before connecting', async () => {
  const script = fileURLToPath(new URL('./migrate.mjs', import.meta.url));
  // The copied CLI resolves .env in an empty synthetic root, never the developer's
  // real configuration. Package resolution still finds the installed workspace dependencies.
  const artifacts = fileURLToPath(new URL('../.artifacts/', import.meta.url));
  await mkdir(artifacts, { recursive: true });
  const isolatedRoot = await mkdtemp(join(artifacts, 'migration-policy-'));
  const isolatedScripts = join(isolatedRoot, 'scripts');
  await mkdir(isolatedScripts);
  const isolatedScript = join(isolatedScripts, 'migrate.mjs');
  await writeFile(isolatedScript, await readFile(script));
  await writeFile(join(isolatedScripts, 'storage-policy.cjs'), await readFile(new URL('./storage-policy.cjs', import.meta.url)));
  await writeFile(join(isolatedScripts, 'migration-runner.mjs'), await readFile(new URL('./migration-runner.mjs', import.meta.url)));
  try { for (const [url, mode] of [
    ['postgres://local:private-synthetic@remote.example.test/database', 'verify-full'],
    ['not a URL: private-synthetic', 'verify-full'],
    ['postgres://postgres:private-synthetic@db.abcdefghijklmnopqrst.supabase.co:5432/postgres', 'disable'],
    ['postgres://postgres:private-synthetic@db.abcdefghijklmnopqrst.supabase.co:5432/postgres?sslmode=no-verify', 'verify-full'],
    ['postgres://postgres:private-synthetic@localhost:5432/postgres?host=remote.example.test', 'disable'],
  ]) {
    const result = spawnSync(process.execPath, [isolatedScript], { encoding: 'utf8', env: { ...process.env, DATABASE_URL: url, DATABASE_SSL_MODE: mode, DATABASE_SSL_CA: '' }, timeout: 3000 });
    assert.notEqual(result.status, 0);
    const output = `${result.stdout}${result.stderr}`;
    assert.match(output, /DATABASE_URL|Hosted Supabase requires/);
    assert.doesNotMatch(output, /private-synthetic/);
  } } finally { await rm(isolatedRoot, { recursive: true, force: true }); }
});

test('pre-build storage policy permits only approved PostgreSQL and Redis destinations', () => {
  assert.deepEqual(databaseTarget('postgres://postgres:secret@db.abcdefghijklmnopqrst.supabase.co:5432/postgres', 'verify-full'),
    { hostname: 'db.abcdefghijklmnopqrst.supabase.co', port: 5432, location: 'supabase', tls: true });
  assert.equal(databaseTarget('postgres://postgres:secret@aws-0-ap-south-1.pooler.supabase.com:5432/postgres').location, 'supabase');
  assert.throws(() => databaseTarget('postgres://postgres:secret@aws-0-ap-south-1.pooler.supabase.com:6543/postgres'));
  assert.equal(databaseTarget('postgres://local:local@[::1]:5433/caredesk', 'disable').hostname, '::1');
  assert.deepEqual(redisTarget('redis://redis:6379'), { hostname: 'redis', port: 6379, location: 'private-docker', tls: false });
  assert.throws(() => redisTarget('redis://redis.example.test:6379'));
  assert.throws(() => databaseTarget('postgres://postgres:secret@db.abcdefghijklmnopqrst.supabase.co.evil.test:5432/postgres'));
  assert.throws(() => databaseTarget('postgres://local:local@localhost:5432/postgres?ssl=0'));
});
