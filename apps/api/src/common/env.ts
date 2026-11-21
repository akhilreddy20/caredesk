import { z } from 'zod';

const secureOrigin = z.string().url().refine((value) => {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return ['http:', 'https:'].includes(url.protocol) && url.pathname === '/' && !url.search && !url.hash && !url.username && !url.password;
}, 'Must be an http(s) origin without a path').transform((value) => new URL(value).origin);
const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  WEB_ORIGIN: secureOrigin.default('http://localhost:5173'),
  API_ORIGIN: secureOrigin.default('http://localhost:3001'),
  DATABASE_URL: z.string().url().refine((value) => URL.canParse(value) && ['postgres:', 'postgresql:'].includes(new URL(value).protocol)),
  DATABASE_SSL_MODE: z.enum(['verify-full', 'disable']).default('verify-full'),
  DATABASE_SSL_CA: z.string().optional(),
  REDIS_URL: z.string().url().refine((value) => URL.canParse(value) && ['redis:', 'rediss:'].includes(new URL(value).protocol)),
  GOOGLE_CLIENT_ID: z.string().min(5).refine((value) => !value.startsWith('replace-'), 'Provide a real Google OAuth client ID'),
  GOOGLE_CLIENT_SECRET: z.string().min(5).refine((value) => !value.startsWith('replace-'), 'Provide a real Google OAuth client secret'),
  GOOGLE_REDIRECT_URI: z.string().url(),
  JWT_SECRET: z.string().min(32).refine((value) => !value.startsWith('replace-'), 'Generate a JWT secret with pnpm secrets:generate'),
  TOKEN_ENCRYPTION_KEY: z.string().refine((value) => {
    return /^[A-Za-z0-9+/]{43}=$/.test(value) && Buffer.from(value, 'base64').length === 32;
  }, 'Use a base64-encoded 32-byte encryption key (pnpm secrets:generate)'),
  COOKIE_SECURE: z.enum(['true', 'false']).default('false').transform((value) => value === 'true'),
  SESSION_TTL_SECONDS: z.coerce.number().int().min(300).max(604800).default(604800),
  GOOGLE_DOWNLOAD_MAX_BYTES: z.coerce.number().int().min(1024).max(52428800).default(20971520),
  EXTRACT_MAX_INPUT_CHARS: z.coerce.number().int().min(1500).max(100000).default(40000),
  EXTRACTION_MODE: z.enum(['rules', 'local', 'hybrid']).default('rules'),
  LOCAL_ONLY_MODE: z.enum(['true', 'false']).default('false').transform((value) => value === 'true'),
  HYBRID_CONFIDENCE_THRESHOLD: z.coerce.number().min(0).max(1).default(0.7),
  LOCAL_MODEL_URL: z.string().url().default('http://127.0.0.1:11434').refine((value) => {
    const url = new URL(value);
    return url.protocol === 'http:' && ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname)
      && url.pathname === '/' && !url.search && !url.hash && !url.username && !url.password;
  }, 'Use a loopback http origin without credentials, paths, or query parameters'),
  LOCAL_MODEL_NAME: z.string().trim().min(1).max(160).default('qwen2.5:3b')
    .refine((value) => !/cloud|https?:\/\//i.test(value), 'Only an installed local model is allowed'),
  LOCAL_MODEL_TIMEOUT_MS: z.coerce.number().int().min(1000).max(120000).default(60000),
  OCR_ENABLED: z.enum(['true', 'false']).default('true').transform((value) => value === 'true'),
  TESSERACT_PATH: z.string().trim().min(1).max(1024).default('tesseract'),
  OCR_TIMEOUT_MS: z.coerce.number().int().min(1000).max(60000).default(30000),
  OCR_MAX_PAGES: z.coerce.number().int().min(1).max(30).default(10),
  EXTERNAL_AI_API_KEY: z.string().trim().max(512).optional(),
  EXTERNAL_AI_MODEL: z.string().trim().max(160).optional(),
  EXTERNAL_AI_TIMEOUT_MS: z.coerce.number().int().min(1000).max(60000).default(30000),
  WORKER_ENABLED: z.enum(['true', 'false']).default('true').transform((value) => value === 'true'),
  WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(8).default(2),
  SYNC_MAX_ITEMS_PER_SOURCE: z.coerce.number().int().min(1).max(10000).default(1000),
  PERSON_MATCH_THRESHOLD: z.coerce.number().min(0.7).max(1).default(0.82),
  PERSON_MATCH_MARGIN: z.coerce.number().min(0).max(0.3).default(0.06),
}).superRefine((env, ctx) => {
  if (env.GOOGLE_REDIRECT_URI !== `${env.API_ORIGIN}/api/auth/google/callback`) {
    ctx.addIssue({ code: 'custom', path: ['GOOGLE_REDIRECT_URI'], message: 'Must equal API_ORIGIN + /api/auth/google/callback' });
  }
  if (env.NODE_ENV === 'production' && (!env.COOKIE_SECURE || !env.WEB_ORIGIN.startsWith('https:') || !env.API_ORIGIN.startsWith('https:'))) {
    ctx.addIssue({ code: 'custom', path: ['COOKIE_SECURE'], message: 'Production requires secure cookies and HTTPS origins' });
  }
  let db: URL;
  try { db = new URL(env.DATABASE_URL); }
  catch { return; }
  if (env.DATABASE_SSL_MODE === 'disable' && !['localhost', '127.0.0.1', '[::1]', '::1'].includes(db.hostname)) {
    ctx.addIssue({ code: 'custom', path: ['DATABASE_SSL_MODE'], message: 'TLS may only be disabled for a loopback database' });
  }
  for (const name of ['sslmode', 'sslcert', 'sslkey', 'sslrootcert', 'ssl']) {
    if (db.searchParams.has(name)) ctx.addIssue({ code: 'custom', path: ['DATABASE_URL'], message: 'Use DATABASE_SSL_MODE and DATABASE_SSL_CA instead of URL SSL parameters' });
  }
});

export function validateEnv(input: Record<string, unknown>) {
  const result = envSchema.safeParse(input);
  if (!result.success) {
    // Never include input values in startup errors: they may contain credentials.
    throw new Error(`Invalid configuration:\n${result.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('\n')}`);
  }
  return result.data;
}
export type Environment = ReturnType<typeof validateEnv>;
