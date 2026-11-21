import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { inspectRepository, inspectSource, isAiPackage } from './check-no-ai.mjs';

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

test('migration startup rejects remote and malformed URLs before contacting a database', () => {
  const script = fileURLToPath(new URL('./migrate.mjs', import.meta.url));
  for (const url of ['postgres://local:private-synthetic@remote.example.test/database', 'not a URL: private-synthetic']) {
    const result = spawnSync(process.execPath, [script], { encoding: 'utf8', env: { ...process.env, DATABASE_URL: url, DATABASE_SSL_MODE: 'verify-full', DATABASE_SSL_CA: '' }, timeout: 3000 });
    assert.notEqual(result.status, 0);
    const output = `${result.stdout}${result.stderr}`;
    assert.match(output, /local PostgreSQL|loopback PostgreSQL/);
    assert.doesNotMatch(output, /private-synthetic/);
  }
});
