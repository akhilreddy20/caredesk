import { EXPIRING_DOC_TYPES, extractionOutputSchema, findIndianDates, normalizeIndianDigits, parseIndianAmount, parseIndianDate, type ExtractionOutput } from '@caredesk/shared';
import { maskSensitiveText } from '../common/privacy';
import { currentDateLines, parseDocumentText } from './text-parser';

/** A reviewable empty record is preferable to invented information. */
export function emptyExtraction(): ExtractionOutput {
  return {
    doc_type: 'other', person_name: null, provider: null, reference_last4: null, amount: null,
    issue_date: null, expiry_date: null, due_date: null, coverage_start_date: null, covered_persons: [], vehicle_reg: null,
    summary: 'No readable document fields have been confirmed.', confidence: 0, evidence: [],
  };
}

/** Mask persistent identifiers independently of extraction strategy. */
export function redactExtraction(data: ExtractionOutput): ExtractionOutput {
  return {
    ...data,
    person_name: data.person_name ? maskSensitiveText(data.person_name) : null,
    provider: data.provider ? maskSensitiveText(data.provider) : null,
    covered_persons: data.covered_persons.map(maskSensitiveText),
    summary: maskSensitiveText(data.summary),
    evidence: data.evidence.map((entry) => ({
      ...entry,
      quote: maskSensitiveText(entry.quote).replace(
        /[\p{L}\p{N}][\p{L}\p{N}_/-]{4,}/gu,
        (token) => /reference|policy|aadhaar|pan|identity/i.test(entry.field) && /\p{N}/u.test(token)
          ? `••••${Array.from(token.replace(/[_/-]/g, '')).slice(-4).join('')}` : token,
      ),
    })),
  };
}

export function reviewExtraction(data: ExtractionOutput, extraReasons: string[] = []): { data: ExtractionOutput; reviewReasons: string[] } {
  const reasons = new Set(extraReasons);
  if (EXPIRING_DOC_TYPES.includes(data.doc_type) && !data.expiry_date) reasons.add('missing_expiry_date');
  if (data.issue_date && data.expiry_date && data.issue_date > data.expiry_date) reasons.add('date_order_conflict');
  if (data.coverage_start_date && data.expiry_date && data.coverage_start_date > data.expiry_date) reasons.add('date_order_conflict');
  if (reasons.size) data = { ...data, confidence: Math.min(data.confidence, 0.6) };
  if (data.confidence < 0.7) reasons.add('low_confidence');
  return { data: extractionOutputSchema.parse(redactExtraction(data)), reviewReasons: [...reasons] };
}

const normalizeQuote = (value: string) => normalizeIndianDigits(value).normalize('NFKC').replace(/\s+/gu, ' ').trim();
type DateField = 'issue_date' | 'expiry_date' | 'due_date' | 'coverage_start_date';
const DATE_ROLES: Record<DateField, RegExp> = {
  issue_date: /\b(?:issue\s+date|date\s+of\s+issue|issued(?:\s+on)?|report\s+date|receipt\s+date|date\s+of\s+registration)\b|जारी\s*(?:तिथि|तारीख)?|रिपोर्ट\s+की\s+तारीख|पंजीकरण\s+(?:तिथि|तारीख)/giu,
  expiry_date: /\b(?:expir(?:y|e|es|ation)(?:\s+date)?|valid\s+(?:until|upto|up\s+to|through|to|till)|(?:coverage|cover|policy|lease)\s+end(?:s|\s+date)?)\b|(?:समाप्ति|वैधता)\s+(?:तिथि|तारीख)|समाप्त\s+होग/giu,
  due_date: /\b(?:(?:payment|premium|bill)\s+due(?:\s+date)?|due\s+(?:date|on|by)|pay(?:ment)?\s+(?:by|before))\b|देय\s+(?:तिथि|तारीख)|भुगतान\s+की\s+अंतिम\s+(?:तिथि|तारीख)/giu,
  coverage_start_date: /\b(?:(?:coverage|cover|policy)\s+(?:start(?:s|\s+date)?|begin(?:s)?|commence(?:s)?)|risk\s+commencement(?:\s+date)?|valid\s+from|effective\s+(?:from|date))\b|(?:बीमा|कवरेज)\s+प्रारंभ\s+(?:तिथि|तारीख)/giu,
};

/** Associate a date with the nearest preceding role label, never a different date column. */
function dateRoleSupports(context: string, field: DateField, target: string): boolean {
  const labels = (Object.entries(DATE_ROLES) as [DateField, RegExp][]).flatMap(([role, pattern]) =>
    [...context.matchAll(new RegExp(pattern.source, pattern.flags))].map((match) => ({ role, start: match.index!, end: match.index! + match[0].length })));
  const dates = [...context.matchAll(/\d{4}-\d{2}-\d{2}|\d{1,2}[/.-]\d{1,2}[/.-]\d{4}|\d{1,2}(?:st|nd|rd|th)?[\s-]+[\p{L}\p{M}]+\.?,?[\s-]+\d{4}/giu)];
  return dates.some((date) => {
    if (parseIndianDate(date[0]) !== target) return false;
    const nearest = labels.filter((label) => label.end <= date.index!).sort((a, b) => b.start - a.start)[0];
    return nearest?.role === field;
  });
}

