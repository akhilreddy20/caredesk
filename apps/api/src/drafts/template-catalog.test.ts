import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { DraftContext } from '@caredesk/shared';
import { renderDraft } from './draft-templates';
import { draftLocaleSchema, TemplateCatalog, UnsupportedDraftLanguageError } from './template-catalog';

const localeDirectory = resolve(__dirname, 'i18n');
const directories: string[] = [];
const english = () => JSON.parse(readFileSync(join(localeDirectory, 'en.json'), 'utf8'));
function temporaryCatalog(): string {
  const directory = mkdtempSync(join(tmpdir(), 'caredesk-template-catalog-'));
  directories.push(directory);
  writeFileSync(join(directory, 'en.json'), JSON.stringify(english()));
  return directory;
}
afterEach(() => { for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true }); });

describe('local template catalogue', () => {
  it('loads both shipped languages and honestly marks native review pending', () => {
    const catalog = new TemplateCatalog(localeDirectory);
    expect(catalog.list()).toEqual([
      { code: 'en', name: 'English', nativeName: 'English', reviewStatus: 'draft' },
      { code: 'hi', name: 'Hindi', nativeName: 'हिन्दी', reviewStatus: 'draft' },
    ]);
    expect(catalog.get('hi').nativeReview.reviewer).toBeNull();
    expect(catalog.get('hi').nativeReview.reviewedAt).toBeNull();
  });

  it('discovers another language from one added file without changing the renderer', () => {
    const directory = temporaryCatalog();
    const added = { ...english(), code: 'te', name: 'Telugu', nativeName: 'తెలుగు', numberLocale: 'te-IN', unknown: 'తెలియదు' };
    added.templates.parent_message.blocks = [{ type: 'paragraph', parts: [{ text: 'నమస్తే {{holder}}.' }] }];
    writeFileSync(join(directory, 'te.json'), JSON.stringify(added));
    const catalog = new TemplateCatalog(directory);
    expect(catalog.has('te')).toBe(true);
    expect(catalog.list().map((entry) => entry.code)).toEqual(['en', 'te']);
    const context: DraftContext = { facts: { docType: 'other', holder: 'Akhil', provider: null, providerContact: null,
      policyLast4: null, expiryDate: null, dueDate: null, lastPremium: null, paymentAmount: null, vehicleLast4: null },
    sources: [], fieldSources: {}, warnings: [] };
    expect(renderDraft(context, 'parent_message', 'te', catalog).text).toBe('నమస్తే Akhil.');
  });

  it.each(['../hi', 'hi.json', '/tmp/hi', 'unknown-language'])('does not turn requested language %s into a file path', (language) => {
    const catalog = new TemplateCatalog(localeDirectory);
    expect(catalog.has(language)).toBe(false);
    expect(() => catalog.get(language)).toThrow(UnsupportedDraftLanguageError);
  });

  it('requires every document checklist, template kind, slot label and warning', () => {
    for (const [section, key] of [['checklists', 'motor_insurance'], ['templates', 'payment_note'],
      ['slotLabels', 'provider_contact'], ['warnings', 'conflicting_contact']]) {
      const locale = english();
      delete locale[section!][key!];
      expect(draftLocaleSchema.safeParse(locale).success).toBe(false);
    }
  });

  it.each(['Unknown {{invented}}', 'Invalid {{holder', '{{holder.constructor}}', '{{globalThis.fetch()}}'])
    ('rejects malformed or executable-looking template slots: %s', (text) => {
      const locale = english();
      locale.templates.renewal_email.blocks[0].text = text;
      expect(draftLocaleSchema.safeParse(locale).success).toBe(false);
    });

  it('rejects mismatched filenames and unavailable assets with safe errors', () => {
    const directory = temporaryCatalog();
    writeFileSync(join(directory, 'hi.json'), JSON.stringify(english()));
    expect(() => new TemplateCatalog(directory)).toThrow('language codes must match');
    expect(() => new TemplateCatalog(join(directory, 'missing'))).toThrow('Rebuild the API assets');
  });

  it('requires real review metadata before a file can claim native review', () => {
    const locale = english();
    locale.reviewStatus = 'native_reviewed';
    expect(draftLocaleSchema.safeParse(locale).success).toBe(false);
    locale.nativeReview = { reviewer: 'Named human reviewer', reviewedAt: '2026-02-29', notes: 'Reviewed all wording.' };
    expect(draftLocaleSchema.safeParse(locale).success).toBe(false);
    locale.nativeReview.reviewedAt = '2026-11-22';
    expect(draftLocaleSchema.safeParse(locale).success).toBe(true);
  });

  it('requires a single paragraph for parent messages', () => {
    const locale = english();
    locale.templates.parent_message.blocks.push({ type: 'text', text: 'Extra details.' });
    expect(draftLocaleSchema.safeParse(locale).success).toBe(false);
  });

  it('requires a one-line email subject', () => {
    const locale = english();
    locale.templates.renewal_email.subject = 'Renewal enquiry\nExtra header';
    expect(draftLocaleSchema.safeParse(locale).success).toBe(false);
  });

  it('changes the template version when authored wording changes', () => {
    const directory = temporaryCatalog();
    const before = new TemplateCatalog(directory).get('en').templateVersion;
    const changed = english();
    changed.templates.renewal_email.blocks[0].text = 'Hello there,';
    writeFileSync(join(directory, 'en.json'), JSON.stringify(changed));
    expect(new TemplateCatalog(directory).get('en').templateVersion).not.toBe(before);
  });

  it('rejects an oversized or malformed locale without exposing its contents', () => {
    const directory = temporaryCatalog();
    writeFileSync(join(directory, 'hi.json'), 'private invalid content');
    expect(() => new TemplateCatalog(directory)).toThrow('hi.json contains invalid JSON');
    writeFileSync(join(directory, 'hi.json'), 'x'.repeat(262145));
    expect(() => new TemplateCatalog(directory)).toThrow('exceeds the size limit');
  });
});
