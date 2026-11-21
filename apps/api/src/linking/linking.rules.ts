import { formatIndianDate, vehicleMatchIdentity, type ExtractionOutput, type FamilyMember } from '@caredesk/shared';
import { transliterate } from 'transliteration';

export interface LinkDocument {
  itemId: string;
  userId: string;
  memberId: string | null;
  sourceType: 'drive' | 'gmail';
  fields: ExtractionOutput;
  coveredMemberIds: string[];
  status?: string;
}

export interface LinkConflict {
  kind: 'expiry_date' | 'amount';
  itemIds: string[];
  detail: string;
  left: string | number;
  right: string | number;
}

export interface ProposedLink {
  fromItemId: string;
  toItemId: string | null;
  toMemberId: string | null;
  relation: 'renewal_notice_for' | 'receipt_for' | 'report_for' | 'duplicate_of';
  score: number;
  reason: string;
  conflicts: LinkConflict[];
}

const POLICY_TYPES = new Set<ExtractionOutput['doc_type']>(['health_insurance', 'term_insurance', 'motor_insurance']);
const PROVIDER_BOILERPLATE = new Set(['the', 'and', 'insurance', 'insurer', 'assurance', 'company', 'corporation', 'co', 'limited', 'ltd', 'private', 'pvt', 'inc']);
const PRODUCT_BOILERPLATE = new Set([
  'a', 'an', 'the', 'and', 'or', 'for', 'of', 'to', 'by', 'on', 'from', 'with', 'in', 'at', 'is', 'are',
  'this', 'that', 'has', 'have', 'its', 'your', 'their', 'our', 'been', 'was', 'will', 'under', 'per',
  'policy', 'insurance', 'insured', 'insurer', 'premium', 'receipt', 'notice', 'renewal', 'renew',
  'payment', 'paid', 'payable', 'due', 'amount', 'total', 'inr', 'rs', 'rupees', 'dated', 'date',
  'issue', 'issued', 'expiry', 'expires', 'expiring', 'valid', 'until', 'through', 'period', 'year',
  'annual', 'health', 'life', 'term', 'motor', 'vehicle', 'family', 'floater', 'individual', 'member',
  'plan', 'product', 'provides', 'cover', 'covers', 'covered', 'coverage', 'sum', 'assured', 'against',
  'comprehensive', 'protection', 'renewed', 'confirmation', 'confirmed', 'received', 'document',
  'certificate', 'please', 'before', 'after', 'number', 'reference',
  'january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december',
  'jan', 'feb', 'mar', 'apr', 'jun', 'jul', 'aug', 'sep', 'sept', 'oct', 'nov', 'dec',
]);

function normalizedTokens(value: string): string[] {
  return transliterate(value.replace(/([a-z])([A-Z])/g, '$1 $2')).normalize('NFKD')
    .replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(/\s+/).filter(Boolean);
}

/** Legal suffixes do not change an insurer; generic names alone cannot identify one. */
function providerMatch(left: string | null, right: string | null): number {
  if (!left || !right) return 0;
  const a = normalizedTokens(left).filter((token) => !PROVIDER_BOILERPLATE.has(token));
  const b = normalizedTokens(right).filter((token) => !PROVIDER_BOILERPLATE.has(token));
  const aCompact = a.join('');
  const bCompact = b.join('');
  if (!aCompact || !bCompact) return 0;
  if (a.every((token) => ['life', 'health', 'general', 'motor'].includes(token))
    || b.every((token) => ['life', 'health', 'general', 'motor'].includes(token))) return 0;
  if (aCompact === bCompact) return 1;
  // Accommodates an abbreviated registered company name, but not "Life" vs "SBI Life".
  const short = a.length <= b.length ? a : b;
  const long = a.length <= b.length ? b : a;
  return short.join('').length >= 6 && short.every((token, index) => token === long[index])
    && long.slice(short.length).every((token) => token === 'allied') ? 0.94 : 0;
}

function samePerson(source: LinkDocument, policy: LinkDocument): boolean {
  return !!source.memberId && (source.memberId === policy.memberId || policy.coveredMemberIds.includes(source.memberId));
}

