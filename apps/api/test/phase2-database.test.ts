import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { vector } from '@electric-sql/pglite/vector';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const TABLES = ['users', 'family_members', 'sources', 'items', 'extractions', 'chunks', 'links', 'action_items', 'notifications'] as const;
const DOC_TYPES = [
  'health_insurance', 'term_insurance', 'motor_insurance', 'rc', 'puc', 'driving_licence',
  'identity', 'rent_agreement', 'property_tax', 'utility_bill', 'premium_receipt', 'renewal_notice',
  'lab_report', 'warranty', 'other',
] as const;
let database: PGlite;
let phase1Sql: string;
let phase2Sql: string;
let modelFreeSql: string;
let localPrivacySql: string;
let correctionRulesSql: string;
let vehicleMaskingSql: string;

async function insertId(sql: string, values: unknown[] = [], db = database): Promise<string> {
  const result = await db.query<{ id: string }>(`${sql} RETURNING id`, values);
  const id = result.rows[0]?.id;
  if (!id) throw new Error('The synthetic database fixture could not be created.');
  return id;
}
async function user(db = database): Promise<string> {
  const subject = randomUUID();
  return insertId('INSERT INTO users(email,google_id,refresh_token_encrypted) VALUES($1,$2,$3)',
    [`${subject}@example.test`, subject, 'synthetic-encrypted-token'], db);
}
function source(userId: string, type: 'drive' | 'gmail' = 'drive', db = database): Promise<string> {
  return insertId('INSERT INTO sources(user_id,type,config) VALUES($1,$2,$3::jsonb)', [userId, type, '{}'], db);
}
function member(userId: string, name = 'Ramesh Kumar', db = database): Promise<string> {
  return insertId("INSERT INTO family_members(user_id,name,relation,aliases) VALUES($1,$2,'other',$3)",
    [userId, name, ['Ramesh K.', 'K Ramesh', 'रमेश']], db);
}
function item(userId: string, sourceId: string, type: 'drive' | 'gmail' = 'drive', db = database): Promise<string> {
  return insertId(`INSERT INTO items(user_id,source_id,external_id,source_type,title,mime_type,external_link)
    VALUES($1,$2,$3,$4,'Synthetic metadata','application/pdf','https://drive.google.com/file/d/synthetic/view')`,
  [userId, sourceId, randomUUID(), type], db);
}
function extraction(userId: string, itemId: string, docType = 'health_insurance', covered: string[] = [], db = database): Promise<string> {
  return insertId('INSERT INTO extractions(user_id,item_id,doc_type,covered_member_ids) VALUES($1,$2,$3,$4)',
    [userId, itemId, docType, covered], db);
}
async function graph() {
  const userId = await user();
  const sourceId = await source(userId);
  const memberId = await member(userId);
  const secondMemberId = await member(userId, 'Sunita Kumar');
  const itemId = await item(userId, sourceId);
  const relatedItemId = await item(userId, sourceId);
  const extractionId = await extraction(userId, itemId, 'health_insurance', [memberId, secondMemberId]);
  await database.query(`UPDATE extractions SET member_id=$1,person_name='Ramesh Kumar',
    covered_persons=$2,manual_overrides=$3::jsonb WHERE id=$4`,
  [memberId, ['Ramesh Kumar', 'Sunita Kumar'], JSON.stringify({ provider: 'Corrected synthetic insurer' }), extractionId]);
  await database.query(`UPDATE items SET content_version='v1',processed_version='v1',queued_version='v1',
    status='done',email_excerpt='Synthetic bounded excerpt',email_sender='synthetic@example.test' WHERE id=$1`, [itemId]);
  await insertId("INSERT INTO chunks(item_id,content,idx,origin) VALUES($1,'Short synthetic corrected evidence',0,'correction')", [itemId]);
  const itemLinkId = await insertId(`INSERT INTO links(user_id,from_item_id,to_item_id,relation,score,reason,conflicts)
    VALUES($1,$2,$3,'receipt_for',0.99,'Synthetic matching reference',$4::jsonb)`,
  [userId, relatedItemId, itemId, JSON.stringify([{ kind: 'amount', itemIds: [relatedItemId, itemId], left: 100, right: 120, detail: 'Synthetic difference' }])]);
  const memberLinkId = await insertId(`INSERT INTO links(user_id,from_item_id,to_member_id,relation,score,reason)
    VALUES($1,$2,$3,'report_for',0.98,'Synthetic family assignment')`, [userId, relatedItemId, memberId]);
  const actionId = await insertId(`INSERT INTO action_items(user_id,member_id,kind,severity,title,detail,title_en,detail_en,
    title_hi,detail_hi,suggested_next_step,suggested_next_step_hi,translation_status,translation_fingerprint,evidence_item_ids,dedupe_key)
    VALUES($1,$2,'mismatch','warn','Synthetic difference','Review the synthetic evidence','Synthetic difference','Review the synthetic evidence',
    'अंतर','दस्तावेज़ जाँचें','Confirm the amount','राशि जाँचें','template','synthetic-fingerprint',$3,$4)`,
  [userId, memberId, [itemId, relatedItemId], randomUUID()]);
  await insertId("INSERT INTO notifications(user_id,action_item_id,channel) VALUES($1,$2,'email')", [userId, actionId]);
  return { userId, sourceId, memberId, secondMemberId, itemId, relatedItemId, extractionId, itemLinkId, memberLinkId, actionId };
}

