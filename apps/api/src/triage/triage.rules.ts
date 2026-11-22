import type { DocType, SourceType } from '@caredesk/shared';

export interface TriageInput {
  sourceType: SourceType;
  title: string;
  filename?: string;
  mimeType?: string;
  /** SHA-256 of the fetched content, computed by the server. Used only as a cache key. */
  contentHash?: string;
  /** Kept for existing callers; body/OCR text is deliberately ignored by metadata triage. */
  text?: string;
  sender?: string;
}
export interface TriageResult {
  category: 'paperwork' | 'uncertain';
  documentTypeHint: DocType | null;
  priority: 'high' | 'normal';
  senderStatus: 'not_applicable' | 'allowlisted' | 'unlisted' | 'invalid';
  senderDomain: string | null;
  fileTypeStatus: 'supported' | 'missing' | 'unsupported' | 'mismatch';
  reasons: string[];
  reviewReasons: string[];
}

/** Bump whenever the metadata decision rules change; cached decisions cannot survive it. */
export const TRIAGE_RULES_VERSION = 'metadata-rules-2026-11-v1';

function validDomain(value: string): boolean {
  return value.length <= 253 && value.includes('.') && value.split('.').every((label) =>
    /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(label));
}

export function normalizeSenderAllowlist(values: readonly string[]): string[] {
  return [...new Set(values.map((value) => value.trim().toLowerCase()).filter(validDomain))].sort();
}

/** Match one complete mailbox; neither display names nor suffix lookalikes confer trust. */
export function senderDomain(sender: string | undefined): string | null {
  if (!sender || sender.length > 1000 || /[\r\n\u0000]/u.test(sender)) return null;
  const match = /^(?:[^<>\r\n]*<([^<>]+)>|([^<>]+))$/u.exec(sender.trim());
  const mailbox = (match?.[1] ?? match?.[2] ?? '').trim();
  if (mailbox.length > 254) return null;
  const email = /^([A-Za-z0-9.!#$%&'*+\/=?^_`{|}~-]{1,64})@([A-Za-z0-9.-]+)$/u.exec(mailbox);
  const local = email?.[1];
  const domain = email?.[2]?.toLowerCase();
  if (!local || local.startsWith('.') || local.endsWith('.') || local.includes('..') || !domain || !validDomain(domain)) return null;
  return domain;
}

function metadataText(value: string | undefined): string {
  return (value ?? '').slice(0, 500).normalize('NFKC').replace(/[_‐‑‒–—-]+/gu, ' ').replace(/\s+/gu, ' ').trim();
}

/** The same normalized decision inputs are hashed by the result cache. No body is included. */
export function triageMetadata(input: TriageInput) {
  return {
    sourceType: input.sourceType,
    title: metadataText(input.title),
    filename: metadataText(input.filename),
    // Preserve punctuation here: an extension mismatch is a review signal.
    fileNameForType: (input.filename || (input.sourceType === 'drive' ? input.title : '')).slice(0, 500).normalize('NFKC').trim().toLowerCase(),
    mimeType: (input.mimeType ?? '').slice(0, 160).split(';', 1)[0]!.trim().toLowerCase(),
    senderDomain: input.sourceType === 'gmail' ? senderDomain(input.sender) : null,
  };
}

const FILE_EXTENSIONS: Readonly<Record<string, readonly string[]>> = {
  'application/pdf': ['pdf'],
  'image/jpeg': ['jpg', 'jpeg'],
  'image/png': ['png'],
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': ['docx'],
  'message/rfc822': ['eml'],
};

function fileType(metadata: ReturnType<typeof triageMetadata>): TriageResult['fileTypeStatus'] {
  if (!metadata.mimeType) return 'missing';
  const extensions = FILE_EXTENSIONS[metadata.mimeType];
  if (!extensions || (metadata.sourceType === 'gmail' && metadata.mimeType !== 'message/rfc822')) return 'unsupported';
  // A Gmail title is a subject, not an attachment filename. No inference is made
  // about attachment MIME types from the message itself.
  if (metadata.mimeType === 'message/rfc822' && metadata.sourceType === 'gmail') return 'supported';
  const extension = /\.([a-z][a-z0-9]{0,10})$/u.exec(metadata.fileNameForType)?.[1];
  return extension && !extensions.includes(extension) ? 'mismatch' : 'supported';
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
  const metadata = triageMetadata(input);
  const values = [metadata.title, metadata.filename];
  const matched = RULES.find((rule) => values.some((value) => rule.pattern.test(value)));
  const matchedInFilename = matched?.pattern.test(metadata.filename) ?? false;
  const matchedInTitle = matched?.pattern.test(metadata.title) ?? false;
  const allowed = new Set(normalizeSenderAllowlist(allowlist));
  const senderStatus = input.sourceType !== 'gmail' ? 'not_applicable'
    : metadata.senderDomain === null ? 'invalid' : allowed.has(metadata.senderDomain) ? 'allowlisted' : 'unlisted';
  const fileTypeStatus = fileType(metadata);
  const reviewReasons = [
    ...(senderStatus === 'unlisted' ? ['sender_not_allowlisted'] : senderStatus === 'invalid' ? ['sender_address_unverified'] : []),
    ...(fileTypeStatus === 'supported' ? [] : [fileTypeStatus === 'missing' ? 'file_type_missing'
      : fileTypeStatus === 'unsupported' ? 'file_type_unsupported' : 'file_type_mismatch']),
    ...(!metadata.title && !metadata.filename ? ['document_metadata_missing'] : []),
    ...(!matched ? ['no_supported_document_keywords'] : []),
  ];
  return {
    category: matched && fileTypeStatus === 'supported' ? 'paperwork' : 'uncertain', documentTypeHint: matched?.type ?? null,
    priority: values.some((value) => /(?:\boverdue\b|\bexpires?\b|\bdue\s+date\b|अंतिम\s+तारीख|समाप्ति|बकाया)/iu.test(value)) ? 'high' : 'normal',
    senderStatus, senderDomain: metadata.senderDomain, fileTypeStatus,
    reasons: [...(matched ? [matched.reason] : ['no_supported_document_keywords']),
      ...(matchedInTitle ? ['title_keywords'] : []), ...(matchedInFilename ? ['filename_keywords'] : []),
      ...(fileTypeStatus === 'supported' ? ['supported_file_type'] : []),
      ...(senderStatus === 'allowlisted' ? ['exact_sender_domain_allowlist_match'] : [])],
    reviewReasons,
  };
}
