#!/usr/bin/env node
import { readFile, readdir } from 'node:fs/promises';
import { resolve, relative, dirname, basename } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const AI_PACKAGES = /^(?:(?:openai|ai|ollama|ollama-js|anthropic|cohere-ai|voyageai|voyageai-node|replicate|groq-sdk|langchain|node-llama-cpp)(?:$|\/|@)|@(?:anthropic-ai|ai-sdk|langchain|mistralai|mlc-ai)\/|@google\/(?:generative-ai|genai)(?:$|\/|@)|@(?:huggingface|xenova)\/(?:inference|transformers)(?:$|\/|@)|@google-cloud\/(?:vertexai|aiplatform)(?:$|\/|@)|@azure\/(?:openai|ai-(?:openai|inference))(?:$|\/|@)|@aws-sdk\/client-bedrock)/i;
const AI_HOSTS = /(?:api\.(?:anthropic|openai|voyageai|cohere|groq|mistral)\.com|api\.replicate\.com|(?:generativelanguage|aiplatform)\.googleapis\.com|(?:^|\.)openai\.azure\.com|api-inference\.huggingface\.co|openrouter\.ai)/i;
const TRANSPORTS = new Set(['http', 'https', 'http2', 'net', 'tls', 'undici', 'node-fetch', 'axios', 'got', 'superagent']);
const RUNTIME_GUARD = 'apps/api/src/common/network-guard.ts';
const STORAGE_POLICY = 'scripts/storage-policy.cjs';
const REVIEWED_SCRIPTS = [STORAGE_POLICY, 'scripts/verify-event-storage.mjs'];
const TYPESCRIPT = /\.[cm]?[jt]sx?$/;
const TEST_FILE = /(?:\.test\.|\.spec\.|\/test\/)/;
const OMIT = new Set(['node_modules', 'dist', '.git', '.artifacts', '.vite']);

export function isAiPackage(name) { return AI_PACKAGES.test(name); }
export function inspectSource(source, filename) {
  const failures = [];
  const ast = ts.createSourceFile(filename, source, ts.ScriptTarget.Latest, true, filename.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const api = filename.startsWith('apps/api/src/') || filename === STORAGE_POLICY;
  function report(node, message) {
    const line = ast.getLineAndCharacterOfPosition(node.getStart(ast)).line + 1;
    failures.push(`${filename}:${line}: ${message}`);
  }
  function moduleName(node) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return node.moduleSpecifier;
    if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword
      || (ts.isIdentifier(node.expression) && node.expression.text === 'require'))) return node.arguments[0];
    return undefined;
  }
  function visit(node) {
    const imported = moduleName(node);
    if (imported) {
      if (!ts.isStringLiteral(imported)) report(node, 'Computed runtime imports are forbidden; dependency names must be reviewable.');
      else {
        const name = imported.text;
        if (isAiPackage(name)) report(node, 'AI SDK import is forbidden.');
        if (api && filename !== RUNTIME_GUARD && TRANSPORTS.has(name.replace(/^node:/, ''))) report(node, 'Direct network transports belong only in the reviewed network guard.');
      }
    }
    if ((ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateHead(node))
      && (AI_HOSTS.test(node.text) || /https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\]):(?:11434|1234)(?:\/|$)/i.test(node.text))) {
      report(node, 'Language-model endpoint is forbidden.');
    }
    if (api && filename !== RUNTIME_GUARD && ts.isCallExpression(node)) {
      const expression = node.expression;
      if ((ts.isIdentifier(expression) && expression.text === 'fetch')
        || (ts.isPropertyAccessExpression(expression) && expression.name.text === 'fetch'
          && ['globalThis', 'global', 'window'].includes(expression.expression.getText(ast)))) report(node, 'Direct fetch is forbidden outside the guarded transport.');
    }
    ts.forEachChild(node, visit);
  }
  visit(ast);
  return failures;
}

async function files(directory) {
  let entries;
  try { entries = await readdir(directory, { withFileTypes: true }); } catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  return (await Promise.all(entries.filter((entry) => !OMIT.has(entry.name)).map((entry) => {
    const path = resolve(directory, entry.name);
    return entry.isDirectory() ? files(path) : entry.isFile() ? [path] : [];
  }))).flat();
}

export async function inspectRepository(root = ROOT) {
  const failures = [];
  let sourceCount = 0;
  for (const folder of ['apps', 'packages']) {
    for (const path of await files(resolve(root, folder))) {
      const name = relative(root, path).replaceAll('\\', '/');
      if (!TYPESCRIPT.test(name) || TEST_FILE.test(name) || !name.includes('/src/')) continue;
      sourceCount += 1;
      failures.push(...inspectSource(await readFile(path, 'utf8'), name));
    }
  }
  // Operational scripts also receive SDK/import/endpoint checks. The no-I/O
  // storage policy additionally retains the API's direct-transport restrictions.
  for (const name of REVIEWED_SCRIPTS) {
    try {
      const source = await readFile(resolve(root, name), 'utf8');
      sourceCount += 1;
      failures.push(...inspectSource(source, name));
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  for (const path of [resolve(root, 'package.json'), ...(await files(resolve(root, 'apps'))), ...(await files(resolve(root, 'packages')))].filter((path) => basename(path) === 'package.json')) {
    const manifest = JSON.parse(await readFile(path, 'utf8'));
    for (const section of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
      for (const [name, version] of Object.entries(manifest[section] ?? {})) {
        if (isAiPackage(name) || (typeof version === 'string' && version.startsWith('npm:') && isAiPackage(version.slice(4)))) {
          failures.push(`${relative(root, path)}: AI SDK dependency ${name} is forbidden.`);
        }
      }
    }
  }
  const lock = await readFile(resolve(root, 'pnpm-lock.yaml'), 'utf8');
  for (const line of lock.split('\n')) {
    const match = line.match(/^\s{2}['"]?([^\s:'"]+(?:\/[^\s:'"]+)?)@[^:]+:\s*$/);
    if (match && isAiPackage(match[1])) failures.push(`pnpm-lock.yaml: AI SDK ${match[1]} is present in the resolved dependency tree.`);
  }
  let installed = [];
  try { installed = await readdir(resolve(root, 'node_modules/.pnpm')); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  for (const entry of installed) {
    const name = entry.replace(/^(@[^+]+)\+/, '$1/');
    if (isAiPackage(name)) failures.push(`node_modules/.pnpm: AI SDK ${entry} remains installed; reinstall the clean lockfile.`);
  }
  return { failures: [...new Set(failures)], sourceCount, installedDependencyDirectories: installed.length };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const report = await inspectRepository();
  if (report.failures.length) { console.error(report.failures.join('\n')); process.exitCode = 1; }
  else console.log(`No-AI check passed: ${report.sourceCount} runtime source files, workspace manifests, lockfile and ${report.installedDependencyDirectories} installed dependency directories checked.`);
}