beforeAll(async () => {
  [phase1Sql, phase2Sql, modelFreeSql, localPrivacySql, correctionRulesSql, vehicleMaskingSql] = await Promise.all([
    readFile(new URL('../../../supabase/migrations/0001_caredesk_phase1.sql', import.meta.url), 'utf8'),
    readFile(new URL('../../../supabase/migrations/0002_processing_actions.sql', import.meta.url), 'utf8'),
    readFile(new URL('../../../supabase/migrations/0003_model_free_processing.sql', import.meta.url), 'utf8'),
    readFile(new URL('../../../supabase/migrations/0004_local_first_privacy.sql', import.meta.url), 'utf8'),
    readFile(new URL('../../../supabase/migrations/0005_local_correction_rules.sql', import.meta.url), 'utf8'),
    readFile(new URL('../../../supabase/migrations/0006_mask_vehicle_identifiers.sql', import.meta.url), 'utf8'),
  ]);
  database = new PGlite({ extensions: { vector } });
  await database.exec('CREATE ROLE anon; CREATE ROLE authenticated;');
  // Apply the original SQL, in the same transaction boundaries as the migration runner.
  await database.exec(`BEGIN;\n${phase1Sql}\nCOMMIT;`);
  await database.exec(`BEGIN;\n${phase2Sql}\nCOMMIT;`);
  await database.exec(`BEGIN;\n${modelFreeSql}\nCOMMIT;`);
  await database.exec(`BEGIN;\n${localPrivacySql}\nCOMMIT;`);
  await database.exec(`BEGIN;\n${correctionRulesSql}\nCOMMIT;`);
  await database.exec(`BEGIN;\n${vehicleMaskingSql}\nCOMMIT;`);
});
beforeEach(async () => { await database.exec('TRUNCATE TABLE public.users CASCADE;'); });
afterAll(async () => { await database?.close(); });

