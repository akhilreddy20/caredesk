import {
  vehicleDisplayLast4, type DraftContext, type DraftFacts, type DraftFieldSources, type DraftMoney,
  type DraftSlot, type DraftSource, type DraftWarningCode, type ExtractionOutput, type ItemStatus, type SourceType,
} from '@caredesk/shared';
import { transliterate } from 'transliteration';
import { maskSensitiveText } from '../common/privacy';
import { exactSenderDomain, normalizeProvider, PROVIDER_PROFILES } from '../extraction/provider-profiles';

export interface DraftContextRecord {
  itemId: string;
  userId: string;
  title: string;
  externalLink: string;
  sourceType: SourceType;
  contentVersion: string;
  correctionVersion: number;
  current: boolean;
  status: ItemStatus;
  fields: ExtractionOutput | null;
  memberId: string | null;
  coveredMemberIds: string[];
  /** Only current, owned policy targets of receipt/notice links. */
  policyIds: string[];
  emailSender: string | null;
  emailExcerpt: string | null;
}

const POLICY_TYPES = new Set<ExtractionOutput['doc_type']>(['health_insurance', 'term_insurance', 'motor_insurance']);
const NOTICE_OR_RECEIPT = new Set<ExtractionOutput['doc_type']>(['renewal_notice', 'premium_receipt']);
const EMAIL = /[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z]{2,}/giu;
const CONTACT_LABEL = /^(?:(?:provider|insurer|renewal|customer\s+(?:care|support|service)|support|helpdesk)(?:\s+(?:contact|e-?mail|address))*|contact\s+e-?mail|(?:बीमा\s*कंपनी|बीमाकर्ता|प्रदाता|नवीनीकरण|ग्राहक\s*(?:सेवा|सहायता)|सहायता)(?:\s+(?:ई[ -]?मेल|ईमेल|संपर्क))*)\s*[:：]\s*(.+)$/iu;

const clean = (value: string): string => maskSensitiveText(value.replace(/[\u0000-\u001f\u007f]/gu, ' ').trim());
const nameKey = (value: string): string => transliterate(value).normalize('NFKD').replace(/\p{M}/gu, '')
  .toLocaleLowerCase('en-IN').replace(/[^\p{L}\p{N}]/gu, '');
const providerKey = (value: string): string => PROVIDER_PROFILES.find((profile) => profile.names
  .some((name) => normalizeProvider(name) === normalizeProvider(value)))?.id ?? normalizeProvider(value);

function emptyFacts(docType: DraftFacts['docType'] = 'other'): DraftFacts {
  return { docType, holder: null, provider: null, providerContact: null, policyLast4: null, expiryDate: null,
    dueDate: null, lastPremium: null, paymentAmount: null, vehicleLast4: null };
}

function source(record: DraftContextRecord): DraftSource {
  let externalLink = '';
  try {
    const url = new URL(record.externalLink);
    if (url.protocol === 'https:' && ['drive.google.com', 'docs.google.com', 'mail.google.com'].includes(url.hostname)
      && !url.username && !url.password) externalLink = url.toString();
  } catch { /* The app's owned document route remains available without an external URL. */ }
  return { itemId: record.itemId, title: clean(record.title), externalLink, sourceType: record.sourceType,
    docType: record.fields?.doc_type ?? null, contentVersion: record.contentVersion,
    correctionVersion: record.correctionVersion, current: record.current,
    needsReview: record.status !== 'done' || !record.fields || record.fields.confidence < 0.7 };
}

function usable(record: DraftContextRecord): record is DraftContextRecord & { fields: ExtractionOutput } {
  return record.current && record.status === 'done' && !!record.fields && record.fields.confidence >= 0.7;
}

interface Candidate<T> { record: DraftContextRecord; value: T }
function emails(value: string): string[] {
  return [...value.matchAll(EMAIL)].map((match) => match[0]).filter((email) => {
    const local = email.slice(0, email.lastIndexOf('@')).split('+')[0]!.replace(/[._-]/gu, '').toLowerCase();
    return !['noreply', 'donotreply', 'noreplies', 'donotrespond'].includes(local);
  });
}

