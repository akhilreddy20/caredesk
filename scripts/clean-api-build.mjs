import { rm } from 'node:fs/promises';

// Remove obsolete compiled modules when a provider or service is deleted.
// This path is fixed to compiler output; source files and configuration are untouched.
await rm(new URL('../apps/api/dist/', import.meta.url), { recursive: true, force: true });
