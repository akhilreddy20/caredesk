import 'reflect-metadata';
import { resolve } from 'node:path';
import { config as loadEnv } from 'dotenv';
import { validateEnv } from './common/env';
import { installNetworkGuard } from './common/network-guard';

async function bootstrap() {
  loadEnv({ path: resolve(__dirname, '../../../.env') });
  const configuration = validateEnv(process.env);
  installNetworkGuard({ databaseUrl: configuration.DATABASE_URL, redisUrl: configuration.REDIS_URL });
  // Load application/provider modules only after transport restrictions are installed.
  const [{ NestFactory }, { AppModule }, { configureApp }] = await Promise.all([
    import('@nestjs/core'), import('./app.module'), import('./common/configure-app'),
  ]);
  const app = await NestFactory.create(AppModule, { bodyParser: true });
  configureApp(app);
  await app.listen(configuration.PORT, '0.0.0.0');
}

void bootstrap().catch((error: unknown) => {
  // validateEnv reports field names and safe messages, never environment values.
  if (error instanceof Error && error.message.startsWith('Invalid configuration:')) process.stderr.write(`${error.message}\n`);
  process.stderr.write('CareDesk API could not start. Check .env and the local-only setup instructions.\n');
  process.exitCode = 1;
});
