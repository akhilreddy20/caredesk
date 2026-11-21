import 'reflect-metadata';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { configureApp } from './common/configure-app';

async function bootstrap() {
  const app = await NestFactory.create(AppModule, { bodyParser: true });
  const config = app.get(ConfigService);
  configureApp(app);
  await app.listen(config.getOrThrow<number>('PORT'), '0.0.0.0');
}

void bootstrap().catch(() => {
  // Nest displays sanitized config validation; never dump provider/DB credential objects.
  process.stderr.write('CareDesk API could not start. Check .env and the setup instructions.\n');
  process.exitCode = 1;
});
