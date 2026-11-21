import { Injectable, Logger, type OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Pool, type PoolClient, type QueryResult, type QueryResultRow } from 'pg';
import { databaseTarget } from '../../../../scripts/storage-policy.cjs';

@Injectable()
export class DatabaseService implements OnApplicationShutdown {
  readonly pool: Pool;
  private readonly logger = new Logger(DatabaseService.name);

  constructor(config: ConfigService) {
    const caPath = config.get<string>('DATABASE_SSL_CA');
    const connectionString = config.getOrThrow<string>('DATABASE_URL');
    const sslMode = config.get<'verify-full' | 'disable'>('DATABASE_SSL_MODE', 'verify-full');
    databaseTarget(connectionString, sslMode);
    this.pool = new Pool({
      connectionString,
      ssl: sslMode === 'disable' ? false : {
        rejectUnauthorized: true,
        ...(caPath ? { ca: readFileSync(resolve(__dirname, '../../../../', caPath), 'utf8') } : {}),
      },
      max: 10,
      connectionTimeoutMillis: 5000,
      idleTimeoutMillis: 30000,
      statement_timeout: 20000,
      application_name: 'caredesk-api',
      options: '-c search_path=public,extensions,pg_catalog',
    });
    this.pool.on('connect', (client) => {
      // Queued first on each new connection, including existing pgvector installs.
      void client.query(`SELECT set_config('search_path',format('public,%I,pg_catalog',n.nspname),false)
        FROM pg_extension e JOIN pg_namespace n ON n.oid=e.extnamespace WHERE e.extname='vector'`)
        .catch(() => this.logger.warn('Database schema configuration failed. Check migrations.'));
    });
    this.pool.on('error', () => this.logger.warn('Database connection failed. Check database connectivity.'));
  }

  query<T extends QueryResultRow>(text: string, values: unknown[] = []): Promise<QueryResult<T>> {
    return this.pool.query<T>(text, values);
  }

  async withTransaction<T>(operation: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await operation(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async onApplicationShutdown() { await this.pool.end(); }
}
