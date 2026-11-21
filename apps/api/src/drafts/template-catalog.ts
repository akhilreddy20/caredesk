import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { DRAFT_KINDS, DRAFT_SLOTS, DRAFT_WARNING_CODES, DOC_TYPES, dateOnlySchema,
  type DraftTemplateLanguage } from '@caredesk/shared';
import { z } from 'zod';

const LANGUAGE_CODE = /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/;
const slotSchema = z.enum(DRAFT_SLOTS);
const textSchema = z.string().min(1).max(1500).refine((text) => {
  const remainder = text.replace(/\{\{\s*([a-z][a-z0-9_]*)\s*\}\}/g, (_match, slot: string) =>
    (DRAFT_SLOTS as readonly string[]).includes(slot) ? '' : '{{invalid}}');
  return !remainder.includes('{{') && !remainder.includes('}}');
}, 'Template text contains an unknown or malformed slot.');
const conditionSchema = z.object({ slot: slotSchema, present: z.boolean() }).strict();
const fragmentSchema = z.object({ text: textSchema, when: conditionSchema.optional() }).strict();
const blockSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('text'), text: textSchema, when: conditionSchema.optional() }).strict(),
  z.object({ type: z.literal('paragraph'), parts: z.array(fragmentSchema).min(1).max(20) }).strict(),
  z.object({ type: z.literal('details'), slots: z.array(slotSchema).min(1).max(DRAFT_SLOTS.length),
    omitIfMissing: z.array(slotSchema).max(DRAFT_SLOTS.length).default([]) }).strict(),
  z.object({ type: z.literal('checklist'), heading: textSchema }).strict(),
]);
const templateSchema = z.object({
  subject: textSchema.refine((value) => !/[\r\n]/.test(value), 'A draft subject must be one line.').nullable(),
  requiredSlots: z.array(slotSchema).max(DRAFT_SLOTS.length),
  blocks: z.array(blockSchema).min(1).max(12),
}).strict();

/** Fixed local grammar: no expressions, arbitrary property access or executable template code. */
export const draftLocaleSchema = z.object({
  schemaVersion: z.literal(1), code: z.string().regex(LANGUAGE_CODE).max(32),
  name: z.string().trim().min(1).max(80), nativeName: z.string().trim().min(1).max(80),
  numberLocale: z.string().min(2).max(80).refine((value) => {
    try { return Intl.getCanonicalLocales(value).length === 1; } catch { return false; }
  }, 'Use a valid locale for number formatting.'),
  reviewStatus: z.enum(['draft', 'native_reviewed']),
  nativeReview: z.object({ reviewer: z.string().trim().min(1).max(120).nullable(),
    reviewedAt: dateOnlySchema.nullable(),
    notes: z.string().trim().min(1).max(600) }).strict(),
  unknown: z.string().trim().min(1).max(80),
  documentLabels: z.record(z.enum(DOC_TYPES), z.string().trim().min(1).max(100)),
  slotLabels: z.record(slotSchema, z.string().trim().min(1).max(120)),
  warnings: z.record(z.enum(DRAFT_WARNING_CODES), z.string().trim().min(1).max(400)),
  templates: z.record(z.enum(DRAFT_KINDS), templateSchema),
  checklists: z.record(z.enum(DOC_TYPES), z.array(textSchema).min(2).max(12)),
}).strict().superRefine((locale, context) => {
  if (locale.reviewStatus === 'native_reviewed' && (!locale.nativeReview.reviewer || !locale.nativeReview.reviewedAt)) {
    context.addIssue({ code: 'custom', path: ['nativeReview'], message: 'Native review requires an actual reviewer and review date.' });
  }
  for (const [kind, template] of Object.entries(locale.templates)) {
    if ((kind === 'renewal_email') !== (template.subject !== null)) {
      context.addIssue({ code: 'custom', path: ['templates', kind, 'subject'], message: 'Only renewal_email has a subject.' });
    }
    if (new Set(template.requiredSlots).size !== template.requiredSlots.length) {
      context.addIssue({ code: 'custom', path: ['templates', kind, 'requiredSlots'], message: 'Required slots must be unique.' });
    }
  }
  const parent = locale.templates.parent_message;
  if (parent.blocks.length !== 1 || parent.blocks[0]?.type !== 'paragraph'
    || parent.blocks[0].parts.some((part) => /[\r\n]/.test(part.text))) {
    context.addIssue({ code: 'custom', path: ['templates', 'parent_message'], message: 'The parent message must be one paragraph.' });
  }
});

export type DraftLocale = z.infer<typeof draftLocaleSchema>;
export type TemplateBlock = DraftLocale['templates']['checklist']['blocks'][number];
export type LoadedDraftLocale = DraftLocale & { templateVersion: string };

export class UnsupportedDraftLanguageError extends Error {
  constructor() { super('Choose a supported draft language.'); }
}

export class TemplateCatalog {
  private readonly locales = new Map<string, LoadedDraftLocale>();

  constructor(directory = resolve(__dirname, 'i18n')) {
    let files;
    try { files = readdirSync(directory, { withFileTypes: true }); }
    catch { throw new Error('Draft template language files are missing. Rebuild the API assets.'); }
    for (const entry of files.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
      const filename = entry.name;
      const code = basename(filename, '.json');
      if (!LANGUAGE_CODE.test(code)) throw new Error('Draft template filenames must be language codes.');
      const path = join(directory, filename);
      if (statSync(path).size > 262144) throw new Error(`Draft template ${filename} exceeds the size limit.`);
      let parsed: unknown;
      const bytes = readFileSync(path);
      try { parsed = JSON.parse(bytes.toString('utf8')); }
      catch { throw new Error(`Draft template ${filename} contains invalid JSON.`); }
      const validation = draftLocaleSchema.safeParse(parsed);
      if (!validation.success) {
        const issues = validation.error.issues.map((issue) => issue.path.join('.')).join(', ');
        throw new Error(`Draft template ${filename} has invalid fields: ${issues}.`);
      }
      if (validation.data.code !== code || this.locales.has(code)) throw new Error('Draft template language codes must match unique filenames.');
      this.locales.set(code, { ...validation.data, templateVersion: createHash('sha256').update(bytes).digest('hex') });
    }
    if (!this.locales.has('en')) throw new Error('The English fallback draft template file is missing.');
  }

  list(): DraftTemplateLanguage[] {
    return [...this.locales.values()].map(({ code, name, nativeName, reviewStatus }) => ({ code, name, nativeName, reviewStatus }));
  }

  has(language: string): boolean { return this.locales.has(language); }

  get(language: string): LoadedDraftLocale {
    const locale = this.locales.get(language);
    if (!locale) throw new UnsupportedDraftLanguageError();
    return locale;
  }
}

let catalog: TemplateCatalog | undefined;
export function getDraftTemplateCatalog(): TemplateCatalog { return catalog ??= new TemplateCatalog(); }
export function listDraftLanguages(): DraftTemplateLanguage[] { return getDraftTemplateCatalog().list(); }
