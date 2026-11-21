import { BadRequestException, Injectable } from '@nestjs/common';
import { randomBytes } from 'node:crypto';

type PlaceholderType = 'NAME' | 'PHONE' | 'EMAIL' | 'ADDRESS' | 'AADHAAR' | 'PAN' | 'POLICY' | 'ACCOUNT' | 'REFERENCE' | 'VEHICLE' | 'FACT';
const brand: unique symbol = Symbol('CareDeskRedactedText');
export interface RedactedText {
  readonly text: string;
  readonly redactionCount: number;
  readonly [brand]: true;
}
export interface RedactionHints { names?: readonly string[]; protectedValues?: readonly string[] }
interface Segment { text: string; token: boolean }
interface Mapping { values: Map<string, string>; tokenCounts: Map<string, number> }
const TOKEN = /\[\[CD_[A-P]{32}_(?:NAME|PHONE|EMAIL|ADDRESS|AADHAAR|PAN|POLICY|ACCOUNT|REFERENCE|VEHICLE|FACT)_[A-Z]+\]\]/g;
const RESERVED = /\[\[\s*CD[_: -]|\bCD_[A-P]{12,}/i;
const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const indexLetters = (index: number): string => {
  let text = '';
  do { text = String.fromCharCode(65 + (index % 26)) + text; index = Math.floor(index / 26) - 1; } while (index >= 0);
  return text;
};
const COMMON_WORDS = new Set(`a an the this that these those to from for of on at and or by with in is are was were has have had will shall may can please dear sir madam thank thanks yours regards sincerely subject date issued issue due expiry expires expiration coverage valid start end effective current previous next policy insurance health term motor life car private package family plan product premium paid payment pay receipt renewal notice report lab laboratory test patient insured person name owner holder applicant member covered amount currency annual total tax invoice bill utility electricity gas registration certificate licence license document no number id pan aadhaar aadhar account bank reference customer consumer contact phone mobile email address postal residential permanent correspondence pin road street lane flat house plot village district state city india inr rs rupees lakh crore dd mm yyyy pdf docx jpg png rc puc dob self father mother other december january february march april june july august september october november of not no without information details record expiry_date due_date issue_date confidence summary provider known unknown null english hindi check confirm checklist reviewed expired outstanding active incomplete copy attached attached document follow up final four last four only`.split(/\s+/));
const HINDI_COMMON = new Set('नाम व्यक्ति बीमित सदस्य पिता माता स्वयं अन्य पता ईमेल मोबाइल फोन संपर्क पॉलिसी बीमा स्वास्थ्य जीवन वाहन मोटर टर्म प्रीमियम राशि रुपये रुपए रूपये कुल लाख करोड़ करोड़ों जारी दिनांक तारीख अंतिम समाप्ति भुगतान देय प्रमाणपत्र रिपोर्ट लैब अस्पताल प्रदाता कंपनी उत्पाद संख्या क्रमांक खाता बैंक पैन आधार नवीनीकरण रसीद बिल बिजली गैस संपत्ति कर किराया अनुबंध ड्राइविंग लाइसेंस पंजीकरण कवर शामिल से तक और या का की के को में पर है हैं नहीं कृपया जाँच जांच करें भुगतान प्राप्त धन्यवाद भारत नई पुरानी वर्तमान पिछली अगली वर्ष महीना दिन जनवरी फरवरी मार्च अप्रैल मई जून जुलाई अगस्त सितंबर अक्टूबर नवंबर दिसंबर वैधता आरंभ शुरू समाप्त होना होगी होगा'.split(' '));
for (const month of ['jan', 'feb', 'mar', 'apr', 'jun', 'jul', 'aug', 'sep', 'sept', 'oct', 'nov', 'dec']) COMMON_WORDS.add(month);

/** Pseudonymization happens in memory. No method writes a mapping or source text. */
@Injectable()
export class RedactorService {
  private readonly mappings = new WeakMap<RedactedText, Mapping>();

  redact(input: string, hints: RedactionHints = {}): RedactedText {
    if (typeof input !== 'string' || !input.trim() || input.length > 100_000) {
      throw new BadRequestException('Text cannot be safely prepared for external processing.');
    }
    if (RESERVED.test(input) || /[\u202a-\u202e\u2066-\u2069\u0000]/u.test(input)) {
      throw new BadRequestException('Document contains reserved placeholders or unsupported text controls.');
    }
    // Match Indian digits consistently. Source values used for restoration stay in memory.
    const normalized = input.normalize('NFKC').replace(/[०-९]/g, (digit) => String(digit.charCodeAt(0) - 0x0966));
    let segments: Segment[] = [{ text: normalized, token: false }];
    const namespace = Array.from(randomBytes(16), (byte) => String.fromCharCode(65 + (byte >> 4)) + String.fromCharCode(65 + (byte & 15))).join('');
    const values = new Map<string, string>();
    const reverse = new Map<string, string>();
    const makeToken = (value: string, type: PlaceholderType): string => {
      const key = `${type}\0${value}`;
      const previous = reverse.get(key);
      if (previous) return previous;
      if (values.size >= 2000) throw new BadRequestException('Too many identifiers to safely redact this document.');
      const token = `[[CD_${namespace}_${type}_${indexLetters(values.size)}]]`;
      values.set(token, value);
      reverse.set(key, token);
      return token;
    };
    const apply = (pattern: RegExp, type: PlaceholderType, capture = 0, accept?: (value: string) => boolean): void => {
      const next: Segment[] = [];
      for (const segment of segments) {
        if (segment.token) { next.push(segment); continue; }
        pattern.lastIndex = 0;
        let cursor = 0;
        for (const match of segment.text.matchAll(pattern)) {
          const raw = match[capture];
          if (!raw) continue;
          const value = raw.trim();
          if (!value || (accept && !accept(value))) continue;
          const offset = match.index + match[0].lastIndexOf(raw) + raw.indexOf(value);
          if (offset < cursor) continue;
          if (offset > cursor) next.push({ text: segment.text.slice(cursor, offset), token: false });
          next.push({ text: makeToken(value, type), token: true });
          cursor = offset + value.length;
        }
        if (cursor < segment.text.length) next.push({ text: segment.text.slice(cursor), token: false });
      }
      segments = next;
    };

    // Paths and query values may contain identifiers that ordinary field patterns miss.
    // Protect the entire URL before replacing names/emails inside it.
    apply(/\b(?:https?:\/\/|ftp:\/\/|mailto:|tel:|www\.)[^\s<>"'`]+/giu, 'REFERENCE');
    apply(/\b(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,63}[/?][^\s<>"'`]+/giu, 'REFERENCE');
    // Capture full labelled names/addresses before splitting their contents into smaller tokens.
    apply(/(?:^|\n)\s*(?:name|full\s+name|person(?:'s)?\s+name|name\s+of\s+(?:the\s+)?(?:insured|patient|owner)|insured(?:\s+person|\s+name)?|policy\s*holder|policyholder|patient(?:\s+name)?|owner(?:\s+name)?|applicant(?:\s+name)?|beneficiary|nominee|नाम|बीमित(?:\s+का\s+नाम)?|रोगी(?:\s+का\s+नाम)?)\s*[:=]\s*([^\n;|]+)/gimu, 'NAME', 1);
    apply(/(?:^|\n)\s*(?:address|residential\s+address|permanent\s+address|correspondence\s+address|mailing\s+address|postal\s+address|residence|location|पता|स्थायी\s+पता|आवासीय\s+पता)\s*[:=]\s*([^\n]*(?:\n(?!\s*$|\s*[\p{L}][\p{L}\p{M} /()_-]{0,60}\s*[:=])[^\n]+){0,10})/gimu, 'ADDRESS', 1);
    apply(/(?:^|\n)[ \t]*(?:address|residential[ \t]+address|permanent[ \t]+address|correspondence[ \t]+address|mailing[ \t]+address|postal[ \t]+address|पता|स्थायी[ \t]+पता)[ \t]*\n([^\n]+(?:\n(?!\s*$|\s*[\p{L}][\p{L}\p{M} /()_-]{0,60}\s*[:=])[^\n]+){0,10})/gimu, 'ADDRESS', 1);
    apply(/(?:\bDear|\bShri|\bSmt\.?|\bMr\.?|\bMrs\.?|\bMs\.?|\bDr\.?|श्री|श्रीमती)\s+([\p{L}\p{M}.' -]{2,100})(?=[,\n]|$)/gimu, 'NAME', 1);
    // Unlabelled possessive/contextual names can be lowercase. Prefer losing surrounding
    // wording to exporting an unrecognized person's identity.
    apply(/\b([a-z][a-z.'-]*(?:[ \t]+[a-z][a-z.'-]*){0,4})['’]s(?=[ \t]+(?:policy|insurance|receipt|report|account|vehicle|bill|document|premium))/giu, 'NAME', 1);
    apply(/\b(?:name\s+is|patient\s+is|insured\s+is|owner\s+is|father\s+is|mother\s+is)\s+([\p{L}\p{M}.' -]{2,100})(?=[,;\n]|$)/giu, 'NAME', 1);
    for (const name of [...new Set(hints.names ?? [])].map((value) => value.trim().normalize('NFKC')).filter(Boolean).sort((a, b) => b.length - a.length)) {
      if (name.length > 240) throw new BadRequestException('A name hint exceeds the safe redaction limit.');
      apply(new RegExp(`(?<![\\p{L}\\p{N}])${escape(name)}(?![\\p{L}\\p{N}])`, 'giu'), 'NAME');
    }

    apply(/[A-Z0-9.!#$%&'*+\/=?^_`{|}~-]+@[A-Z0-9](?:[A-Z0-9-]*[A-Z0-9])?(?:\.[A-Z0-9](?:[A-Z0-9-]*[A-Z0-9])?)+/giu, 'EMAIL');
    apply(/(?<![\p{L}\p{N}])[A-Z]{5}\d{4}[A-Z](?![\p{L}\p{N}])/giu, 'PAN');
    apply(/(?<!\d)[2-9]\d{3}[ _/-]?\d{4}[ _/-]?\d{4}(?!\d)/gu, 'AADHAAR');
    apply(/[•*]{2,}[ _-]?[A-Z0-9]{2,4}(?![A-Z0-9])/giu, 'REFERENCE');
    apply(/(?:^|\n|[;|])\s*(?:aadhaar|aadhar|uid|आधार)(?:\s*(?:number|no\.?|id|संख्या))?\s*[:=#-]\s*([^\n;|]+)/gimu, 'AADHAAR', 1);
    apply(/(?:^|\n|[;|])\s*(?:pan|पैन)(?:\s*(?:number|no\.?|id|संख्या))?\s*[:=#-]\s*([^\n;|]+)/gimu, 'PAN', 1);
    apply(/(?:^|\n|[;|])\s*(?:policy|पॉलिसी)(?:\s*(?:number|no\.?|id|reference|संख्या|क्रमांक))?\s*[:=#-]\s*([^\n;|]+)/gimu, 'POLICY', 1);
    apply(/(?:^|\n|[;|])\s*(?:bank\s+account|account|a\/c|खाता|बैंक\s+खाता)(?:\s*(?:number|no\.?|id|संख्या))?\s*[:=#-]\s*([^\n;|]+)/gimu, 'ACCOUNT', 1);
    apply(/(?:^|\n|[;|])\s*(?:reference|ref\.?|passport|customer|consumer|member|application|claim|receipt|invoice|identity)(?:\s*(?:number|no\.?|id|code|reference))\s*[:=#-]\s*([^\n;|]+)/gimu, 'REFERENCE', 1);
    apply(/\bpolicy\s+(?:number|no\.?|id)\s*[:=#-]?\s*([A-Z0-9•*][A-Z0-9•* /-]{2,100})/giu, 'POLICY', 1);
    apply(/\b(?:account|a\/c)\s+(?:number|no\.?|id)\s*[:=#-]?\s*([A-Z0-9•*][A-Z0-9•* /-]{2,100})/giu, 'ACCOUNT', 1);
    apply(/(?:^|\n|[;|])\s*(?:vehicle\s+registration|registration\s+(?:no\.?|number)|vehicle\s+(?:no\.?|number)|वाहन\s+(?:संख्या|पंजीकरण))\s*[:=#-]\s*([^\n;|]+)/gimu, 'VEHICLE', 1);
    apply(/(?<![A-Z0-9])(?:[A-Z]{2}[ -]?\d{1,2}[ -]?[A-Z]{1,3}[ -]?\d{3,4}|\d{2}[ -]?BH[ -]?\d{4}[ -]?[A-Z]{1,2})(?![A-Z0-9])/giu, 'VEHICLE');
    apply(/(?:^|\n|[;|])\s*(?:phone|mobile|telephone|contact(?:\s+number)?|फोन|मोबाइल)(?:\s*(?:number|no\.?|संख्या))?\s*[:=#-]\s*([^\n;|]+)/gimu, 'PHONE', 1);
    apply(/(?<!\d)(?:\+91[ .-]?|0091[ .-]?|0)?[6-9]\d{4}[ .-]?\d{5}(?!\d)/gu, 'PHONE');
    apply(/(?<!\d)(?:(?:\+|00)91[ .()\-]*|0)?[6-9](?:[ .()\-]*\d){9}(?!\d)/gu, 'PHONE');
    apply(/(?<!\d)0\d{2,4}[ -]\d{6,8}(?!\d)/gu, 'PHONE');
    apply(/\b(?:call|contact|phone|mobile|telephone|whatsapp|tel\.?)\s*(?:me|us)?\s*(?:at|on)?\s*[:=-]?\s*(\+?\d[\d ()/.-]{5,28})/giu, 'PHONE', 1);
    // Common unlabeled Indian postal lines are removed conservatively as a unit.
    apply(/(?:^|\n)([^\n]*(?:\b(?:flat|house|plot|door)\s*(?:no\.?\s*)?[\dA-Z/-]+|\b(?:road|street|lane|nagar|colony|society|apartment|village)\b)[^\n]*\b[1-9]\d{5}\b[^\n]*)/gimu, 'ADDRESS', 1);
    apply(/(?:^|\n)([^\n]*\b\d+[A-Z]?(?:[/\-]\d+[A-Z]?)?(?:,|\s)[^\n]*\b(?:road|street|lane|nagar|colony|society|apartment|village)\b[^\n]*)/gimu, 'ADDRESS', 1);
    apply(/(?:^|\n)([^\n]*\b(?:flat|house|plot|door)\s*(?:no\.?\s*)?[\dA-Z/-]+[^\n]*)/gimu, 'ADDRESS', 1);
    apply(/\b(?:address\s+is|lives?\s+at|resides?\s+at)\s+([^\n;]+)/giu, 'ADDRESS', 1);

    // The wording-polish caller protects every factual slot, not just identifiers.
    for (const value of [...new Set(hints.protectedValues ?? [])].map((v) => v.trim().normalize('NFKC')).filter(Boolean).sort((a, b) => b.length - a.length)) {
      if (value.length > 2000) throw new BadRequestException('A protected fact exceeds the safe redaction limit.');
      apply(new RegExp(escape(value), 'gu'), 'FACT');
    }

    // Names in prose are handled conservatively. Known document vocabulary stays readable.
    // This is a rule-based safeguard, not a claim of perfect named-entity recognition.
    apply(/(?<![\p{L}\p{N}])[A-Z][a-z]+(?:[ '.-]+[A-Z][a-z]+){0,4}(?![\p{L}\p{N}])/gu, 'NAME', 0,
      (value) => value.split(/[ '.-]+/).some((word) => !COMMON_WORDS.has(word.toLowerCase())));
    apply(/(?<![\p{L}\p{N}])[A-Z]{2,}(?:[ '-]+[A-Z]{2,}){0,4}(?![\p{L}\p{N}])/gu, 'NAME', 0,
      (value) => value.split(/[ '-]+/).some((word) => !COMMON_WORDS.has(word.toLowerCase())));
    apply(/[\u0900-\u097f]+(?:[ -]+[\u0900-\u097f]+){0,4}/gu, 'NAME', 0,
      (value) => value.split(/[ -]+/).some((word) => !HINDI_COMMON.has(word)));
    // Unlabelled long numeric/alphanumeric tokens are identifiers unless obviously a date/amount.
    apply(/(?<![\p{L}\p{N}])[A-Z]{1,8}[/-]?\d{5,}[A-Z0-9/-]*(?![\p{L}\p{N}])/giu, 'REFERENCE');
    apply(/(?<![\d.,])\d{9,}(?![\d.,])/gu, 'ACCOUNT');

    const text = segments.map((part) => part.text).join('');
    const unprotected = segments.filter((part) => !part.token).map((part) => part.text).join('\n');
    if (/@|\b(?:aadhaar|aadhar|pan|passport|account|policy[ \t]*(?:number|no|id)|phone|mobile|email|address|name)[ \t]*[:=][ \t]*[\p{L}\p{N}]|\b(?:contact|call|address|resides?|lives?)[ \t]+(?:at[ \t]+|on[ \t]+)?\+?\d/iu.test(unprotected)) {
      throw new BadRequestException('Some identity details could not be safely redacted. Review this document locally.');
    }
    if (Buffer.byteLength(text, 'utf8') > 400_000) throw new BadRequestException('Redacted text exceeds the safe outbound size.');
    const tokenCounts = new Map<string, number>();
    for (const token of text.match(TOKEN) ?? []) tokenCounts.set(token, (tokenCounts.get(token) ?? 0) + 1);
    const result: RedactedText = Object.freeze({ text, redactionCount: segments.filter((part) => part.token).length, [brand]: true as const });
    this.mappings.set(result, { values, tokenCounts });
    return result;
  }

  assertRedacted(payload: RedactedText): void {
    if (!payload || !this.mappings.has(payload) || !Object.isFrozen(payload)) throw new BadRequestException('Only locally redacted payloads may leave the server.');
  }

  preservesPlaceholders(candidate: string, payload: RedactedText): boolean {
    this.assertRedacted(payload);
    try { this.restore(candidate, payload); } catch { return false; }
    const actual = new Map<string, number>();
    for (const token of candidate.match(TOKEN) ?? []) actual.set(token, (actual.get(token) ?? 0) + 1);
    const expected = this.mappings.get(payload)!.tokenCounts;
    return actual.size === expected.size && [...expected].every(([token, count]) => actual.get(token) === count);
  }

  restore<T>(value: T, payload: RedactedText): T {
    this.assertRedacted(payload);
    const mapping = this.mappings.get(payload)!;
    const restoreString = (text: string): string => {
      if (text.length > 200_000) throw new BadRequestException('External response exceeds the safe restoration limit.');
      const stripped = text.replace(TOKEN, (token) => {
        if (!mapping.values.has(token)) throw new BadRequestException('External response contains an unknown placeholder.');
        return '';
      });
      if (RESERVED.test(stripped) || /\[\[\s*CD|\bCD_/i.test(stripped)) {
        throw new BadRequestException('External response changed a protected placeholder.');
      }
      return text.replace(TOKEN, (token) => mapping.values.get(token)!);
    };
    const walk = (node: unknown, depth = 0): unknown => {
      if (depth > 20) throw new BadRequestException('External response is too deeply nested.');
      if (typeof node === 'string') return restoreString(node);
      if (Array.isArray(node)) return node.map((entry) => walk(entry, depth + 1));
      if (node && typeof node === 'object') {
        const result: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
        for (const [key, entry] of Object.entries(node)) {
          if (['__proto__', 'constructor', 'prototype'].includes(key) || RESERVED.test(key)) throw new BadRequestException('External response contains an unsafe field.');
          result[key] = walk(entry, depth + 1);
        }
        return result;
      }
      return node;
    };
    return walk(value) as T;
  }
}