/** JSON validity alone is insufficient: every model quote must exist in this source. */
export function validateModelExtraction(value: unknown, source: string): ExtractionOutput {
  const data = extractionOutputSchema.parse(value);
  const normalized = normalizeQuote(source);
  if (data.evidence.some((entry) => !normalized.includes(normalizeQuote(entry.quote)))) {
    throw new Error('model_evidence_not_in_source');
  }
  if (data.doc_type !== 'other' && !data.evidence.some((entry) => entry.field === 'doc_type')) throw new Error('model_field_without_evidence');
  const explicit = parseDocumentText(source);
  if ((explicit.data.doc_type !== 'other' && data.doc_type !== explicit.data.doc_type) || explicit.reviewReasons.includes('ambiguous_doc_type')) {
    throw new Error('model_document_type_conflict');
  }
  for (const field of ['person_name', 'provider', 'reference_last4', 'amount', 'covered_persons', 'vehicle_reg'] as const) {
    const value = data[field];
    if (value !== null && (!Array.isArray(value) || value.length > 0) &&
      !data.evidence.some((entry) => entry.field === field || (field === 'amount' && entry.field === 'amount.value'))) {
      throw new Error('model_field_without_evidence');
    }
  }
  const fold = (value: string) => normalizeQuote(normalizeIndianDigits(value)).toLocaleLowerCase('en-IN');
  const wholePhrase = (quote: string, value: string) => {
    const escaped = fold(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])${escaped}(?![\\p{L}\\p{M}\\p{N}])`, 'u').test(fold(quote));
  };
  const evidenceFor = (field: ExtractionOutput['evidence'][number]['field']) => data.evidence.filter((entry) => entry.field === field);
  for (const field of ['person_name', 'provider'] as const) {
    if (data[field] && !evidenceFor(field).some((entry) => wholePhrase(entry.quote, data[field]!))) throw new Error('model_field_not_grounded');
  }
  if (data.covered_persons.some((name) => !evidenceFor('covered_persons').some((entry) => wholePhrase(entry.quote, name)))) throw new Error('model_field_not_grounded');
  const compact = (value: string) => fold(value).replace(/[^\p{L}\p{N}]/gu, '');
  for (const field of ['reference_last4', 'vehicle_reg'] as const) {
    if (data[field] && !evidenceFor(field).some((entry) => compact(entry.quote).includes(compact(data[field]!)))) throw new Error('model_field_not_grounded');
  }
  if (data.amount && !data.evidence.filter((entry) => entry.field === 'amount' || entry.field === 'amount.value').some((entry) => {
    if (/\b(?:sum\s+(?:insured|assured)|coverage\s+(?:amount|limit)|insured\s+amount|benefit\s+limit)\b|बीमित\s+राशि|बीमा\s+राशि/iu.test(entry.quote) ||
      !/\b(?:premium|amount\s+(?:received|paid|payable|due)|total\s+(?:payable|due)|bill\s+amount|monthly\s+rent|rent\s+amount|tax\s+paid)\b|प्रीमियम|देय\s+राशि|भुगतान\s+राशि|प्राप्त\s+राशि/iu.test(entry.quote)) return false;
    const amountText = entry.quote.includes(':') ? entry.quote.slice(entry.quote.indexOf(':') + 1) : entry.quote;
    const parsed = parseIndianAmount(amountText.trim().replace(/[.।]\s*$/u, ''));
    return parsed?.value === data.amount?.value && parsed?.currency === data.amount?.currency;
  })) throw new Error('model_amount_not_grounded');
  const lines = source.split(/\r?\n|[;|]/).map(normalizeQuote).filter(Boolean);
  const dateLines = currentDateLines(lines);
  const contexts = dateLines.flatMap((line, index) => findIndianDates(line).length === 0 && dateLines[index + 1]
    ? [line, `${line} ${dateLines[index + 1]}`] : [line]);
  const notCurrent = /\b(?:previous|historical|old|example|sample|specimen|illustrative|hypothetical|not\s+(?:the|applicable|valid|confirmed))\b|उदाहरण|पिछली|पुरानी/iu;
  for (const field of ['issue_date', 'expiry_date', 'due_date', 'coverage_start_date'] as const) {
    if (!data[field]) continue;
    const supports = evidenceFor(field);
    if (supports.some((entry) => {
      const quote = normalizeQuote(entry.quote);
      return notCurrent.test(quote) || lines.some((line) => line.includes(quote) && notCurrent.test(line));
    }) || lines.some((line) => /^(?:example|sample|specimen|illustration|उदाहरण|नमूना)\s*[:：-]?$/iu.test(line))) {
      throw new Error('model_historical_date');
    }
    if (!supports.some((entry) => contexts.some((context) => context.includes(normalizeQuote(entry.quote)) &&
      !notCurrent.test(context) && dateRoleSupports(context, field, data[field]!)))) {
      throw new Error('model_date_role_unproven');
    }
  }
  // Generated prose must not become a product-match signal or a searchable fact.
  // Only the rule parser's explicit Product/Plan label may contribute product
  // words; ordinary source prose or a model-labelled product quote is insufficient.
  const productEvidence = explicit.data.evidence.filter((entry) => entry.field === 'product_name');
  const typeLabel = data.doc_type.replaceAll('_', ' ');
  const summary = productEvidence.length
    ? typeLabel + explicit.data.summary.slice(explicit.data.doc_type.replaceAll('_', ' ').length)
    : `${typeLabel} document.`;
  return extractionOutputSchema.parse({
    ...data,
    summary,
    evidence: [...data.evidence.filter((entry) => entry.field !== 'summary' && entry.field !== 'product_name'), ...productEvidence],
  });
}