describe('Phase 2 migrations on actual PostgreSQL', () => {
  it('masks historical vehicle fields, evidence and handled alert text without dropping the human decision', async () => {
    const previous = new PGlite({ extensions: { vector } });
    try {
      for (const migration of [phase1Sql, phase2Sql, modelFreeSql, localPrivacySql, correctionRulesSql]) {
        await previous.exec(`BEGIN;\n${migration}\nCOMMIT;`);
      }
      const owner = await user(previous);
      const selected = await source(owner, 'drive', previous);
      const document = await item(owner, selected, 'drive', previous);
      const extracted = await extraction(owner, document, 'rc', [], previous);
      const fullPlate = 'TS09AB1234';
      const evidence = [{ field: 'vehicle_reg', quote: `Vehicle registration: ${fullPlate}`, page: 1, line: 2 }];
      await previous.query(`UPDATE extractions SET vehicle_reg=$2,summary=$3,evidence=$4::jsonb,
        fields=$5::jsonb,manual_overrides=$6::jsonb WHERE id=$1`, [
        extracted, fullPlate, `Registered vehicle ${fullPlate}`, JSON.stringify(evidence),
        JSON.stringify({ doc_type: 'rc', vehicle_reg: fullPlate, summary: `Registered vehicle ${fullPlate}`, evidence, processing: { engine: 'local_rules' } }),
        JSON.stringify({ vehicle_reg: fullPlate }),
      ]);
      await previous.query(`UPDATE items SET title=$2,email_excerpt=$3,status='done',content_version='v1',
        processed_version='v1',queued_version='v1' WHERE id=$1`,
      [document, `RC for ${fullPlate}`, `Your registered vehicle is ${fullPlate}.`]);
      await previous.query('INSERT INTO chunks(item_id,content,idx,origin) VALUES($1,$2,0,\'source\')',
        [document, `Vehicle registration: ${fullPlate}`]);
      const handledAt = '2026-11-20T10:00:00Z';
      const action = await insertId(`INSERT INTO action_items(user_id,kind,severity,title,detail,title_en,detail_en,
        title_hi,detail_hi,suggested_next_step,suggested_next_step_hi,status,handled_at,dedupe_key,evidence_item_ids)
        VALUES($1,'missing','warn',$2,$2,$2,$2,$2,$2,$2,$2,'handled',$3,$4,$5)`,
      [owner, `Confirm motor cover for ${fullPlate}`, handledAt, `${owner}:missing:motor:${fullPlate}`, [document]], previous);

      await previous.exec(`BEGIN;\n${vehicleMaskingSql}\nCOMMIT;`);

      const rows = await previous.query<{ content: string }>(`
        SELECT to_jsonb(e)::text AS content FROM extractions e
        UNION ALL SELECT to_jsonb(c)::text FROM chunks c
        UNION ALL SELECT to_jsonb(i)::text FROM items i
        UNION ALL SELECT to_jsonb(a)::text FROM action_items a`);
      expect(JSON.stringify(rows.rows)).not.toContain(fullPlate);
      expect((await previous.query(`SELECT vehicle_reg,fields->>'vehicle_reg' AS field_value,
        manual_overrides->>'vehicle_reg' AS correction_value FROM extractions WHERE id=$1`, [extracted])).rows)
        .toEqual([{ vehicle_reg: '1234', field_value: '1234', correction_value: '1234' }]);
      expect((await previous.query(`SELECT id,status,handled_at=$2::timestamptz AS decision_time_preserved,
        evidence_item_ids FROM action_items WHERE id=$1`, [action, handledAt])).rows)
        .toEqual([{ id: action, status: 'handled', decision_time_preserved: true, evidence_item_ids: [document] }]);
    } finally { await previous.close(); }
  });

  it('removes embeddings while preserving existing facts, human corrections, chunks and handled decisions', async () => {
    const previous = new PGlite({ extensions: { vector } });
    try {
      await previous.exec(`BEGIN;\n${phase1Sql}\n${phase2Sql}\nCOMMIT;`);
      const owner = await user(previous);
      const selected = await source(owner, 'drive', previous);
      const record = await item(owner, selected, 'drive', previous);
      const extracted = await extraction(owner, record, 'health_insurance', [], previous);
      await previous.query('UPDATE extractions SET fields=$2::jsonb,manual_overrides=$3::jsonb WHERE id=$1',
        [extracted, JSON.stringify({ expiry_date: '2027-12-31' }), JSON.stringify({ expiry_date: '2027-12-31' })]);
      await previous.query("INSERT INTO chunks(item_id,content,idx,origin,embedding_model,embedding) VALUES($1,'Human corrected expiry',0,'correction','old-model',$2)",
        [record, JSON.stringify([1, ...Array<number>(1023).fill(0)])]);
      const action = await insertId(`INSERT INTO action_items(user_id,kind,severity,title,detail,status,handled_at,dedupe_key,translation_status)
        VALUES($1,'expiring','warn','Old wording','Old detail','handled',now(),'preserved-decision','generated')`, [owner], previous);
      const facts = (await previous.query('SELECT id,item_id,fields,manual_overrides FROM extractions')).rows;
      const decisions = (await previous.query('SELECT id,status,handled_at,dedupe_key,evidence_item_ids FROM action_items')).rows;
      await previous.exec(`BEGIN;\n${modelFreeSql}\nCOMMIT;`);
      expect((await previous.query('SELECT id,item_id,fields,manual_overrides FROM extractions')).rows).toEqual(facts);
      expect((await previous.query('SELECT id,status,handled_at,dedupe_key,evidence_item_ids FROM action_items')).rows).toEqual(decisions);
      expect((await previous.query('SELECT content,origin,idx FROM chunks')).rows).toEqual([{ content: 'Human corrected expiry', origin: 'correction', idx: 0 }]);
      await expect(previous.query("UPDATE action_items SET translation_status='template' WHERE id=$1", [action])).resolves.toBeDefined();
      expect((await previous.query("SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='chunks' AND column_name='embedding'")).rows).toEqual([]);
    } finally { await previous.close(); }
  });

  it('preserves Phase 1 identities, metadata, aliases, and source settings while upgrading document types', async () => {
    const legacy = new PGlite({ extensions: { vector } });
    try {
      await legacy.exec('CREATE ROLE anon; CREATE ROLE authenticated;');
      await legacy.exec(`BEGIN;\n${phase1Sql}\nCOMMIT;`);
      const userId = await user(legacy);
      const memberId = await member(userId, 'Ramesh Kumar', legacy);
      const driveId = await source(userId, 'drive', legacy);
      const gmailId = await source(userId, 'gmail', legacy);
      await legacy.query("UPDATE users SET language='hi',created_at='2025-01-02T03:04:05Z' WHERE id=$1", [userId]);
      await legacy.query("UPDATE family_members SET relation='father',date_of_birth='1965-07-12',created_at='2025-01-03T03:04:05Z' WHERE id=$1", [memberId]);
      await legacy.query("UPDATE sources SET config=$2::jsonb,last_synced_at='2026-11-19T10:00:00Z' WHERE id=$1",
        [driveId, JSON.stringify({ folderId: 'family-folder', folderName: 'Parent documents' })]);
      await legacy.query("UPDATE sources SET config=$2::jsonb,last_synced_at='2026-11-19T11:00:00Z' WHERE id=$1",
        [gmailId, JSON.stringify({ query: '{renewal premium report} newer_than:2y', labelId: 'FamilyDocuments' })]);
      const oldTypes = [
        ['vehicle_registration', 'rc'], ['aadhaar', 'identity'], ['pan', 'identity'],
        ['electricity_bill', 'utility_bill'], ['gas_bill', 'utility_bill'],
      ] as const;
      const legacyExtractions: { id: string; itemId: string; expected: string }[] = [];
      for (const [before, after] of oldTypes) {
        const itemId = await item(userId, driveId, 'drive', legacy);
        await legacy.query(`UPDATE items SET title=$2,status='done',modified_at='2026-11-18T09:00:00Z',
          created_at='2025-06-01T12:00:00Z' WHERE id=$1`, [itemId, `Synthetic ${before} ending 1234`]);
        const extractionId = await insertId(`INSERT INTO extractions(user_id,item_id,member_id,doc_type,reference_last4,fields)
          VALUES($1,$2,$3,$4,'1234',$5::jsonb)`, [userId, itemId, memberId, before, JSON.stringify({ retained: 'synthetic metadata' })], legacy);
        legacyExtractions.push({ id: extractionId, itemId, expected: after });
      }
      const emailItem = await item(userId, gmailId, 'gmail', legacy);
      const oldLink = await insertId("INSERT INTO links(from_item_id,to_item_id,relation,score) VALUES($1,$2,'receipt_for',0.9)",
        [emailItem, legacyExtractions[0]!.itemId], legacy);
      const oldAction = await insertId(`INSERT INTO action_items(user_id,member_id,kind,severity,title,detail,evidence_item_ids,dedupe_key)
        VALUES($1,$2,'expiring','warn','Existing title','Existing detail',$3,$4)`,
      [userId, memberId, [legacyExtractions[0]!.itemId], randomUUID()], legacy);
      const preservedQueries = [
        'SELECT id,email,google_id,refresh_token_encrypted,language,created_at FROM users ORDER BY id',
        'SELECT id,user_id,name,relation,date_of_birth,aliases,created_at FROM family_members ORDER BY id',
        'SELECT id,user_id,type,config,last_synced_at FROM sources ORDER BY id',
        'SELECT id,user_id,source_id,external_id,source_type,title,mime_type,status,external_link,modified_at,created_at FROM items ORDER BY id',
      ];
      const snapshots = [];
      for (const sql of preservedQueries) snapshots.push((await legacy.query(sql)).rows);
      await legacy.exec(`BEGIN;\n${phase2Sql}\nCOMMIT;`);
      for (const [index, sql] of preservedQueries.entries()) expect((await legacy.query(sql)).rows).toEqual(snapshots[index]);
      for (const existing of legacyExtractions) {
        const updated = await legacy.query('SELECT id,user_id,item_id,member_id,doc_type,reference_last4,fields FROM extractions WHERE id=$1', [existing.id]);
        expect(updated.rows).toEqual([{
          id: existing.id, user_id: userId, item_id: existing.itemId, member_id: memberId,
          doc_type: existing.expected, reference_last4: '1234', fields: { retained: 'synthetic metadata' },
        }]);
      }
      expect((await legacy.query('SELECT user_id,from_item_id,to_item_id,to_member_id FROM links WHERE id=$1', [oldLink])).rows)
        .toEqual([{ user_id: userId, from_item_id: emailItem, to_item_id: legacyExtractions[0]!.itemId, to_member_id: null }]);
      expect((await legacy.query('SELECT title_en,detail_en,translation_status FROM action_items WHERE id=$1', [oldAction])).rows)
        .toEqual([{ title_en: 'Existing title', detail_en: 'Existing detail', translation_status: 'pending' }]);
    } finally { await legacy.close(); }
  });

  it('accepts all Phase 2 document types and rejects removed or unknown types', async () => {
    const owner = await user();
    const drive = await source(owner);
    for (const docType of DOC_TYPES) await expect(extraction(owner, await item(owner, drive), docType)).resolves.toEqual(expect.any(String));
    const invalidItem = await item(owner, drive);
    for (const docType of ['vehicle_registration', 'aadhaar', 'pan', 'electricity_bill', 'gas_bill', 'unknown_type']) {
      await expect(extraction(owner, invalidItem, docType)).rejects.toMatchObject({ code: '23514' });
    }
    expect((await database.query<{ count: number }>('SELECT count(*)::int AS count FROM extractions')).rows[0]?.count).toBe(DOC_TYPES.length);
  });

  it('enforces bounded email excerpts and metadata, and a maximum four-character reference', async () => {
    const owner = await user();
    const gmail = await source(owner, 'gmail');
    const message = await item(owner, gmail, 'gmail');
    const extractionId = await extraction(owner, message, 'renewal_notice');
    await database.query('UPDATE items SET email_excerpt=$2,email_sender=$3,failure_reason=$4 WHERE id=$1',
      [message, 'र'.repeat(1500), 's'.repeat(500), 'f'.repeat(500)]);
    await database.query('UPDATE extractions SET reference_last4=$2 WHERE id=$1', [extractionId, 'A123']);
    for (const [column, value] of [
      ['email_excerpt', 'र'.repeat(1501)], ['email_sender', 's'.repeat(501)], ['failure_reason', 'f'.repeat(501)],
    ] as const) {
      await expect(database.query(`UPDATE items SET ${column}=$2 WHERE id=$1`, [message, value])).rejects.toMatchObject({ code: '23514' });
    }
    await expect(database.query('UPDATE extractions SET reference_last4=$2 WHERE id=$1', [extractionId, 'A1234'])).rejects.toMatchObject({ code: '23514' });
    expect((await database.query('SELECT char_length(email_excerpt) AS excerpt_length FROM items WHERE id=$1', [message])).rows)
      .toEqual([{ excerpt_length: 1500 }]);
    expect((await database.query('SELECT reference_last4 FROM extractions WHERE id=$1', [extractionId])).rows)
      .toEqual([{ reference_last4: 'A123' }]);
  });

  it('allows only one extraction for each source item', async () => {
    const owner = await user();
    const drive = await source(owner);
    const document = await item(owner, drive);
    const first = await extraction(owner, document);
    await expect(extraction(owner, document, 'premium_receipt')).rejects.toMatchObject({ code: '23505' });
    expect((await database.query('SELECT id,doc_type FROM extractions WHERE item_id=$1', [document])).rows)
      .toEqual([{ id: first, doc_type: 'health_insurance' }]);
  });

  it('stores independent inventory and content revisions so stale extraction versions are excluded', async () => {
    const owner = await user();
    const drive = await source(owner);
    const document = await item(owner, drive);
    expect((await database.query(`SELECT content_version,processed_version,queued_version,correction_version,in_scope,status
      FROM items WHERE id=$1`, [document])).rows).toEqual([{
      content_version: '', processed_version: null, queued_version: null, correction_version: 0, in_scope: true, status: 'pending',
    }]);
    await database.query(`UPDATE sources SET last_inventory_at='2026-11-21T10:00:00Z',last_synced_at='2026-11-20T10:00:00Z',
      sync_error='Synthetic retry pending' WHERE id=$1`, [drive]);
    await database.query(`UPDATE items SET content_version='v1',processed_version='v1',queued_version='v1',status='done',
      processed_at='2026-11-20T10:00:00Z' WHERE id=$1`, [document]);
    await database.query("UPDATE items SET content_version='v2',queued_version='v2',status='pending' WHERE id=$1", [document]);
    expect((await database.query('SELECT id FROM items WHERE id=$1 AND processed_version=content_version', [document])).rows).toEqual([]);
    await database.query("UPDATE items SET processed_version='v2',status='done',correction_version=correction_version+1 WHERE id=$1", [document]);
    expect((await database.query('SELECT id,correction_version FROM items WHERE id=$1 AND processed_version=content_version', [document])).rows)
      .toEqual([{ id: document, correction_version: 1 }]);
    expect((await database.query(`SELECT last_inventory_at>last_synced_at AS inventory_is_newer,sync_error
      FROM sources WHERE id=$1`, [drive])).rows).toEqual([{ inventory_is_newer: true, sync_error: 'Synthetic retry pending' }]);
    await expect(database.query('UPDATE sources SET sync_error=$2 WHERE id=$1', [drive, 'x'.repeat(501)])).rejects.toMatchObject({ code: '23514' });
  });
});

