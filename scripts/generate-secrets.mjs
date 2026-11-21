import { randomBytes } from 'node:crypto';

// This command intentionally prints NEW secrets for the local .env file.
// It never reads existing secrets or writes over an existing configuration.
process.stdout.write(`JWT_SECRET=${randomBytes(48).toString('base64url')}\n`);
process.stdout.write(`TOKEN_ENCRYPTION_KEY=${randomBytes(32).toString('base64')}\n`);
