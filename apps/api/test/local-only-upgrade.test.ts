import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { vector } from '@electric-sql/pglite/vector';
import { describe, expect, it } from 'vitest';

describe('local-only upgrade of existing accounts', () => {
  it('quarantines legacy facts and active alerts while retaining human corrections, handled history and unrelated local records', async () => {
    const database = new PGlite({ extensions: { vector } });
    try {
      await database.exec('CREATE ROLE anon; CREATE ROLE authenticated;');
      for (const file of ['0001_caredesk_phase1.sql', '0002_processing_actions.sql', '0003_model_free_processing.sql', '0004_local_first_privacy.sql']) {
        const sql = await readFile(new URL(`../../../supabase/migrations/${file}`, import.meta.url), 'utf8');
        await database.exec(`BEGIN;\n${sql}\nCOMMIT;`);
      }
      const owner = randomUUID();
      const other = randomUUID();
      const source = randomUUID();
      const otherSource = randomUUID();
      const legacyItem = randomUUID();
      const localItem = randomUUID();
      const approval = randomUUID();
      const openAction = randomUUID();
      const handledAction = randomUUID();
      const unaffectedAction = randomUUID();
      for (const id of [owner, other]) {
        await database.query('INSERT INTO users(id,email,google_id,refresh_token_encrypted) VALUES($1,$2,$3,$4)',
          [id, `${id}@example.test`, id, 'synthetic-encrypted-token']);
      }
      await database.query('UPDATE users SET local_only=false,allow_external_ai=true WHERE id=$1', [owner]);
      for (const [id, userId] of [[source, owner], [otherSource, other]]) {
        await database.query("INSERT INTO sources(id,user_id,type) VALUES($1,$2,'drive')", [id, userId]);
      }
      for (const [id, userId, sourceId] of [[legacyItem, owner, source], [localItem, other, otherSource]]) {
        await database.query(`INSERT INTO items(id,user_id,source_id,external_id,source_type,title,mime_type,external_link,
          status,content_version,processed_version,requested_version,queued_version,correction_version,failure_reason,review_reasons)
          VALUES($1::uuid,$2,$3,$1::text,'drive','Synthetic policy','application/pdf','https://drive.google.com/file/d/synthetic/view',
            'done','current-v2','current-v2','older-v1','current-v2',4,'Old retry note',ARRAY['previous_review_reason'])`,
        [id, userId, sourceId]);
      }
      const overrides = { provider: 'Human-confirmed provider', expiry_date: '2027-12-31', confidence: 1 };
      const oldFields = { doc_type: 'health_insurance', provider: 'Historical extracted provider', expiry_date: '2026-12-31', confidence: 0.96 };
      await database.query(`INSERT INTO extractions(user_id,item_id,doc_type,fields,manual_overrides)
        VALUES($1,$2,'health_insurance',$3::jsonb,$4::jsonb)`, [owner, legacyItem, JSON.stringify(oldFields), JSON.stringify(overrides)]);
      await database.query(`INSERT INTO extractions(user_id,item_id,doc_type,fields)
        VALUES($1,$2,'health_insurance',$3::jsonb)`, [other, localItem, JSON.stringify({ ...oldFields, processing: { engine: 'local_rules' } })]);
      await database.query(`INSERT INTO external_ai_approvals(id,user_id,item_id,purpose,content_version,correction_version)
        VALUES($1,$2,$3,'extraction','current-v2',4)`, [approval, owner, legacyItem]);
      for (const [id, userId, itemId, status] of [
        [openAction, owner, legacyItem, 'open'], [handledAction, owner, legacyItem, 'handled'], [unaffectedAction, other, localItem, 'open'],
      ]) {
        await database.query(`INSERT INTO action_items(id,user_id,kind,severity,title,detail,status,handled_at,dedupe_key,evidence_item_ids)
          VALUES($1::uuid,$2,'expiring','warn','Historical alert','Retained history',$3,
            CASE WHEN $3='handled' THEN '2026-11-20T10:00:00Z'::timestamptz ELSE NULL END,$1::text,$4::uuid[])`,
        [id, userId, status, [itemId]]);
      }
      const handledBefore = (await database.query('SELECT * FROM action_items WHERE id=$1', [handledAction])).rows[0];
      const localBefore = (await database.query('SELECT * FROM items WHERE id=$1', [localItem])).rows[0];
      const unaffectedBefore = (await database.query('SELECT * FROM action_items WHERE id=$1', [unaffectedAction])).rows[0];

      const upgrade = await readFile(new URL('../../../supabase/migrations/0005_local_correction_rules.sql', import.meta.url), 'utf8');
      await database.exec(`BEGIN;\n${upgrade}\nCOMMIT;`);

      expect((await database.query(`SELECT status,content_version,processed_version,requested_version,queued_version,
        correction_version,failure_reason,review_reasons FROM items WHERE id=$1`, [legacyItem])).rows[0]).toEqual({
        status: 'pending', content_version: 'current-v2', processed_version: null, requested_version: 'current-v2',
        queued_version: null, correction_version: 5, failure_reason: null, review_reasons: ['local_rules_reprocessing_required'],
      });
      expect((await database.query('SELECT fields,manual_overrides FROM extractions WHERE item_id=$1', [legacyItem])).rows[0])
        .toEqual({ fields: oldFields, manual_overrides: overrides });
      expect((await database.query('SELECT status,resolved_at IS NOT NULL AS resolved FROM action_items WHERE id=$1', [openAction])).rows[0])
        .toEqual({ status: 'open', resolved: true });
      expect((await database.query('SELECT * FROM action_items WHERE id=$1', [handledAction])).rows[0]).toEqual(handledBefore);
      expect((await database.query('SELECT * FROM items WHERE id=$1', [localItem])).rows[0]).toEqual(localBefore);
      expect((await database.query('SELECT * FROM action_items WHERE id=$1', [unaffectedAction])).rows[0]).toEqual(unaffectedBefore);
      expect((await database.query('SELECT local_only,allow_external_ai FROM users WHERE id=$1', [owner])).rows[0])
        .toEqual({ local_only: true, allow_external_ai: false });
      expect((await database.query('SELECT revoked_at IS NOT NULL AS revoked FROM external_ai_approvals WHERE id=$1', [approval])).rows[0])
        .toEqual({ revoked: true });
      expect((await database.query(`SELECT c.relname AS name,c.relrowsecurity AS protected FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname='public' AND c.relname IN('correction_rules','correction_rule_audit') ORDER BY c.relname`)).rows)
        .toEqual([{ name: 'correction_rule_audit', protected: true }, { name: 'correction_rules', protected: true }]);
    } finally { await database.close(); }
  });
});
