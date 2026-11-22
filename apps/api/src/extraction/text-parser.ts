import { findIndianDates, normalizeIndianDigits, parseIndianAmount, parseIndianDate, type ExtractionOutput, type LearnedFieldRule } from '@caredesk/shared';
import { classifyDocument } from './classifier';
import { identifyProvider, normalizeProvider, profileAnchor, type ProfileField } from './provider-profiles';
import { applyLearnedRules } from '../corrections/rule-engine';

export interface SourceLocation { page: number | null; line: number; text: string; ocrConfidence?: number }
export interface ParseOptions { sender?: string; locations?: SourceLocation[]; learnedRules?: readonly LearnedFieldRule[]; classificationThreshold?: number; providerProfiles?: boolean }

type Field = ExtractionOutput['evidence'][number]['field'];
type DocType = ExtractionOutput['doc_type'];
interface Labelled { value: string; quote: string }
interface Candidate<T> { value: T; quote: string }

const ABSENT = /^(?:n\/?a|none|nil|unknown|not\s+(?:stated|available|applicable|provided)|absent|unreadable|अज्ञात|उपलब्ध\s+नहीं|[-–—])\.?$/iu;
const PERSONAL_NAME = /^[\p{L}\p{M}][\p{L}\p{M}\s.'’\-]{0,119}$/u;

function cleanValue(value: string): string { return value.replace(/\s+/gu, ' ').trim(); }

/** A historical section heading scopes the following date labels until an explicit current section. */
export function currentDateLines(lines: readonly string[]): string[] {
  const result: string[] = [];
  let historical = false;
  for (const line of lines) {
    if (/^(?:(?:previous|old|earlier|expired|historical|prior|past)(?:\s+(?:policy|coverage|cover|period|record|insurance|details)){1,4}|(?:पिछली|पुरानी)\s+(?:पॉलिसी|बीमा)(?:\s+जानकारी)?)\s*[:：-]?$/iu.test(line)) {
      historical = true; continue;
    }
    if (/^(?:(?:current|new|renewed|latest)(?:\s+(?:policy|coverage|cover|period|record|insurance|details)){1,4}|(?:वर्तमान|नई)\s+(?:पॉलिसी|बीमा)(?:\s+जानकारी)?)\s*[:：-]?$/iu.test(line) ||
      /^(?:current|new)\s+(?:policy\s+)?(?:expiry|issue|coverage|valid|payment|due)\b/iu.test(line)) historical = false;
    if (!historical) result.push(line);
  }
  return result;
}

/** Only explicit labels are read. Email Date/From headers are never issue/person fields. */
function labelled(lines: string[], pattern: RegExp): Labelled[] {
  const found: Labelled[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!;
    const match = pattern.exec(line);
    if (!match) continue;
    let value = cleanValue(line.slice(match.index + match[0].length));
    let quote = line.slice(match.index);
    // Supports PDF layouts with a label on one line and its value on the next.
    if (!value && lines[index + 1] && !/[:：]/u.test(lines[index + 1]!)) {
      value = cleanValue(lines[index + 1]!);
      quote += `\n${lines[index + 1]}`;
    }
    if (value && !ABSENT.test(value)) found.push({ value, quote });
  }
  return found;
}


export function parseDocumentText(text: string, options: ParseOptions = {}): { data: ExtractionOutput; reviewReasons: string[] } {
  const lines = text.split(/\r?\n|[;|]/u).map((line) => line.trim()).filter(Boolean);
  const reasons = new Set<string>();
  const evidence: ExtractionOutput['evidence'] = [];
  const classified = classifyDocument(text, options.sender, options.classificationThreshold ?? 0.7, { providerProfiles: options.providerProfiles });
  classified.reasons.forEach((reason) => reasons.add(reason));
  const profile = options.providerProfiles === false ? null : identifyProvider(text, options.sender).profile;
  const strengths: number[] = [];
  const valuesFor = (field: ProfileField, pattern: RegExp): Labelled[] => {
    const custom = profileAnchor(profile, field);
    const preferred = custom ? labelled(lines, custom) : [];
    const generic = labelled(lines, pattern);
    return [...new Map([...preferred, ...generic].map((entry) => [entry.quote, entry])).values()];
  };
  if (classified.quote) evidence.push({ field: 'doc_type', quote: classified.quote.slice(0, 500) });

  function choose<T>(field: Field, values: Labelled[], parse: (value: string) => T | null): T | null {
    const candidates: Candidate<T>[] = [];
    let unsupported = false;
    for (const candidate of values) {
      const value = parse(candidate.value);
      if (value === null) { unsupported = true; continue; }
      candidates.push({ value, quote: candidate.quote });
    }
    if (unsupported) reasons.add(`unparsed_${field}`);
    const distinct = new Map(candidates.map((candidate) => [JSON.stringify(candidate.value), candidate]));
    if (distinct.size > 1) { reasons.add(`ambiguous_${field}`); return null; }
    // An unparseable second value could contradict the first; do not silently choose one.
    if (unsupported) return null;
    const first = distinct.values().next().value as Candidate<T> | undefined;
    if (!first) return null;
    evidence.push({ field, quote: first.quote.slice(0, 500) });
    strengths.push(1);
    return first.value;
  }

  const validName = (value: string): string | null => PERSONAL_NAME.test(value) && !ABSENT.test(value) ? value : null;
  const named = valuesFor('person_name', /^(?:insured\s+(?:person|name)|policy\s*holder(?:\s+name)?|patient(?:\s+name)?|registered\s+owner|owner(?:'s)?\s+name|tenant(?:\s+name)?|consumer(?:\s+name)?|customer(?:\s+name)?|name|मरी[ज़ज]+\s+का\s+नाम|रोगी\s+का\s+नाम|बीमित(?:\s+व्यक्ति)?(?:\s+का\s+नाम)?|पॉलिसीधारक(?:\s+का\s+नाम)?|मालिक\s+का\s+नाम|नाम)\s*[:：]\s*/iu);
  if (!named.length && classified.type === 'renewal_notice') {
    for (const line of lines) {
      const greeting = /^(?:dear|प्रिय)\s+(.+?),\s*$/iu.exec(line);
      if (greeting) named.push({ value: greeting[1]!, quote: line });
    }
  }
  // Preserve names in their source script; assignment already supports aliases/transliteration.
  const person_name = choose('person_name', named, validName);

  const providerLabels = valuesFor('provider', /^(?:provider|insurer|insurance\s+company|laboratory|lab\s+name|issued\s+by|प्रदाता|बीमा\s+कंपनी|प्रयोगशाला)\s*[:：]\s*/iu);
  if (!providerLabels.length) {
    for (const line of lines) {
      if (profile?.names.some((name) => normalizeProvider(name) === normalizeProvider(line)) ||
        /^(?:Star Health(?: and Allied Insurance)?|HDFC ERGO|ICICI Lombard|Bajaj Allianz|SBI Life|LIC|Life Insurance Corporation of India|Transport Department[\p{L}\p{M} ]*|[\p{L}\p{M} ]{2,100} Labs)$/iu.test(line)) {
        providerLabels.push({ value: line, quote: line });
      }
    }
  }
  if (!providerLabels.length && profile && options.sender) {
    const senderQuote = lines.find((line) => /^From\s*:/iu.test(line) && line.includes(options.sender!));
    if (senderQuote) providerLabels.push({ value: profile.name, quote: senderQuote });
  }
  const provider = choose('provider', providerLabels, (value) => value.length <= 160 ? value : null);
  const referenceLabels = classified.type === 'identity'
    ? valuesFor('reference_last4', /^(?:aadhaar(?:\s+(?:number|no\.?))?|pan(?:\s+(?:number|no\.?))?|आधार(?:\s+(?:संख्या|नंबर))?|पैन(?:\s+(?:संख्या|नंबर))?)\s*[:：#]\s*/iu)
    : valuesFor('reference_last4', /^(?:licen[cs]e\s+(?:number|no\.?)|driving\s+licen[cs]e\s+(?:number|no\.?)|dl\s+(?:number|no\.?)|account\s+(?:number|no\.?)|policy\s+(?:number|no\.?|reference)|पॉलिसी\s+(?:संख्या|नंबर)|बीमा\s+(?:संख्या|नंबर))\s*[:：#]\s*/iu);
  const fullReference = choose('reference_last4', referenceLabels, (value) => {
    const compact = normalizeIndianDigits(value).replace(/^[•*]+\s*/u, '').replace(/[\s_/\p{Pd}]/gu, '');
    return /^[\p{L}\p{N}]{4,100}$/u.test(compact) && /\p{N}/u.test(compact) ? compact : null;
  });
  const reference_last4 = fullReference ? Array.from(fullReference).slice(-4).join('') : null;

  const covered = valuesFor('covered_persons', /^(?:covered\s+(?:persons|members)|insured\s+members|बीमित\s+सदस्य|कवर\s+किए\s+गए\s+व्यक्ति)\s*[:：]\s*/iu);
  const covered_persons = choose('covered_persons', covered, (value) => {
    const people = value.split(/,|\s+and\s+|\s+और\s+|\s*&\s*/iu).map(cleanValue).filter(Boolean);
    return people.length && people.length <= 30 && people.every((person) => validName(person)) ? [...new Set(people)] : null;
  }) ?? [];

  const vehicle_reg = choose('vehicle_reg', valuesFor('vehicle_reg', /^(?:vehicle\s+(?:registration(?:\s+(?:number|no\.?))?|reg\.?\s*(?:no\.?)?)|registration\s+(?:number|no\.?)|वाहन\s+(?:पंजीकरण|नंबर)|पंजीकरण\s+(?:संख्या|नंबर))\s*[:：]\s*/iu), (value) => {
    const compact = normalizeIndianDigits(value).replace(/[\s-]/gu, '').toUpperCase();
    return /^(?:[A-Z]{2}\d{1,2}[A-Z]{1,3}\d{1,4}|\d{2}BH\d{4}[A-Z]{1,2})$/u.test(compact) ? compact : null;
  });

  const illustrative = lines.some((line) => /^(?:for example|example|sample|specimen|illustration|illustrative example|उदाहरण|नमूना)\s*[:：-]?\s*$/iu.test(line));
  const unsafeDate = /\b(?:previous|old|earlier|historical|prior|example|illustrat(?:ive|ion)|specimen|sample|hypothetical|not\s+(?:the|applicable|valid|confirmed))\b|उदाहरण|पिछली|पुरानी/iu;
  const dateLines = currentDateLines(lines).filter((line) => !unsafeDate.test(line));
  type DateField = 'issue_date' | 'expiry_date' | 'due_date' | 'coverage_start_date';
  const datePatterns: Record<DateField, RegExp> = {
    issue_date: /(?:(?:current\s+)?policy\s+)?(?:issue\s+date|date\s+of\s+issue|issued\s+on|premium\s+receipt\s+issued|receipt\s+date|report\s+date|date\s+of\s+registration|रिपोर्ट\s+की\s+तारीख|जारी\s+(?:तिथि|तारीख)|पंजीकरण\s+(?:तिथि|तारीख))\s*[:：]?\s*/iu,
    expiry_date: /(?:our\s+renewal\s+record\s+shows\s+)?(?:(?:current|new)\s+)?(?:policy\s+)?(?:expiry(?:\s+date)?|expiration(?:\s+date)?|expires(?:\s+on)?|(?:registration\s+)?valid\s+(?:until|upto|up\s+to|through|till|to)|(?:समाप्ति|वैधता)\s+(?:तिथि|तारीख)|तक\s+वैध)\s*[:：]?\s*/iu,
    due_date: /(?:(?:payment\s+|premium\s+|bill\s+)?due\s+(?:date|on|by)|next\s+due(?:\s+date)?|renewal\s+date|pay(?:ment)?\s+by|देय\s+(?:तिथि|तारीख)|अगली\s+देय\s+(?:तिथि|तारीख)|भुगतान\s+की\s+(?:अंतिम\s+)?(?:तिथि|तारीख))\s*[:：]?\s*/iu,
    coverage_start_date: /(?:(?:coverage|policy)\s+start\s+date|risk\s+commencement\s+date|(?:(?:coverage|policy)\s+)?valid\s+from|बीमा\s+प्रारंभ\s+(?:तिथि|तारीख)|कवरेज\s+प्रारंभ\s+(?:तिथि|तारीख))\s*[:：]?\s*/iu,
  };
  const allAnchors = (Object.keys(datePatterns) as DateField[]).flatMap((field) => {
    const preferred = profileAnchor(profile, field);
    return [...(preferred ? [{ field, pattern: new RegExp(preferred.source.replace(/^\^/u, ''), 'giu') }] : []),
      { field, pattern: new RegExp(datePatterns[field].source, 'giu') }];
  });
  const dateValues = new Map<DateField, Labelled[]>();
  for (let index = 0; index < dateLines.length; index++) {
    const line = dateLines[index]!;
    const matches = allAnchors.flatMap(({ field, pattern }) => [...line.matchAll(pattern)].map((match) => ({ field, start: match.index!, end: match.index! + match[0].length })));
    for (const match of matches) {
      if (match.start > 0 && /[\p{L}\p{M}]/u.test(line[match.start - 1]!)) continue;
      const next = matches.filter((other) => other.start >= match.end).sort((a, b) => a.start - b.start)[0];
      let value = cleanValue(line.slice(match.end, next?.start));
      let quote = line.slice(match.start, next?.start).trim();
      if (!value && dateLines[index + 1] && !/[:：]/u.test(dateLines[index + 1]!)) {
        value = cleanValue(dateLines[index + 1]!); quote += `\n${dateLines[index + 1]}`;
      }
      if (value && !ABSENT.test(value)) {
        const group = dateValues.get(match.field) ?? []; group.push({ value, quote }); dateValues.set(match.field, group);
      }
    }
  }
  const periodPattern = /(?:(?:new|current|renewed)\s+)?(?:(?:coverage|policy|risk)\s+(?:period|term|duration)|period\s+of\s+(?:insurance|cover)|बीमा\s+अवधि)\s*[:：]?\s*/iu;
  const periods = labelled(dateLines, periodPattern);
  for (const period of periods) {
    const normalized = normalizeIndianDigits(period.value).normalize('NFKC');
    const candidates = [...normalized.matchAll(/\d{4}-\d{2}-\d{2}|\d{1,2}[/.-]\d{1,2}[/.-]\d{4}|\d{1,2}(?:st|nd|rd|th)?[\s-]+[\p{L}\p{M}]+\.?,?[\s-]+\d{4}/giu)];
    const values = candidates.map((match) => parseIndianDate(match[0]));
    const between = candidates.length === 2 ? normalized.slice(candidates[0]!.index! + candidates[0]![0].length, candidates[1]!.index) : '';
    if (illustrative || values.length !== 2 || values.some((value) => !value) || !/^\s*(?:to|until|through|till|[-–—]|से|तक)\s*$/iu.test(between) || values[0]! > values[1]!) {
      reasons.add('unparsed_coverage_period'); continue;
    }
    for (const [field, value] of [['coverage_start_date', values[0]], ['expiry_date', values[1]]] as const) {
      const group = dateValues.get(field) ?? []; group.push({ value: value!, quote: period.quote }); dateValues.set(field, group);
    }
  }
  if (!periods.length && lines.some((line) => periodPattern.test(line))) reasons.add('unparsed_coverage_period');
  const date = (field: DateField): string | null => {
    const values = [...new Map((dateValues.get(field) ?? []).map((candidate) => [candidate.quote, candidate])).values()];
    const relevantAnchors = allAnchors.filter((entry) => entry.field === field);
    if (illustrative || (!values.length && lines.some((line) => relevantAnchors.some(({ pattern }) => new RegExp(pattern.source, 'iu').test(line))))) {
      reasons.add(`unparsed_${field}_context`); return null;
    }
    return choose(field, values, (value) => {
      if (value.length > 400 || unsafeDate.test(value)) return null;
      const normalized = normalizeIndianDigits(value).normalize('NFKC');
      const leading = /^(?:\d{4}-\d{2}-\d{2}|\d{1,2}[/.-]\d{1,2}[/.-]\d{4}|\d{1,2}(?:st|nd|rd|th)?[\s-]+[\p{L}\p{M}]+\.?,?[\s-]+\d{4})(?!\d)/iu.exec(normalized)?.[0];
      if (!leading) return null;
      const dates = findIndianDates(value); const parsed = parseIndianDate(leading);
      return parsed && dates.length === 1 && dates[0] === parsed ? parsed : null;
    });
  };
  const issue_date = date('issue_date');
  const expiry_date = date('expiry_date');
  const due_date = date('due_date');
  const coverage_start_date = date('coverage_start_date');
  const amount = choose('amount', valuesFor('amount', /^(?:annual\s+premium|premium(?!\s+(?:receipt|payment|notice))(?:\s+(?:due|payable|amount|paid))?|amount\s+(?:received|paid|payable|due)|total\s+(?:payable|due)|bill\s+amount|monthly\s+rent|rent\s+amount|tax\s+paid|प्रीमियम|देय\s+राशि|भुगतान\s+राशि|प्राप्त\s+राशि)\s*[:：]?\s*/iu), (value) => parseIndianAmount(value.replace(/[.।]\s*$/u, '')));
  const product = choose('product_name', valuesFor('product_name', /^(?:product|plan\s+name|उत्पाद|योजना\s+का\s+नाम)\s*[:：]\s*/iu), (value) => value.length <= 160 ? value : null);

  if (!person_name) reasons.add('missing_person_name');
  if (classified.type === 'renewal_notice' && !due_date) reasons.add('missing_due_date');
  if (['renewal_notice', 'premium_receipt', 'utility_bill'].includes(classified.type) && !amount) reasons.add('missing_amount');
  if (classified.type === 'premium_receipt' && !issue_date) reasons.add('missing_issue_date');
  if (['rc', 'puc', 'motor_insurance'].includes(classified.type) && !vehicle_reg) reasons.add('missing_vehicle_reg');

  const label = classified.type.replaceAll('_', ' ');
  // Product words, if explicitly present, are useful to the deterministic linker.
  // Do not add shared prose that could falsely look like a distinctive product name.
  const summary = product ? `${label}: ${product.replace(/[.!?।]/gu, '').trim()}.` : `${label} document.`;
  const data: ExtractionOutput = {
    doc_type: classified.type, person_name, provider, reference_last4, amount, issue_date, expiry_date, due_date, coverage_start_date,
    covered_persons, vehicle_reg, summary, confidence: reasons.size ? 0.6 : 0.9, evidence,
  };
  const learned = applyLearnedRules(text, options.learnedRules ?? [], { provider, sender: options.sender, locations: options.locations });
  const appliedRuleIds = new Set<string>();
  for (const [field, value] of Object.entries(learned.patch)) {
    const key = field as keyof ExtractionOutput;
    if (reasons.has(`ambiguous_${field}`) || reasons.has(`unparsed_${field}`)) continue;
    const existing = data[key];
    if ((field === 'reference_last4' && fullReference && learned.identities?.reference_last4 && fullReference.toUpperCase() !== learned.identities.reference_last4)
      || (existing !== null && existing !== undefined && JSON.stringify(existing) !== JSON.stringify(value))) {
      Object.assign(data, { [field]: null }); reasons.add(`learned_rule_conflict_${field}`);
      data.evidence = data.evidence.filter((entry) => entry.field !== field);
      continue;
    }
    Object.assign(data, { [field]: value });
    data.evidence = [...data.evidence.filter((entry) => entry.field !== field), ...learned.evidence.filter((entry) => entry.field === field)];
    learned.appliedRuleIds.filter((id) => options.learnedRules?.some((rule) => rule.id === id && rule.field === field))
      .forEach((id) => appliedRuleIds.add(id)); strengths.push(0.9);
    reasons.delete(`missing_${field}`); reasons.delete(`unparsed_${field}_context`);
  }
  learned.reviewReasons.forEach((reason) => reasons.add(reason));
  const physical: SourceLocation[] = options.locations ?? text.replace(/\r\n?/gu, '\n').split('\n').map((line, index) => ({ text: line, page: null, line: index + 1 }));
  data.evidence = data.evidence.map((entry) => {
    const firstLine = entry.quote.split('\n')[0]!.trim();
    const position = entry.line !== undefined ? physical.find((line) => line.page === entry.page && line.line === entry.line)
      : physical.find((line) => line.text.trim().includes(firstLine));
    return { ...entry, page: entry.page ?? position?.page ?? null, line: entry.line ?? position?.line ?? 1,
      ...(position?.ocrConfidence !== undefined ? { ocrConfidence: position.ocrConfidence } : {}) };
  });
  const labelStrength = strengths.length ? strengths.reduce((sum, strength) => sum + strength, 0) / strengths.length : 0;
  const agreement = [...reasons].some((reason) => /ambiguous|conflict|unparsed/iu.test(reason)) ? 0.4 : 1;
  data.confidence = reasons.size ? Math.min(0.6, classified.confidence)
    : Math.min(classified.confidence, 0.4 * classified.confidence + 0.35 * labelStrength + 0.25 * agreement);
  data.processing = { engine: 'local_rules', ocrConfidence: null, classificationConfidence: classified.confidence,
    labelStrength, candidateAgreement: agreement, providerProfile: profile?.id ?? null, appliedRuleIds: [...appliedRuleIds] };
  return { data, reviewReasons: [...reasons] };
}
