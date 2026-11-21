import 'reflect-metadata';
import { resolve } from 'node:path';
import { config as loadEnv } from 'dotenv';
import { validateEnv } from './common/env';
import { installNetworkGuard } from './common/network-guard';

async function bootstrap() {
  loadEnv({ path: resolve(__dirname, '../../../.env') });
  const configuration = validateEnv(process.env);
  installNetworkGuard({ databaseUrl: configuration.DATABASE_URL, databaseSslMode: configuration.DATABASE_SSL_MODE,
    redisUrl: configuration.REDIS_URL });
  // Load application/provider modules only after transport restrictions are installed.
  const [{ NestFactory }, { AppModule }, { configureApp }, { serveWeb }] = await Promise.all([
    import('@nestjs/core'), import('./app.module'), import('./common/configure-app'), import('./common/serve-web'),
  ]);
  const app = await NestFactory.create(AppModule, { bodyParser: true });
  configureApp(app);
  if (configuration.NODE_ENV === 'production') serveWeb(app);
  await app.listen(configuration.PORT, '0.0.0.0');
}

void bootstrap().catch((error: unknown) => {
  // validateEnv reports field names and safe messages, never environment values.
  if (error instanceof Error && (error.message.startsWith('Invalid configuration:')
    || error.message.startsWith('Production web assets are missing.'))) process.stderr.write(`${error.message}\n`);
  process.stderr.write('CareDesk API could not start. Check configuration and the deployment instructions.\n');
  process.exitCode = 1;
});