describe('Phase 2 ownership and deletion boundaries', () => {
  it('rejects foreign, missing, and null covered-family members on insert and update', async () => {
    const own = await graph();
    const other = await graph();
    for (const covered of [[other.memberId], [randomUUID()], [null]]) {
      await expect(database.query('UPDATE extractions SET covered_member_ids=$2 WHERE id=$1', [own.extractionId, covered]))
        .rejects.toMatchObject({ code: '23514' });
    }
    const newItem = await item(own.userId, own.sourceId);
    await expect(extraction(own.userId, newItem, 'health_insurance', [own.memberId, other.memberId]))
      .rejects.toMatchObject({ code: '23514' });
    await expect(database.query('UPDATE extractions SET user_id=$2 WHERE id=$1', [own.extractionId, other.userId]))
      .rejects.toMatchObject({ code: '23514' });
    expect((await database.query('SELECT covered_member_ids FROM extractions WHERE id=$1', [own.extractionId])).rows)
      .toEqual([{ covered_member_ids: [own.memberId, own.secondMemberId] }]);
  });

  it('accepts a direct report-to-member link and enforces exactly one valid target and member-link uniqueness', async () => {
    const own = await graph();
    expect((await database.query('SELECT user_id,from_item_id,to_item_id,to_member_id,relation FROM links WHERE id=$1', [own.memberLinkId])).rows)
      .toEqual([{ user_id: own.userId, from_item_id: own.relatedItemId, to_item_id: null, to_member_id: own.memberId, relation: 'report_for' }]);
    await expect(database.query(`INSERT INTO links(user_id,from_item_id,to_member_id,relation,score)
      VALUES($1,$2,$3,'report_for',0.9)`, [own.userId, own.relatedItemId, own.memberId])).rejects.toMatchObject({ code: '23505' });
    await expect(database.query(`INSERT INTO links(user_id,from_item_id,to_member_id,relation,score)
      VALUES($1,$2,$3,'receipt_for',0.9)`, [own.userId, own.itemId, own.memberId])).rejects.toMatchObject({ code: '23514' });
    await expect(database.query(`INSERT INTO links(user_id,from_item_id,to_item_id,to_member_id,relation,score)
      VALUES($1,$2,$3,$4,'report_for',0.9)`, [own.userId, own.itemId, own.relatedItemId, own.memberId])).rejects.toMatchObject({ code: '23514' });
    await expect(database.query(`INSERT INTO links(user_id,from_item_id,relation,score)
      VALUES($1,$2,'report_for',0.9)`, [own.userId, own.itemId])).rejects.toMatchObject({ code: '23514' });
  });

  it('rejects cross-account item and member link targets, sources, and owner changes', async () => {
    const own = await graph();
    const other = await graph();
    for (const [owner, from, to] of [
      [own.userId, own.itemId, other.itemId], [own.userId, other.itemId, own.itemId],
      [other.userId, own.itemId, other.itemId],
    ]) {
      await expect(database.query(`INSERT INTO links(user_id,from_item_id,to_item_id,relation,score)
        VALUES($1,$2,$3,'duplicate_of',0.9)`, [owner, from, to])).rejects.toMatchObject({ code: '23514' });
    }
    await expect(database.query(`INSERT INTO links(user_id,from_item_id,to_member_id,relation,score)
      VALUES($1,$2,$3,'report_for',0.9)`, [own.userId, own.itemId, other.memberId])).rejects.toMatchObject({ code: '23514' });
    await expect(database.query(`INSERT INTO links(user_id,from_item_id,to_member_id,relation,score)
      VALUES($1,$2,$3,'report_for',0.9)`, [own.userId, other.itemId, own.memberId])).rejects.toMatchObject({ code: '23514' });
    for (const [column, value] of [['from_item_id', other.itemId], ['to_item_id', other.relatedItemId], ['user_id', other.userId]] as const) {
      await expect(database.query(`UPDATE links SET ${column}=$2 WHERE id=$1`, [own.itemLinkId, value])).rejects.toMatchObject({ code: '23514' });
    }
    await expect(database.query('UPDATE links SET to_member_id=$2 WHERE id=$1', [own.memberLinkId, other.memberId]))
      .rejects.toMatchObject({ code: '23514' });
  });

  it('removes a deleted member from floater arrays, clears assignments, and keeps surviving evidence', async () => {
    const own = await graph();
    const other = await graph();
    await database.query('DELETE FROM family_members WHERE id=$1', [own.memberId]);
    expect((await database.query(`SELECT member_id,covered_member_ids,user_id,item_id FROM extractions WHERE id=$1`, [own.extractionId])).rows)
      .toEqual([{ member_id: null, covered_member_ids: [own.secondMemberId], user_id: own.userId, item_id: own.itemId }]);
    expect((await database.query('SELECT member_id,evidence_item_ids FROM action_items WHERE id=$1', [own.actionId])).rows)
      .toEqual([{ member_id: null, evidence_item_ids: [own.itemId, own.relatedItemId] }]);
    expect((await database.query('SELECT id FROM links WHERE id=$1', [own.memberLinkId])).rows).toEqual([]);
    expect((await database.query('SELECT id FROM links WHERE id=$1', [own.itemLinkId])).rows).toEqual([{ id: own.itemLinkId }]);
    expect((await database.query('SELECT covered_member_ids FROM extractions WHERE id=$1', [other.extractionId])).rows)
      .toEqual([{ covered_member_ids: [other.memberId, other.secondMemberId] }]);
  });

  it('cascades all extracted data, corrections, links, translations, and chunks when the user is deleted', async () => {
    const removed = await graph();
    const survivor = await graph();
    await database.query('DELETE FROM users WHERE id=$1', [removed.userId]);
    const counts: Record<typeof TABLES[number], number> = {
      users: 1, family_members: 2, sources: 1, items: 2, extractions: 1, chunks: 1, links: 2, action_items: 1, notifications: 1,
    };
    for (const table of TABLES) {
      expect((await database.query<{ count: number }>(`SELECT count(*)::int AS count FROM public.${table}`)).rows[0]?.count, table).toBe(counts[table]);
    }
    expect((await database.query('SELECT id FROM users')).rows).toEqual([{ id: survivor.userId }]);
    expect((await database.query('SELECT manual_overrides,covered_member_ids FROM extractions')).rows).toEqual([{
      manual_overrides: { provider: 'Corrected synthetic insurer' }, covered_member_ids: [survivor.memberId, survivor.secondMemberId],
    }]);
    await database.query('DELETE FROM users WHERE id=$1', [survivor.userId]);
    for (const table of TABLES) expect((await database.query<{ count: number }>(`SELECT count(*)::int AS count FROM public.${table}`)).rows[0]?.count, table).toBe(0);
  });
});

