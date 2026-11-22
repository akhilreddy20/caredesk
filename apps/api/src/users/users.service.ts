import { Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import type { Language, User } from '@caredesk/shared';
import type { QueryResultRow } from 'pg';
import { DatabaseService } from '../common/database.service';
import { CryptoService } from '../common/crypto.service';
import { QueueService } from '../common/queue.service';
import { TriageService } from '../triage/triage.service';

export interface CredentialRow extends QueryResultRow {
  id: string;
  email: string;
  google_id: string;
  refresh_token_encrypted: string;
  language: Language;
  created_at: Date;
}
const PUBLIC_COLUMNS = 'id, email, language, created_at';

@Injectable()
export class UsersService {
  constructor(private readonly db: DatabaseService, private readonly crypto: CryptoService, private readonly queue: QueueService,
    private readonly triage: TriageService) {}

  private toPublic(row: Pick<CredentialRow, 'id' | 'email' | 'language' | 'created_at'>): User {
    return { id: row.id, email: row.email, language: row.language, createdAt: new Date(row.created_at).toISOString() };
  }

  async getById(id: string): Promise<User> {
    const result = await this.db.query<CredentialRow>(`SELECT ${PUBLIC_COLUMNS} FROM users WHERE id=$1`, [id]);
    const row = result.rows[0];
    if (!row) throw new UnauthorizedException('Your session has ended. Please sign in again.');
    return this.toPublic(row);
  }

  async getCredentials(id: string): Promise<CredentialRow> {
    const result = await this.db.query<CredentialRow>('SELECT id,email,google_id,refresh_token_encrypted,language,created_at FROM users WHERE id=$1', [id]);
    const row = result.rows[0];
    if (!row) throw new UnauthorizedException('Your session has ended. Please sign in again.');
    return row;
  }

  async saveGoogleUser(googleId: string, email: string, refreshToken: string | undefined): Promise<User> {
    return this.db.withTransaction(async (client) => {
      const existing = await client.query<CredentialRow>('SELECT id,refresh_token_encrypted FROM users WHERE google_id=$1 FOR UPDATE', [googleId]);
      const encrypted = refreshToken ? this.crypto.encrypt(refreshToken, googleId) : existing.rows[0]?.refresh_token_encrypted;
      if (!encrypted) throw new UnauthorizedException('Google did not provide offline access. Please reconnect and grant both requested permissions.');
      const saved = await client.query<CredentialRow>(
        `INSERT INTO users(email,google_id,refresh_token_encrypted) VALUES($1,$2,$3)
         ON CONFLICT(google_id) DO UPDATE SET email=EXCLUDED.email,refresh_token_encrypted=EXCLUDED.refresh_token_encrypted
         RETURNING ${PUBLIC_COLUMNS}`, [email, googleId, encrypted],
      );
      const row = saved.rows[0];
      if (!row) throw new Error('Could not save account');
      return this.toPublic(row);
    });
  }

  async saveRefreshToken(id: string, googleId: string, refreshToken: string): Promise<void> {
    await this.db.query('UPDATE users SET refresh_token_encrypted=$1 WHERE id=$2 AND google_id=$3', [this.crypto.encrypt(refreshToken, googleId), id, googleId]);
  }

  async updateLanguage(id: string, language: Language): Promise<User> {
    const result = await this.db.query<CredentialRow>(`UPDATE users SET language=$1 WHERE id=$2 RETURNING ${PUBLIC_COLUMNS}`, [language, id]);
    const row = result.rows[0];
    if (!row) throw new NotFoundException('Account not found');
    return this.toPublic(row);
  }

  async deleteAllData(id: string): Promise<void> {
    // Foreign keys cascade through members, sources, metadata, and every future-phase table.
    await this.db.query('DELETE FROM users WHERE id=$1', [id]);
    this.triage.clearUser(id);
    await this.queue.removeUserJobs(id).catch(() => undefined);
  }
}
