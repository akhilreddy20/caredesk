import { dateOnlySchema, formatIndianDate, type DraftContext, type DraftFacts, type DraftKind,
  type DraftLanguage, type DraftMoney, type DraftSlot, type DraftTemplateLanguage, type DraftWarningCode } from '@caredesk/shared';
import { maskSensitiveText } from '../common/privacy';
import { getDraftTemplateCatalog, type LoadedDraftLocale, type TemplateBlock, type TemplateCatalog } from './template-catalog';

export { DRAFT_KINDS, type DraftKind, type DraftLanguage } from '@caredesk/shared';
export { getDraftTemplateCatalog, listDraftLanguages, UnsupportedDraftLanguageError } from './template-catalog';

export interface TemplateDraft {
  kind: DraftKind; language: DraftLanguage; subject: string | null; text: string;
  recipient: string | null; missingFields: string[]; protectedValues: string[];
  warnings: string[]; templateVersion: string;
  languageReviewStatus: DraftTemplateLanguage['reviewStatus'];
}

type Slots = Record<DraftSlot, string | null>;
const CONFLICT_SLOT: Partial<Record<DraftWarningCode, DraftSlot>> = {
  conflicting_holder: 'holder', conflicting_provider: 'provider', conflicting_reference: 'reference_last4',
  conflicting_expiry_date: 'expiry_date', conflicting_due_date: 'due_date',
  conflicting_payment_amount: 'payment_amount', conflicting_last_premium: 'last_premium', conflicting_contact: 'provider_contact',
};

function cleanText(value: string | null, limit: number): string | null {
  if (!value) return null;
  const normalized = maskSensitiveText(value.normalize('NFC'))
    .replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, ' ')
    .replace(/\s+/g, ' ').trim();
  return normalized ? normalized.slice(0, limit) : null;
}

function suffix(value: string | null): string | null {
  const compact = value?.replace(/[^\p{L}\p{N}]/gu, '') ?? '';
  return compact ? `••••${Array.from(compact).slice(-4).join('')}` : null;
}

function date(value: string | null): string | null {
  return dateOnlySchema.safeParse(value).success ? formatIndianDate(value) : null;
}

function money(value: DraftMoney | null, locale: string): string | null {
  if (!value || !Number.isFinite(value.value) || value.value < 0 || !/^[A-Z]{3}$/.test(value.currency)) return null;
  return new Intl.NumberFormat(locale, { style: 'currency', currency: value.currency, maximumFractionDigits: 2 }).format(value.value);
}

function contact(value: string | null): string | null {
  if (!value || value.length > 254 || /[\s\u0000-\u001f\u007f]/.test(value)) return null;
  return /^(?!\.)(?![^@]*\.\.)[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}(?<!\.)@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}$/.test(value)
    ? value : null;
}

function makeSlots(facts: DraftFacts, locale: LoadedDraftLocale): Slots {
  return {
    doc_type: locale.documentLabels[facts.docType] ?? locale.documentLabels.other,
    holder: cleanText(facts.holder, 120), provider: cleanText(facts.provider, 160),
    provider_contact: contact(facts.providerContact), reference_last4: suffix(facts.policyLast4),
    expiry_date: date(facts.expiryDate), due_date: date(facts.dueDate),
    last_premium: money(facts.lastPremium, locale.numberLocale),
    payment_amount: money(facts.paymentAmount, locale.numberLocale), vehicle_last4: suffix(facts.vehicleLast4),
  };
}

function include(condition: { slot: DraftSlot; present: boolean } | undefined, slots: Slots): boolean {
  return !condition || (slots[condition.slot] !== null) === condition.present;
}

/** Single-pass substitution: facts cannot become template instructions. */
function fill(text: string, slots: Slots, unknown: string): string {
  return text.replace(/\{\{\s*([a-z][a-z0-9_]*)\s*\}\}/g, (_match, key: DraftSlot) => slots[key] ?? unknown);
}

function renderBlock(block: TemplateBlock, context: DraftContext, locale: LoadedDraftLocale, slots: Slots): string | null {
  if (block.type === 'text') return include(block.when, slots) ? fill(block.text, slots, locale.unknown) : null;
  if (block.type === 'paragraph') return block.parts.filter((part) => include(part.when, slots))
    .map((part) => fill(part.text, slots, locale.unknown)).join('').replace(/\s+/g, ' ').trim();
  if (block.type === 'details') return block.slots
    .filter((slot) => slots[slot] !== null || !block.omitIfMissing.includes(slot))
    .map((slot) => `${locale.slotLabels[slot]}: ${slots[slot] ?? locale.unknown}`).join('\n');
  const checklist = locale.checklists[context.facts.docType] ?? locale.checklists.other;
  return `${fill(block.heading, slots, locale.unknown)}\n${checklist.map((line) => `• ${fill(line, slots, locale.unknown)}`).join('\n')}`;
}

/** Wording comes from local files. Facts must already be resolved from source records. */
export function renderDraft(context: DraftContext, kind: DraftKind, language: DraftLanguage,
  catalog: TemplateCatalog = getDraftTemplateCatalog()): TemplateDraft {
  const locale = catalog.get(language);
  const template = locale.templates[kind];
  if (!template) throw new Error('Choose a supported draft kind.');
  const slots = makeSlots(context.facts, locale);
  for (const warning of context.warnings) {
    const slot = CONFLICT_SLOT[warning];
    if (slot) slots[slot] = null;
  }
  const text = template.blocks.map((block) => renderBlock(block, context, locale, slots)).filter(Boolean).join('\n\n');
  return {
    kind, language, subject: template.subject ? fill(template.subject, slots, locale.unknown) : null,
    text, recipient: kind === 'renewal_email' ? slots.provider_contact : null,
    missingFields: template.requiredSlots.filter((slot) => slots[slot] === null),
    protectedValues: [...new Set(Object.values(slots).filter((value): value is string => value !== null))],
    warnings: [...new Set(context.warnings)].map((code) => locale.warnings[code]),
    templateVersion: locale.templateVersion, languageReviewStatus: locale.reviewStatus,
  };
}

/** Retained utility for legacy callers; no wording-polish implementation exists. */
export function unchangedLiteralFacts(before: string, after: string): boolean {
  const tokens = (text: string) => (text.match(/(?:https?:\/\/|www\.)\S+|[\w.+-]+@[\w.-]+|[\p{Nd}]+(?:[.,/:-][\p{Nd}]+)*/gu) ?? []).sort();
  return JSON.stringify(tokens(before)) === JSON.stringify(tokens(after));
}