function contactCandidates(records: DraftContextRecord[], provider: string | null): Candidate<string>[] {
  const explicit: Candidate<string>[] = [];
  const senders: Candidate<string>[] = [];
  for (const record of records) {
    if (!usable(record)) continue;
    // A link alone does not make a contradictory provider's address a recipient.
    if (provider && record.fields.provider && providerKey(record.fields.provider) !== providerKey(provider)) continue;
    const snippets = [record.emailExcerpt?.slice(0, 1500) ?? '', ...record.fields.evidence.map((entry) => entry.quote)];
    for (const snippet of snippets) for (const line of snippet.split(/\r?\n/u)) {
      const label = CONTACT_LABEL.exec(line.trim());
      if (label) for (const email of emails(label[1]!)) explicit.push({ record, value: email });
    }
    // Sender metadata is a fallback only for an exact, locally configured provider domain.
    // This is provenance, not proof of email authentication; drafts still need human review.
    const profile = provider ? PROVIDER_PROFILES.find((entry) => entry.id === providerKey(provider)) : undefined;
    const domain = exactSenderDomain(record.emailSender ?? undefined);
    const found = emails(record.emailSender ?? '');
    if (record.sourceType === 'gmail' && profile && domain && profile.senderDomains.includes(domain) && found.length === 1) {
      senders.push({ record, value: found[0]! });
    }
  }
  return explicit.length ? explicit : senders;
}