function hasContradiction(source: LinkDocument, policy: LinkDocument): boolean {
  const aVehicle = vehicleMatchIdentity(source.fields);
  const bVehicle = vehicleMatchIdentity(policy.fields);
  if (aVehicle && bVehicle && aVehicle !== bVehicle) return true;
  // Two visible suffixes are not evidence of the same vehicle. A legacy or
  // incomplete record needs its full source reprocessed before auto-linking.
  if (source.fields.vehicle_reg && policy.fields.vehicle_reg && (!aVehicle || !bVehicle)) return true;
  if (source.memberId && policy.memberId && !samePerson(source, policy)) return true;
  const aReference = source.fields.reference_last4?.toUpperCase();
  const bReference = policy.fields.reference_last4?.toUpperCase();
  return !!aReference && !!bReference && aReference !== bReference;
}

function productSimilarity(source: LinkDocument, policy: LinkDocument): number {
  const ignored = new Set(PRODUCT_BOILERPLATE);
  for (const value of [
    source.fields.provider, policy.fields.provider,
    source.fields.person_name, policy.fields.person_name,
    ...source.fields.covered_persons, ...policy.fields.covered_persons,
  ]) {
    if (value) for (const token of normalizedTokens(value)) ignored.add(token);
  }
  const distinctive = (summary: string) => new Set(normalizedTokens(summary)
    .filter((token) => /^[a-z]{3,}$/.test(token) && !ignored.has(token)));
  const a = distinctive(source.fields.summary);
  const b = distinctive(policy.fields.summary);
  const common = [...a].filter((token) => b.has(token));
  // "Health policy" alone is not a product name. Require a distinctive shared word.
  if (!common.length || !common.some((token) => token.length >= 5)) return 0;
  return 2 * common.length / (a.size + b.size);
}

interface Candidate { policy: LinkDocument; score: number; reason: string }

function candidate(source: LinkDocument, policy: LinkDocument): Candidate | null {
  if (source.userId !== policy.userId || source.itemId === policy.itemId || hasContradiction(source, policy)) return null;
  const providerScore = providerMatch(source.fields.provider, policy.fields.provider);
  if (!providerScore) return null;
  const reference = source.fields.reference_last4?.toUpperCase();
  if (reference && Array.from(reference).length === 4 && reference === policy.fields.reference_last4?.toUpperCase()) {
    return {
      policy, score: providerScore === 1 ? 0.99 : 0.96,
      reason: 'The provider and masked reference suffix match, with no contradictory person or vehicle.',
    };
  }
  if (!samePerson(source, policy)) return null;
  const product = productSimilarity(source, policy);
  if (product < 0.72) return null;
  return {
    policy, score: Math.round((0.82 + 0.08 * product + 0.02 * providerScore) * 10000) / 10000,
    reason: 'The provider, assigned family member, and distinctive product words match.',
  };
}

function usable(doc: LinkDocument): boolean {
  return doc.fields.confidence >= 0.7 && (!doc.status || doc.status === 'done');
}

function reliable(doc: LinkDocument): boolean {
  // Missing or uncertain fields require review before creating a financial conflict.
  return usable(doc) && doc.status !== 'needs_review';
}

function daysBetween(left: string, right: string): number {
  return (Date.parse(`${right}T00:00:00Z`) - Date.parse(`${left}T00:00:00Z`)) / 86_400_000;
}

/** Temporal evidence for already-linked records; no missing date is inferred.
 * Prefer the explicit due date, then expiry, allowing payment 90 days before to
 * 30 days after. A known notice issue date remains a lower bound. Without a
 * due/expiry date, the original 0–90 days after issue window is used instead.
 */