describe('Phase 2 search indexes and browser database isolation', () => {
  it('removes model embeddings, retains indexed keyword search, and refreshes keywords after a correction', async () => {
    const owner = await user();
    const drive = await source(owner);
    const document = await item(owner, drive);
    await database.query(`INSERT INTO chunks(item_id,content,idx,origin)
      VALUES($1,'Renewal premium notice',0,'source'),($1,'Vehicle registration evidence',1,'extraction')`, [document]);
    const indexes = await database.query<{ name: string; method: string; valid: boolean }>(`
      SELECT c.relname AS name,a.amname AS method,i.indisvalid AS valid
      FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid JOIN pg_am a ON a.oid=c.relam
      WHERE c.relname IN('chunks_embedding_hnsw_idx','chunks_search_gin_idx') ORDER BY c.relname`);
    expect(indexes.rows).toEqual([
      { name: 'chunks_search_gin_idx', method: 'gin', valid: true },
    ]);
    expect((await database.query(`SELECT column_name FROM information_schema.columns
      WHERE table_schema='public' AND table_name='chunks' AND column_name IN('embedding','embedding_model')`)).rows).toEqual([]);
    expect((await database.query("SELECT idx FROM chunks WHERE search_vector @@ plainto_tsquery('simple',$1)", ['renewal premium'])).rows)
      .toEqual([{ idx: 0 }]);
    await database.query("UPDATE chunks SET content='User correction confirmed expiry',origin='correction' WHERE item_id=$1 AND idx=0", [document]);
    expect((await database.query("SELECT idx FROM chunks WHERE search_vector @@ plainto_tsquery('simple','renewal')")).rows).toEqual([]);
    expect((await database.query("SELECT idx,origin FROM chunks WHERE search_vector @@ plainto_tsquery('simple','confirmed expiry')")).rows)
      .toEqual([{ idx: 0, origin: 'correction' }]);
    await expect(database.query('INSERT INTO chunks(item_id,content,idx) VALUES($1,$2,2)', [document, 'x'.repeat(2001)]))
      .rejects.toMatchObject({ code: '23514' });
  });

  it('retains enabled RLS and denies browser roles, even following an accidental SELECT grant', async () => {
    await graph();
    const enabled = await database.query<{ relname: string; relrowsecurity: boolean }>(`
      SELECT c.relname,c.relrowsecurity FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='public' AND c.relname=ANY($1::text[])`, [TABLES]);
    expect(enabled.rows).toHaveLength(TABLES.length);
    expect(enabled.rows.every((table) => table.relrowsecurity)).toBe(true);
    const qualifiedTables = TABLES.map((table) => `public.${table}`).join(', ');
    for (const role of ['anon', 'authenticated'] as const) {
      try {
        await database.exec(`SET ROLE ${role}`);
        for (const table of TABLES) await expect(database.query(`SELECT * FROM public.${table}`)).rejects.toMatchObject({ code: '42501' });
      } finally { await database.exec('RESET ROLE'); }
      await database.exec(`GRANT SELECT ON ${qualifiedTables} TO ${role}`);
      try {
        await database.exec(`SET ROLE ${role}`);
        for (const table of TABLES) expect((await database.query(`SELECT * FROM public.${table}`)).rows, `${role}.${table}`).toEqual([]);
      } finally {
        await database.exec('RESET ROLE');
        await database.exec(`REVOKE SELECT ON ${qualifiedTables} FROM ${role}`);
      }
    }
  });
});
