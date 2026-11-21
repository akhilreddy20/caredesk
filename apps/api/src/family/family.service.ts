import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { upsertMemberSchema, type FamilyMember, type Relation } from '@caredesk/shared';
import type { QueryResultRow } from 'pg';
import { DatabaseService } from '../common/database.service';
import type { UpsertMemberBody } from './family.dto';

interface MemberRow extends QueryResultRow {
  id: string; user_id: string; name: string; relation: Relation; date_of_birth: string | null;
  aliases: string[]; created_at: Date;
}
const COLUMNS = 'id,user_id,name,relation,date_of_birth::text,aliases,created_at';

@Injectable()
export class FamilyService {
  constructor(private readonly db: DatabaseService) {}
  private toPublic(row: MemberRow): FamilyMember {
    return { id: row.id, userId: row.user_id, name: row.name, relation: row.relation, dateOfBirth: row.date_of_birth, aliases: row.aliases, createdAt: new Date(row.created_at).toISOString() };
  }
  async list(userId: string): Promise<FamilyMember[]> {
    const result = await this.db.query<MemberRow>(`SELECT ${COLUMNS} FROM family_members WHERE user_id=$1 ORDER BY created_at,id`, [userId]);
    return result.rows.map((row) => this.toPublic(row));
  }
  async upsert(userId: string, input: UpsertMemberBody): Promise<FamilyMember> {
    const parsed = upsertMemberSchema.safeParse(input);
    if (!parsed.success) throw new BadRequestException(parsed.error.issues.map((issue) => issue.message));
    const member = parsed.data;
    const aliases = [...new Set(member.aliases.map((alias) => alias.trim()).filter(Boolean))];
    const values = [member.name, member.relation, member.dateOfBirth ?? null, aliases, userId];
    const result = member.id
      ? await this.db.query<MemberRow>(`UPDATE family_members SET name=$1,relation=$2,date_of_birth=$3,aliases=$4 WHERE user_id=$5 AND id=$6 RETURNING ${COLUMNS}`, [...values, member.id])
      : await this.db.query<MemberRow>(`INSERT INTO family_members(name,relation,date_of_birth,aliases,user_id) VALUES($1,$2,$3,$4,$5) RETURNING ${COLUMNS}`, values);
    const row = result.rows[0];
    if (!row) throw new NotFoundException('Family member not found');
    return this.toPublic(row);
  }
  async remove(userId: string, id: string): Promise<void> {
    const result = await this.db.query('DELETE FROM family_members WHERE id=$1 AND user_id=$2', [id, userId]);
    if (!result.rowCount) throw new NotFoundException('Family member not found');
  }
}
