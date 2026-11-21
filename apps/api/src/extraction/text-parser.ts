import { findIndianDates, normalizeIndianDigits, parseIndianAmount, parseIndianDate, type ExtractionOutput } from '@caredesk/shared';

type Field = ExtractionOutput['evidence'][number]['field'];
type DocType = ExtractionOutput['doc_type'];
interface Labelled { value: string; quote: string }
interface Candidate<T> { value: T; quote: string }

const ABSENT = /^(?:n\/?a|none|nil|unknown|not\s+(?:stated|available|applicable|provided)|absent|unreadable|अज्ञात|उपलब्ध\s+नहीं|[-–—])\.?$/iu;
const PERSONAL_NAME = /^[\p{L}\p{M}][\p{L}\p{M}\s.'’\-]{0,119}$/u;
const DOC_RULES: [DocType, RegExp][] = [
  ['rc', /\b(?:registration certificate|rc book)\b|वाहन\s+पंजीकरण\s+प्रमाणपत्र/iu],
  ['puc', /\b(?:pollution under control|puc certificate)\b|प्रदूषण\s+(?:नियंत्रण|प्रमाणपत्र)/iu],
  ['driving_licence', /\bdriving\s+licen[cs]e\b|ड्राइविंग\s+लाइसेंस/iu],
  ['rent_agreement', /\b(?:rent(?:al)?|lease)\s+agreement\b|किरायानामा|किराया\s+समझौता/iu],
  ['property_tax', /\bproperty\s+tax\s+(?:receipt|bill|notice)\b|संपत्ति\s+कर/iu],
  ['utility_bill', /\b(?:electricity|electric|gas|water|utility)\s+bill\b|बिजली\s+बिल|गैस\s+बिल/iu],
  ['lab_report', /\b(?:lab(?:oratory)?\s+report|complete blood count|pathology\s+report)\b|जाँच\s+रिपोर्ट|जांच\s+रिपोर्ट/iu],
  ['warranty', /\bwarranty\s+(?:certificate|card|terms|period)\b|^warranty$|वारंटी/iu],
  ['health_insurance', /\bhealth\s+(?:insurance|policy|plan)\b|^product\s*:\s*[^\n]*\bhealth\b|स्वास्थ्य\s+बीमा/iu],
  ['term_insurance', /\b(?:term|life)\s+(?:insurance|policy|plan)\b|जीवन\s+बीमा/iu],
  ['motor_insurance', /\b(?:motor|car|vehicle|two[- ]wheeler)\s+(?:insurance|policy)\b|^product\s*:\s*private car package\b|मोटर\s+बीमा|वाहन\s+बीमा/iu],
];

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

function classify(lines: string[], reasons: Set<string>): { type: DocType; quote?: string } {
  const receipt = lines.find((line) => /^(?:subject\s*:\s*)?(?:premium\s+(?:payment\s+)?receipt\b|प्रीमियम\s+रसीद)/iu.test(line));
  const notice = lines.find((line) => /^(?:subject\s*:\s*)?(?:renewal\s+(?:notice|reminder)\b|(?:motor\s+)?premium\s+payment\s+reminder\b|नवीनीकरण\s+(?:सूचना|अनुस्मारक))/iu.test(line));
  if (receipt && notice) { reasons.add('ambiguous_doc_type'); return { type: 'other' }; }
  if (receipt) return { type: 'premium_receipt', quote: receipt };
  if (notice) return { type: 'renewal_notice', quote: notice };
  const matches = DOC_RULES.flatMap(([type, pattern]) => {
    const quote = lines.find((line) => pattern.test(line));
    return quote ? [{ type, quote }] : [];
  });
  if (matches.length > 1) { reasons.add('ambiguous_doc_type'); return { type: 'other' }; }
  if (matches[0]) return matches[0];
  const identity = lines.find((line) => /^(?:aadhaar(?:\s+card)?|pan(?:\s+card)?|आधार(?:\s+कार्ड)?|पैन(?:\s+कार्ड)?)(?:\s*[:：]|\s*$)/iu.test(line));
  if (identity) return { type: 'identity', quote: identity };
  reasons.add('unsupported_document_type');
  return { type: 'other' };
}

export function parseDocumentText(text: string): { data: ExtractionOutput; reviewReasons: string[] } {
  const lines = text.split(/\r?\n|[;|]/u).map((line) => line.trim()).filter(Boolean);
  const reasons = new Set<string>();
  const evidence: ExtractionOutput['evidence'] = [];
  const classified = classify(lines, reasons);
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
    return first.value;
  }

  const validName = (value: string): string | null => PERSONAL_NAME.test(value) && !ABSENT.test(value) ? value : null;
  const named = labelled(lines, /^(?:insured\s+(?:person|name)|policy\s*holder(?:\s+name)?|patient(?:\s+name)?|registered\s+owner|owner(?:'s)?\s+name|tenant(?:\s+name)?|consumer(?:\s+name)?|customer(?:\s+name)?|name|मरी[ज़ज]+\s+का\s+नाम|रोगी\s+का\s+नाम|बीमित(?:\s+व्यक्ति)?(?:\s+का\s+नाम)?|पॉलिसीधारक(?:\s+का\s+नाम)?|मालिक\s+का\s+नाम|नाम)\s*[:：]\s*/iu);
  if (!named.length && classified.type === 'renewal_notice') {
    for (const line of lines) {
      const greeting = /^(?:dear|प्रिय)\s+(.+?),\s*$/iu.exec(line);
      if (greeting) named.push({ value: greeting[1]!, quote: line });
    }
  }
  // Preserve names in their source script; assignment already supports aliases/transliteration.
  const person_name = choose('person_name', named, validName);

  const providerLabels = labelled(lines, /^(?:provider|insurer|insurance\s+company|laboratory|lab\s+name|issued\s+by|प्रदाता|बीमा\s+कंपनी|प्रयोगशाला)\s*[:：]\s*/iu);
  if (!providerLabels.length) {
    for (const line of lines) {
      if (/^(?:Star Health(?: and Allied Insurance)?|HDFC ERGO|ICICI Lombard|Bajaj Allianz|SBI Life|LIC|Life Insurance Corporation of India|Transport Department[\p{L}\p{M} ]*|[\p{L}\p{M} ]{2,100} Labs)$/iu.test(line)) {
        providerLabels.push({ value: line, quote: line });
      }
    }
  }
  const provider = choose('provider', providerLabels, (value) => value.length <= 160 ? value : null);
  const referenceLabels = classified.type === 'identity'
    ? labelled(lines, /^(?:aadhaar(?:\s+(?:number|no\.?))?|pan(?:\s+(?:number|no\.?))?|आधार(?:\s+(?:संख्या|नंबर))?|पैन(?:\s+(?:संख्या|नंबर))?)\s*[:：#]\s*/iu)
    : labelled(lines, /^(?:policy\s+(?:number|no\.?|reference)|पॉलिसी\s+(?:संख्या|नंबर)|बीमा\s+(?:संख्या|नंबर))\s*[:：#]\s*/iu);
  const fullReference = choose('reference_last4', referenceLabels, (value) => {
    const compact = normalizeIndianDigits(value).replace(/^[•*]+\s*/u, '').replace(/[\s_/\p{Pd}]/gu, '');
    return /^[\p{L}\p{N}]{4,100}$/u.test(compact) && /\p{N}/u.test(compact) ? compact : null;
  });
  const reference_last4 = fullReference ? Array.from(fullReference).slice(-4).join('') : null;

  const covered = labelled(lines, /^(?:covered\s+(?:persons|members)|insured\s+members|बीमित\s+सदस्य|कवर\s+किए\s+गए\s+व्यक्ति)\s*[:：]\s*/iu);
  const covered_persons = choose('covered_persons', covered, (value) => {
    const people = value.split(/,|\s+and\s+|\s+और\s+|\s*&\s*/iu).map(cleanValue).filter(Boolean);
    return people.length && people.length <= 30 && people.every((person) => validName(person)) ? [...new Set(people)] : null;
  }) ?? [];

  const vehicle_reg = choose('vehicle_reg', labelled(lines, /^(?:vehicle\s+(?:registration(?:\s+(?:number|no\.?))?|reg\.?\s*(?:no\.?)?)|registration\s+(?:number|no\.?)|वाहन\s+(?:पंजीकरण|नंबर)|पंजीकरण\s+(?:संख्या|नंबर))\s*[:：]\s*/iu), (value) => {
    const compact = normalizeIndianDigits(value).replace(/[\s-]/gu, '').toUpperCase();
    return /^(?:[A-Z]{2}\d{1,2}[A-Z]{1,3}\d{1,4}|\d{2}BH\d{4}[A-Z]{1,2})$/u.test(compact) ? compact : null;
  });

  const illustrative = lines.some((line) => /^(?:for example|example|sample|specimen|illustration|illustrative example|उदाहरण|नमूना)\s*[:：-]?\s*$/iu.test(line));
  const dateLines = currentDateLines(lines);
  const date = (field: 'issue_date' | 'expiry_date' | 'due_date' | 'coverage_start_date', pattern: RegExp) => {
    const values = labelled(dateLines, pattern);
    const anywhere = new RegExp(pattern.source.replace(/^\^/u, ''), pattern.flags);
    // A label embedded in a historical, example, or negated sentence cannot
    // establish the current document's date. A separate, explicit current label
    // may still be used; otherwise preserve the uncertainty for manual review.
    if (illustrative || (!values.length && lines.some((line) => anywhere.test(line)))) {
      reasons.add(`unparsed_${field}_context`);
      return null;
    }
    return choose(field, values, (value) => {
      if (value.length > 400 || /\b(?:example|illustrat(?:ive|ion)|specimen|sample|hypothetical|not\s+(?:applicable|valid|confirmed))\b|उदाहरण/iu.test(value)) return null;
      const normalized = normalizeIndianDigits(value).normalize('NFKC');
      const leading = /^(?:\d{4}-\d{2}-\d{2}|\d{1,2}[/.-]\d{1,2}[/.-]\d{4}|\d{1,2}(?:st|nd|rd|th)?[\s-]+[\p{L}\p{M}]+\.?,?[\s-]+\d{4})(?!\d)/iu.exec(normalized)?.[0];
      if (!leading) return null;
      const dates = findIndianDates(value);
      const parsed = parseIndianDate(leading);
      return parsed && dates.length === 1 && dates[0] === parsed ? parsed : null;
    });
  };
  const issue_date = date('issue_date', /^(?:(?:current\s+)?policy\s+)?(?:issue\s+date|date\s+of\s+issue|issued\s+on|premium\s+receipt\s+issued|receipt\s+date|report\s+date|date\s+of\s+registration|रिपोर्ट\s+की\s+तारीख|जारी\s+(?:तिथि|तारीख)|पंजीकरण\s+(?:तिथि|तारीख))\s*[:：]?\s*/iu);
  const expiry_date = date('expiry_date', /^(?:our\s+renewal\s+record\s+shows\s+)?(?:(?:current|new)\s+)?(?:policy\s+)?(?:expiry\s+date|expiration\s+date|expires(?:\s+on)?|(?:registration\s+)?valid\s+(?:until|upto|up\s+to|through)|(?:समाप्ति|वैधता)\s+(?:तिथि|तारीख))\s*[:：]?\s*/iu);
  const due_date = date('due_date', /^(?:(?:payment\s+|premium\s+|bill\s+)?due\s+date|pay(?:ment)?\s+by|देय\s+(?:तिथि|तारीख)|भुगतान\s+की\s+(?:अंतिम\s+)?(?:तिथि|तारीख))\s*[:：]?\s*/iu);
  const coverage_start_date = date('coverage_start_date', /^(?:(?:coverage|policy)\s+start\s+date|risk\s+commencement\s+date|(?:(?:coverage|policy)\s+)?valid\s+from|बीमा\s+प्रारंभ\s+(?:तिथि|तारीख)|कवरेज\s+प्रारंभ\s+(?:तिथि|तारीख))\s*[:：]?\s*/iu);
  if (lines.some((line) => /\b(?:(?:coverage|policy|risk)\s+(?:period|term|duration)|period\s+of\s+(?:insurance|cover))\b|बीमा\s+अवधि/iu.test(line))) {
    reasons.add('unparsed_coverage_period');
  }
  const amount = choose('amount', labelled(lines, /^(?:annual\s+premium|premium\s+(?:due|payable|amount|paid)|amount\s+(?:received|paid|payable|due)|total\s+(?:payable|due)|bill\s+amount|monthly\s+rent|rent\s+amount|tax\s+paid|प्रीमियम|देय\s+राशि|भुगतान\s+राशि|प्राप्त\s+राशि)\s*[:：]\s*/iu), (value) => parseIndianAmount(value.replace(/[.।]\s*$/u, '')));
  const product = choose('product_name', labelled(lines, /^(?:product|plan\s+name|उत्पाद|योजना\s+का\s+नाम)\s*[:：]\s*/iu), (value) => value.length <= 160 ? value : null);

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
  return { data, reviewReasons: [...reasons] };
}