/** Assemble facts from a bounded owned policy cluster, without generating or fetching content. */
export function buildDraftContext(
  userId: string, rootId: string, records: DraftContextRecord[], options: { truncated?: boolean } = {},
): DraftContext {
  const owned = records.filter((record) => record.userId === userId);
  const root = owned.find((record) => record.itemId === rootId);
  if (!root) throw new Error('The draft root must belong to the requested account.');
  const warnings = new Set<DraftWarningCode>();
  if (options.truncated) warnings.add('linked_records_truncated');
  const fieldSources: DraftFieldSources = {};
  const result = (facts: DraftFacts, selected: DraftContextRecord[]): DraftContext => ({
    facts, sources: selected.map(source), fieldSources, warnings: [...warnings],
  });
  if (!root.current) {
    warnings.add('source_outdated');
    return result(emptyFacts(), [root]);
  }
  if (!usable(root)) {
    warnings.add('source_needs_review');
    return result(emptyFacts(), [root]);
  }

  let policy: DraftContextRecord | undefined;
  if (POLICY_TYPES.has(root.fields.doc_type)) policy = root;
  else if (NOTICE_OR_RECEIPT.has(root.fields.doc_type)) {
    const ids = [...new Set(root.policyIds)];
    const candidates = owned.filter((record) => ids.includes(record.itemId) && record.current
      && record.fields && POLICY_TYPES.has(record.fields.doc_type));
    if (ids.length > 1) {
      warnings.add('ambiguous_policy');
      fieldSources.doc_type = [root.itemId];
      return result(emptyFacts(root.fields.doc_type), [root, ...candidates.sort((a, b) => a.itemId.localeCompare(b.itemId))]);
    }
    policy = candidates[0];
    if (policy && !usable(policy)) { warnings.add('source_needs_review'); policy = undefined; }
  }

  const selected = new Map<string, DraftContextRecord>([[root.itemId, root]]);
  if (policy) {
    selected.set(policy.itemId, policy);
    for (const record of owned) {
      if (!record.current || !record.fields || !NOTICE_OR_RECEIPT.has(record.fields.doc_type)
        || !record.policyIds.includes(policy.itemId)) continue;
      if (new Set(record.policyIds).size !== 1) { warnings.add('ambiguous_policy'); continue; }
      selected.set(record.itemId, record);
    }
  }
  const ordered = [...selected.values()].sort((a, b) =>
    (a.itemId === rootId ? -1 : b.itemId === rootId ? 1 : a.itemId === policy?.itemId ? -1
      : b.itemId === policy?.itemId ? 1 : a.itemId.localeCompare(b.itemId)));
  const trusted = ordered.filter(usable);
  if (trusted.length !== ordered.length) warnings.add('source_needs_review');
  const anchor = policy && usable(policy) ? policy : root;
  const facts = emptyFacts(anchor.fields!.doc_type);
  fieldSources.doc_type = [anchor.itemId];

  // A bounded inventory must never label a partially inspected receipt as "last".
  if (options.truncated) {
    warnings.add('linked_records_truncated');
    return result(facts, ordered);
  }

  const prioritize = (list: typeof trusted) => [...list].sort((a, b) =>
    (a.itemId === anchor.itemId ? -1 : b.itemId === anchor.itemId ? 1 : a.itemId === rootId ? -1
      : b.itemId === rootId ? 1 : a.itemId.localeCompare(b.itemId)));
  const values = <T>(list: typeof trusted, extract: (entry: ExtractionOutput, record: DraftContextRecord) => T | null | undefined): Candidate<T>[] =>
    prioritize(list).flatMap((record) => {
      const value = extract(record.fields, record);
      return value === null || value === undefined ? [] : [{ record, value }];
    });
  const choose = <T>(slot: DraftSlot, candidates: Candidate<T>[], warning: DraftWarningCode,
    key: (value: T, record: DraftContextRecord) => string = (value) => JSON.stringify(value)): T | null => {
    if (!candidates.length) return null;
    fieldSources[slot] = [...new Set(candidates.map((entry) => entry.record.itemId))];
    if (new Set(candidates.map((entry) => key(entry.value, entry.record))).size !== 1) {
      warnings.add(warning);
      return null;
    }
    return candidates[0]!.value;
  };

  // Covered family members may differ from the policy holder. Do not substitute one for the other.
  const holderRecords = trusted.filter((record) => !policy?.memberId || !record.memberId
    || record.memberId === policy.memberId || !policy.coveredMemberIds.includes(record.memberId));
  facts.holder = choose('holder', values(holderRecords, (entry) => entry.person_name ? clean(entry.person_name) : null),
    'conflicting_holder', (value, record) => record.memberId ? `member:${record.memberId}` : `name:${nameKey(value)}`);
  facts.provider = choose('provider', values(trusted, (entry) => entry.provider ? clean(entry.provider) : null),
    'conflicting_provider', providerKey);
  facts.policyLast4 = choose('reference_last4', values(trusted, (entry) => entry.reference_last4),
    'conflicting_reference', (value) => value.toLocaleUpperCase('en-IN'));

  // Contradictory identity facts make the association itself uncertain. Do not
  // attach another policy's receipt, payment request or contact to this draft.
  if (['conflicting_holder', 'conflicting_provider', 'conflicting_reference']
    .some((warning) => warnings.has(warning as DraftWarningCode))) return result(facts, ordered);

  const expiryRecords = trusted.filter((record) => record.fields.doc_type !== 'premium_receipt');
  facts.expiryDate = choose('expiry_date', values(expiryRecords, (entry) => entry.expiry_date), 'conflicting_expiry_date');
  const payable = trusted.filter((record) => ['renewal_notice', 'utility_bill'].includes(record.fields.doc_type));
  facts.dueDate = choose('due_date', values(payable, (entry) => entry.due_date), 'conflicting_due_date');
  const moneyKey = (value: DraftMoney) => `${value.currency}:${value.value}`;
  facts.paymentAmount = choose('payment_amount', values(payable, (entry) => entry.amount), 'conflicting_payment_amount', moneyKey);

  const receipts = trusted.filter((record) => record.fields.doc_type === 'premium_receipt' && record.fields.amount);
  if (receipts.some((record) => !record.fields.issue_date)) {
    warnings.add('receipt_date_missing');
    fieldSources.last_premium = receipts.map((record) => record.itemId);
  } else if (receipts.length) {
    const latest = receipts.map((record) => record.fields.issue_date!).sort().at(-1)!;
    facts.lastPremium = choose('last_premium', values(receipts.filter((record) => record.fields.issue_date === latest),
      (entry) => entry.amount), 'conflicting_last_premium', moneyKey);
  }
  // A quoted policy premium or a notice is never relabelled as a payment receipt.
  const contact = warnings.has('conflicting_provider') ? [] : contactCandidates(trusted, facts.provider);
  facts.providerContact = choose('provider_contact', contact, 'conflicting_contact', (value) => value.toLowerCase());
  const vehicle = values(trusted, (entry) => vehicleDisplayLast4(entry.vehicle_reg));
  // A suffix is a display value only; it never establishes which policy was linked.
  if (vehicle.length && new Set(vehicle.map((entry) => entry.value)).size === 1) {
    facts.vehicleLast4 = vehicle[0]!.value;
    fieldSources.vehicle_last4 = [...new Set(vehicle.map((entry) => entry.record.itemId))];
  }
  return result(facts, ordered);
}
