import { findIndianDates, normalizeIndianDigits, parseIndianAmount,
  type CorrectionLearningHint, type ExtractionOutput, type LearnedFieldRule, type LearnableField } from '@caredesk/shared';
import { redactSensitiveText } from '../common/privacy';

export interface SourceLine { page: number | null; line: number; text: string }
export interface RuleScope { provider?: string | null; sender?: string | null; locations?: SourceLine[] }
export interface RuleApplication {
  patch: Partial<ExtractionOutput>;
  evidence: ExtractionOutput['evidence'];
  appliedRuleIds: string[];
  reviewReasons: string[];
  /** Transient full identifiers for conflict checks. Never persist or log this map. */
  identities?: Partial<Record<LearnableField, string>>;
}
export interface LearnedRuleDraft {
  scopeType: 'provider' | 'sender'; scopeKey: string; field: LearnableField;
  label: string; page: number | null; line: number | null;
}
const DATE_FIELDS = new Set<LearnableField>(['issue_date', 'coverage_start_date', 'expiry_date', 'due_date']);
const UNSAFE_CONTEXT = /\b(?:previous|old|example|illustration|cancelled|canceled|superseded|not\s+(?:valid|payable))\b|पिछल[ाीे]|पुरान[ाीे]|उदाहरण|रद्द/iu;
const normalize = (value: string) => value.normalize('NFKC').toLocaleLowerCase('en-IN').replace(/\s+/gu, ' ').trim();
export function normalizeProvider(value: string | null | undefined): string | null {
  if (!value?.trim() || value.length > 160 || /[@\r\n\u0000-\u001f]/u.test(value)) return null;
  if (redactSensitiveText(value) !== value) return null;
  return normalize(value).replace(/[\p{P}\p{S}]+/gu, ' ').replace(/\s+/gu, ' ').trim() || null;
}
export function senderDomain(value: string | null | undefined): string | null {
  if (!value || /[\r\n,;]/u.test(value)) return null;
  const match = /^(?:[^<>]*<)?[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@([A-Z0-9](?:[A-Z0-9.-]*[A-Z0-9])?)>?$/i.exec(value.trim());
  if (!match || (value.includes('<') !== value.includes('>'))) return null;
  const domain = match[1]!.toLowerCase();
  return domain.includes('.') && !domain.includes('..') ? domain : null;
}
export function ruleScope(input: RuleScope): Pick<LearnedRuleDraft, 'scopeType' | 'scopeKey'> | null {
  const provider = normalizeProvider(input.provider);
  if (provider) return { scopeType: 'provider', scopeKey: provider };
  const sender = senderDomain(input.sender);
  return sender ? { scopeType: 'sender', scopeKey: sender } : null;
}
export function normalizeRuleLabel(value: string): string { return normalize(value).replace(/[\s:：=]+$/u, ''); }

/** All comparison happens on transient full candidates before any identifier truncation. */
function parseCandidate(field: LearnableField, raw: string): { value: unknown; identity: string } | null {
  const text = normalizeIndianDigits(raw).normalize('NFKC').trim().replace(/^[\s:：=#-]+/u, '').replace(/[;|]+$/u, '').trim();
  if (!text || UNSAFE_CONTEXT.test(text)) return null;
  if (DATE_FIELDS.has(field)) {
    const dates = findIndianDates(text);
    return dates.length === 1 ? { value: dates[0], identity: dates[0]! } : null;
  }
  if (field === 'amount') {
    const amount = parseIndianAmount(text.replace(/[.;]\s*$/u, ''));
    return amount ? { value: amount, identity: JSON.stringify(amount) } : null;
  }
  if (field === 'reference_last4') {
    if (!/^(?:[•*Xx]{2,}\s*)?[\p{L}\p{N}][\p{L}\p{N}\s/_-]{0,99}$/u.test(text)) return null;
    const compact = text.replace(/[^\p{L}\p{N}]/gu, '').toUpperCase();
    if (!/\p{N}/u.test(compact) || compact.length < 4 || findIndianDates(text).length) return null;
    return { value: Array.from(compact).slice(-4).join(''), identity: compact };
  }
  if (field === 'vehicle_reg') {
    const compact = text.toUpperCase().replace(/[ -]/gu, '');
    if (!/^(?:[A-Z]{2}\d{1,2}[A-Z]{1,3}\d{4}|\d{2}BH\d{4}[A-Z]{1,2})$/u.test(compact)) return null;
    return { value: compact, identity: compact };
  }
  if (field === 'person_name') {
    if (text.length > 120 || !/^[\p{L}\p{M}][\p{L}\p{M} .'-]*$/u.test(text)) return null;
    return { value: text, identity: normalize(text) };
  }
  return null;
}

function currentLines(text: string, locations?: SourceLine[]): SourceLine[] {
  if (locations?.length) return locations;
  return text.replace(/\r\n?/gu, '\n').split('\n').map((line, index) => ({ page: null, line: index + 1, text: line }));
}
function candidatesFor(text: string, rule: Pick<LearnedRuleDraft, 'field' | 'label' | 'page' | 'line'>, locations?: SourceLine[]) {
  const result: { value: unknown; identity: string; source: SourceLine; quote: string }[] = [];
  let invalid = false;
  const lines = currentLines(text, locations);
  const wanted = normalizeRuleLabel(rule.label);
  let historical = false;
  for (const source of lines) {
    // A learned label must start the physical line. A substring such as "Name"
    // inside "Nominee name" cannot select the wrong person's value.
    const canonical = source.text.normalize('NFKC').replace(/\s+/gu, ' ').trim();
    const normalized = normalize(canonical);
    if (/^(?:(?:previous|old|expired|cancelled|canceled)\s+(?:policy|cover)(?:\s+(?:details|schedule))?|(?:पिछली|पुरानी)\s+पॉलिसी)\s*:?[\s]*$/iu.test(normalized)) {
      historical = true;
    } else if (/^(?:(?:current|new|renewed|renewal)\s+(?:policy|cover)(?:\s+(?:details|schedule))?|(?:वर्तमान|नई)\s+पॉलिसी)\s*:?[\s]*$/iu.test(normalized)) {
      historical = false;
    }
    if (historical) continue;
    if (!normalized.startsWith(wanted)) continue;
    const boundary = normalized.slice(wanted.length, wanted.length + 1);
    if (boundary && !/[\s:：=#-]/u.test(boundary)) continue;
    if (UNSAFE_CONTEXT.test(normalized.slice(0, wanted.length))) continue;
    const raw = canonical.slice(wanted.length).replace(/^[\s:：=#-]+/u, '');
    const candidate = parseCandidate(rule.field, raw);
    if (!candidate) { invalid = true; continue; }
    result.push({ ...candidate, source, quote: source.text.trim() });
  }
  return { candidates: result, invalid };
}

export function learnRuleFromCorrection(input: RuleScope & {
  text: string; hint: CorrectionLearningHint; correctedValue: unknown;
}): LearnedRuleDraft | null {
  const scope = ruleScope(input);
  if (!scope || !normalizeRuleLabel(input.hint.label) || UNSAFE_CONTEXT.test(input.hint.label)) return null;
  const scanned = candidatesFor(input.text, { ...input.hint, page: null, line: null }, input.locations);
  if (scanned.invalid) return null;
  const matches = scanned.candidates;
  const identities = new Set(matches.map((entry) => entry.identity));
  if (identities.size !== 1) return null;
  const matched = matches.find((entry) => JSON.stringify(entry.value) === JSON.stringify(input.correctedValue));
  if (!matched) return null;
  // Coordinates are corroborated metadata, never an instruction to select an
  // unrelated value at the same position on another document.
  const located = input.locations?.length && matches.find((entry) =>
    (input.hint.page == null || entry.source.page === input.hint.page)
    && (input.hint.line == null || entry.source.line === input.hint.line));
  if (input.locations?.length && (input.hint.page != null || input.hint.line != null) && !located) return null;
  const position = located || matched;
  return { ...scope, field: input.hint.field, label: input.hint.label.trim(),
    page: input.locations?.length ? position.source.page : null,
    line: input.locations?.length ? position.source.line : null };
}

export function applyLearnedRules(text: string, rules: readonly LearnedFieldRule[], input: RuleScope = {}): RuleApplication {
  const result: RuleApplication = { patch: {}, evidence: [], appliedRuleIds: [], reviewReasons: [], identities: {} };
  const provider = normalizeProvider(input.provider);
  const sender = senderDomain(input.sender);
  const fieldMatches = new Map<LearnableField, { id: string; value: unknown; identity: string; source: SourceLine; quote: string }[]>();
  for (const rule of rules) {
    if (rule.supportCount < 1 || (rule.scopeType === 'provider' ? rule.scopeKey !== provider : rule.scopeKey !== sender)) continue;
    const scanned = candidatesFor(text, rule, input.locations);
    if (scanned.invalid) result.reviewReasons.push(`learned_rule_unreadable_${rule.field}`);
    const candidates = scanned.candidates;
    if (!candidates.length) continue;
    const group = fieldMatches.get(rule.field) ?? [];
    group.push(...candidates.map((candidate) => ({ ...candidate, id: rule.id })));
    fieldMatches.set(rule.field, group);
  }
  for (const [field, matches] of fieldMatches) {
    if (new Set(matches.map((entry) => entry.identity)).size !== 1) {
      result.reviewReasons.push(`learned_rule_conflict_${field}`);
      continue;
    }
    const first = matches[0]!;
    Object.assign(result.patch, { [field]: first.value });
    result.identities![field] = first.identity;
    const quote = field === 'reference_last4'
      ? `${rules.find((rule) => rule.id === first.id)?.label ?? 'Reference'}: ••••${String(first.value)}`
      : redactSensitiveText(first.quote).slice(0, 500);
    result.evidence.push({ field, quote,
      page: first.source.page, line: first.source.line });
    result.appliedRuleIds.push(...matches.map((entry) => entry.id));
  }
  result.appliedRuleIds = [...new Set(result.appliedRuleIds)];
  return result;
}
