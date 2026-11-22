import { cp, mkdir, rm } from 'node:fs/promises';

// Remove obsolete compiled modules when a provider or service is deleted.
// This path is fixed to compiler output; source files and configuration are untouched.
await rm(new URL('../apps/api/dist/', import.meta.url), { recursive: true, force: true });

// JSON template files are runtime assets, discovered by language filename.
// Both development startup and production compilation run this script first;
// adding a language requires only its file and a restart/rebuild.
await cp(new URL('../apps/api/src/drafts/i18n/', import.meta.url),
  new URL('../apps/api/dist/drafts/i18n/', import.meta.url), { recursive: true });

// The Eval page serves a validated synthetic benchmark snapshot. Missing assets
// are an explicit unavailable state; startup never fabricates or reruns scores.
await mkdir(new URL('../apps/api/dist/evaluation/', import.meta.url), { recursive: true });
try {
  await cp(new URL('../apps/api/src/evaluation/fixtures-report.json', import.meta.url),
    new URL('../apps/api/dist/evaluation/fixtures-report.json', import.meta.url));
} catch (error) {
  if (error?.code !== 'ENOENT') throw error;
}
