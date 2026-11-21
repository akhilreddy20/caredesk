import type { DocType, SourceType } from '@caredesk/shared';

export interface TriageInput {
  sourceType: SourceType;
  title: string;
  text?: string;
  sender?: string;
}
export interface TriageResult {
  category: 'paperwork' | 'uncertain';
  documentTypeHint: DocType | null;
  priority: 'high' | 'normal';
  senderStatus: 'not_applicable' | 'allowlisted' | 'unlisted' | 'invalid';
  senderDomain: string | null;
  reasons: string[];
  reviewReasons: string[];
}

/** Match one complete mailbox; neither display names nor suffix lookalikes confer trust. */
export function senderDomain(sender: string | undefined): string | null {
  if (!sender || sender.length > 1000 || /[\r\n\u0000]/u.test(sender)) return null;
  const match = /^(?:[^<>\r\n]*<([^<>]+)>|([^<>]+))$/u.exec(sender.trim());
  const mailbox = (match?.[1] ?? match?.[2] ?? '').trim();
  const email = /^[A-Za-z0-9.!#$%&'*+\/=?^_`{|}~-]+@([A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?)$/u.exec(mailbox);
  const domain = email?.[1]?.toLowerCase();
  if (!domain || !domain.includes('.') || domain.includes('..')
    || domain.split('.').some((label) => label.startsWith('-') || label.endsWith('-'))) return null;
  return domain;
}

// Classification is a hint for review, never proof that a sender is authentic or a bill is payable.
const RULES: Array<{ type: DocType; pattern: RegExp; reason: string }> = [
  { type: 'premium_receipt', pattern: /premium\s+receipt|premium\s+(?:paid|received)|payment\s+receipt|प्रीमियम\s+रसीद|भुगतान\s+रसीद/iu, reason: 'receipt_keywords' },
  { type: 'renewal_notice', pattern: /renewal\s+(?:notice|reminder)|premium\s+(?:due|payment\s+reminder)|नवीनीकरण|प्रीमियम\s+(?:देय|भुगतान)/iu, reason: 'renewal_keywords' },
  { type: 'lab_report', pattern: /lab(?:oratory)?\s+report|blood\s+test|pathology|जाँच\s+रिपोर्ट|जांच\s+रिपोर्ट/iu, reason: 'report_keywords' },
  { type: 'puc', pattern: /\bpuc\b|pollution\s+under\s+control|प्रदूषण\s+प्रमाणपत्र/iu, reason: 'puc_keywords' },
  { type: 'rc', pattern: /registration\s+certificate|\brc\s+book\b|पंजीकरण\s+प्रमाणपत्र/iu, reason: 'registration_keywords' },
  { type: 'driving_licence', pattern: /driving\s+licen[cs]e|ड्राइविंग\s+लाइसेंस/iu, reason: 'licence_keywords' },
  { type: 'motor_insurance', pattern: /motor\s+insurance|car\s+(?:insurance|package)|vehicle\s+insurance|वाहन\s+बीमा/iu, reason: 'motor_keywords' },
  { type: 'health_insurance', pattern: /health\s+(?:insurance|policy)|mediclaim|family\s+health|स्वास्थ्य\s+बीमा/iu, reason: 'health_keywords' },
  { type: 'term_insurance', pattern: /term\s+(?:insurance|policy)|life\s+insurance|जीवन\s+बीमा|टर्म\s+बीमा/iu, reason: 'term_keywords' },
  { type: 'rent_agreement', pattern: /rent(?:al)?\s+agreement|lease\s+agreement|किराया\s+समझौता/iu, reason: 'rent_keywords' },
  { type: 'property_tax', pattern: /property\s+tax|संपत्ति\s+कर/iu, reason: 'property_keywords' },
  { type: 'utility_bill', pattern: /(?:electricity|gas|water|utility)\s+(?:bill|invoice)|बिजली\s+बिल|गैस\s+बिल/iu, reason: 'utility_keywords' },
  { type: 'identity', pattern: /\baadhaar\b|\bpan\s+card\b|आधार|पैन\s+कार्ड/iu, reason: 'identity_keywords' },
  { type: 'warranty', pattern: /\bwarranty\b|वारंटी/iu, reason: 'warranty_keywords' },
];

export function triageDocument(input: TriageInput, allowlist: readonly string[] = []): TriageResult {
  const text = `${input.title.slice(0, 500)}\n${(input.text ?? '').slice(0, 40_000)}`;
  const matched = RULES.find((rule) => rule.pattern.test(text));
  const domain = input.sourceType === 'gmail' ? senderDomain(input.sender) : null;
  const allowed = new Set(allowlist.map((value) => value.trim().toLowerCase()));
  const senderStatus = input.sourceType === 'drive' ? 'not_applicable'
    : domain === null ? 'invalid' : allowed.has(domain) ? 'allowlisted' : 'unlisted';
  return {
    category: matched ? 'paperwork' : 'uncertain', documentTypeHint: matched?.type ?? null,
    priority: /(?:\boverdue\b|\bexpires?\b|\bdue\s+date\b|अंतिम\s+तारीख|समाप्ति|बकाया)/iu.test(text) ? 'high' : 'normal',
    senderStatus, senderDomain: domain,
    reasons: [...(matched ? [matched.reason] : ['no_supported_document_keywords']),
      ...(senderStatus === 'allowlisted' ? ['exact_sender_domain_allowlist_match'] : [])],
    reviewReasons: senderStatus === 'unlisted' ? ['sender_not_allowlisted']
      : senderStatus === 'invalid' ? ['sender_address_unverified'] : [],
  };
}