export function sameRenewalCycle(receipt: LinkDocument, notice: LinkDocument): boolean {
  const paid = receipt.fields.issue_date;
  const sent = notice.fields.issue_date;
  if (!paid || receipt.userId !== notice.userId) return false;
  const sinceIssue = sent ? daysBetween(sent, paid) : null;
  if (sinceIssue !== null && (!Number.isFinite(sinceIssue) || sinceIssue < 0)) return false;
  const anchor = notice.fields.due_date ?? notice.fields.expiry_date;
  if (anchor) {
    const fromAnchor = daysBetween(anchor, paid);
    return Number.isFinite(fromAnchor) && fromAnchor >= -90 && fromAnchor <= 30;
  }
  return sinceIssue !== null && sinceIssue <= 90;
}

function expiryConflicts(source: LinkDocument, policy: LinkDocument): LinkConflict[] {
  const emailDate = source.fields.expiry_date;
  const policyDate = policy.fields.expiry_date;
  if (!reliable(source) || !reliable(policy) || !emailDate || !policyDate || emailDate === policyDate) return [];
  return [{
    kind: 'expiry_date', itemIds: [source.itemId, policy.itemId], left: emailDate, right: policyDate,
    detail: `The renewal notice states an expiry of ${formatIndianDate(emailDate)}, while the linked policy states ${formatIndianDate(policyDate)}. Confirm the correct expiry with the insurer.`,
  }];
}

/** Pure and deterministic: ambiguous policies stay unlinked rather than choosing a suffix collision. */
export function buildLinks(docs: LinkDocument[], members?: FamilyMember[]): ProposedLink[] {
  const current = docs.filter(usable).sort((left, right) => left.itemId.localeCompare(right.itemId));
  const policies = current.filter((doc) => doc.sourceType === 'drive' && POLICY_TYPES.has(doc.fields.doc_type));
  const links: ProposedLink[] = [];
  const byId = new Map(current.map((doc) => [doc.itemId, doc]));
  for (const source of current) {
    if (source.fields.doc_type === 'lab_report' && source.memberId) {
      const ownedMember = !members || members.some((member) => member.id === source.memberId && member.userId === source.userId);
      if (ownedMember) links.push({
        fromItemId: source.itemId, toItemId: null, toMemberId: source.memberId,
        relation: 'report_for', score: source.fields.confidence,
        reason: 'The report is assigned to this family member through matching family names and aliases.', conflicts: [],
      });
      continue;
    }
    if (source.sourceType !== 'gmail' || !['renewal_notice', 'premium_receipt'].includes(source.fields.doc_type)) continue;
    const ranked = policies.map((policy) => candidate(source, policy))
      .filter((entry): entry is Candidate => entry !== null)
      .sort((left, right) => right.score - left.score || left.policy.itemId.localeCompare(right.policy.itemId));
    const best = ranked[0];
    if (!best || (ranked[1] && best.score - ranked[1].score < 0.05)) continue;
    const notice = source.fields.doc_type === 'renewal_notice';
    links.push({
      fromItemId: source.itemId, toItemId: best.policy.itemId, toMemberId: null,
      relation: notice ? 'renewal_notice_for' : 'receipt_for', score: best.score, reason: best.reason,
      conflicts: notice ? expiryConflicts(source, best.policy) : [],
    });
  }
  for (const link of links.filter((entry) => entry.relation === 'receipt_for')) {
    const receipt = byId.get(link.fromItemId)!;
    if (!reliable(receipt) || !receipt.fields.amount) continue;
    for (const noticeLink of links.filter((entry) => entry.relation === 'renewal_notice_for' && entry.toItemId === link.toItemId)) {
      const notice = byId.get(noticeLink.fromItemId)!;
      if (!reliable(notice) || !notice.fields.amount || !sameRenewalCycle(receipt, notice)) continue;
      const paid = receipt.fields.amount;
      const due = notice.fields.amount;
      if (paid.currency !== due.currency || Math.abs(paid.value - due.value) < 0.005) continue;
      link.conflicts.push({
        kind: 'amount', itemIds: [receipt.itemId, notice.itemId], left: paid.value, right: due.value,
        detail: `The receipt records ${paid.currency} ${paid.value.toLocaleString('en-IN')}, while the linked renewal notice requests ${due.currency} ${due.value.toLocaleString('en-IN')} for the same renewal period. Confirm the amount with the insurer.`,
      });
    }
  }
  return links;
}
