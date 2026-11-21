import { createHash } from 'node:crypto';
import type { FamilyMember, ExtractionOutput } from '@caredesk/shared';
import { formatIndianDate, vehicleDisplayLast4, vehicleMatchIdentity } from '@caredesk/shared';
import { sameRenewalCycle, type LinkDocument, type ProposedLink } from '../linking/linking.rules';
import { maskSensitiveText } from '../common/privacy';

export type ActionKind = 'expiring' | 'overdue' | 'missing' | 'mismatch' | 'payment_due';
export type ActionSeverity = 'info' | 'warn' | 'critical';
export interface ActionText { title: string; detail: string; suggestedNextStep: string }
export interface ActionCandidate extends ActionText {
  userId: string;
  memberId: string | null;
  kind: ActionKind;
  severity: ActionSeverity;
  titleHi: string;
  detailHi: string;
  suggestedNextStepHi: string;
  dueDate: string | null;
  evidenceItemIds: string[];
  dedupeKey: string;
  templates: { en: ActionText; hi: ActionText };
  facts: { en: Record<string, string>; hi: Record<string, string> };
}
export interface ActionRuleInput {
  userId: string;
  members: FamilyMember[];
  documents: Array<LinkDocument & { inScope?: boolean }>;
  links: ProposedLink[];
  today: string;
  deferGaps?: boolean;
}

const EXPIRING = new Set(['health_insurance', 'term_insurance', 'motor_insurance', 'rc', 'puc', 'driving_licence', 'rent_agreement', 'warranty']);
const INSURANCE = new Set(['health_insurance', 'term_insurance', 'motor_insurance']);
const labels: Record<string, [string, string]> = {
  health_insurance: ['health insurance', 'स्वास्थ्य बीमा'], term_insurance: ['term insurance', 'टर्म बीमा'],
  motor_insurance: ['motor insurance', 'वाहन बीमा'], rc: ['registration certificate', 'पंजीकरण प्रमाणपत्र'],
  puc: ['PUC certificate', 'प्रदूषण प्रमाणपत्र'], driving_licence: ['driving licence', 'ड्राइविंग लाइसेंस'],
  rent_agreement: ['rent agreement', 'किराया समझौता'], warranty: ['warranty', 'वारंटी'],
};

export function indianToday(now = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
  const part = (name: string) => parts.find((entry) => entry.type === name)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')}`;
}
function day(value: string): number { return Date.parse(`${value}T00:00:00Z`) / 86_400_000; }
export function ageOn(dateOfBirth: string | null, today: string): number | null {
  if (!dateOfBirth || dateOfBirth > today) return null;
  return Number(today.slice(0, 4)) - Number(dateOfBirth.slice(0, 4)) - (today.slice(5) < dateOfBirth.slice(5) ? 1 : 0);
}
function normalizedProvider(value: string | null): string { return (value ?? '').toLocaleLowerCase().replace(/[^\p{L}\p{N}]/gu, ''); }
export function trustedDocument(document: LinkDocument): boolean {
  return document.fields.confidence >= 0.7 && (document.status === undefined || document.status === 'done');
}
export function currentCoverage(document: LinkDocument, today: string): boolean {
  const start = document.fields.coverage_start_date ?? document.fields.issue_date;
  return trustedDocument(document) && (document.status === undefined || document.status === 'done')
    && Boolean(document.fields.expiry_date && document.fields.expiry_date >= today)
    && (!start || start <= today);
}
export function coversMember(document: LinkDocument, memberId: string): boolean {
  return document.memberId === memberId || document.coveredMemberIds.includes(memberId);
}
function money(amount: ExtractionOutput['amount']): string {
  if (!amount) return 'the stated premium';
  const value = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2, minimumFractionDigits: Number.isInteger(amount.value) ? 0 : 2 }).format(amount.value);
  return amount.currency === 'INR' ? `₹${value}` : `${amount.currency} ${value}`;
}
export function renderTemplate(template: string, facts: Record<string, string>): string {
  return template.replace(/\{\{([A-Za-z]+)\}\}/g, (_match: string, key: string) => facts[key] ?? '');
}
function render(text: ActionText, facts: Record<string, string>): ActionText {
  return { title: renderTemplate(text.title, facts), detail: renderTemplate(text.detail, facts), suggestedNextStep: renderTemplate(text.suggestedNextStep, facts) };
}
function make(input: Omit<ActionCandidate, keyof ActionText | 'titleHi' | 'detailHi' | 'suggestedNextStepHi'>): ActionCandidate {
  const facts = {
    en: Object.fromEntries(Object.entries(input.facts.en).map(([key, value]) => [key, maskSensitiveText(value)])),
    hi: Object.fromEntries(Object.entries(input.facts.hi).map(([key, value]) => [key, maskSensitiveText(value)])),
  };
  const en = render(input.templates.en, facts.en);
  const hi = render(input.templates.hi, facts.hi);
  return { ...input, facts, ...en, titleHi: hi.title, detailHi: hi.detail, suggestedNextStepHi: hi.suggestedNextStep, evidenceItemIds: [...new Set(input.evidenceItemIds)].sort() };
}
function digest(value: unknown): string { return createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 20); }

function newerPolicyExists(document: LinkDocument, documents: LinkDocument[], today: string): boolean {
  const fields = document.fields;
  if (!INSURANCE.has(fields.doc_type) || !fields.provider || !fields.reference_last4 || !fields.issue_date || !fields.expiry_date) return false;
  const vehicle = vehicleMatchIdentity(fields);
  return documents.some((other) => {
    const otherVehicle = vehicleMatchIdentity(other.fields);
    const sameVehicle = vehicle !== null && vehicle === otherVehicle;
    const vehiclePresent = Boolean(fields.vehicle_reg || fields.vehicle_match_key || other.fields.vehicle_reg || other.fields.vehicle_match_key);
    // The same person can own several vehicles, including registrations that
    // share the final four characters. Neither is a renewal of the other.
    if (vehiclePresent && !sameVehicle) return false;
    return other.itemId !== document.itemId && currentCoverage(other, today)
      && other.fields.doc_type === fields.doc_type && normalizedProvider(other.fields.provider) === normalizedProvider(fields.provider)
      && other.fields.reference_last4 === fields.reference_last4 && Boolean(other.fields.issue_date && other.fields.issue_date > fields.issue_date!)
      && Boolean(other.fields.expiry_date && other.fields.expiry_date > fields.expiry_date!)
      && ((document.memberId !== null && other.memberId === document.memberId) || sameVehicle);
  });
}
function linkedReceipts(policyId: string, input: ActionRuleInput): LinkDocument[] {
  const ids = new Set(input.links.filter((link) => link.relation === 'receipt_for' && link.toItemId === policyId && link.score >= 0.7).map((link) => link.fromItemId));
  return input.documents.filter((document) => ids.has(document.itemId) && trustedDocument(document)
    && document.status !== 'needs_review' && document.fields.doc_type === 'premium_receipt');
}
function hasLaterReceipt(document: LinkDocument, input: ActionRuleInput): boolean {
  const expiry = document.fields.expiry_date;
  return Boolean(expiry && linkedReceipts(document.itemId, input).some((receipt) => receipt.fields.issue_date
    && receipt.fields.issue_date >= expiry && receipt.fields.issue_date <= input.today));
}
function hasMatchingPayment(notice: LinkDocument, input: ActionRuleInput): boolean {
  const policies = input.links.filter((link) => link.relation === 'renewal_notice_for' && link.fromItemId === notice.itemId && link.toItemId && link.score >= 0.7).map((link) => link.toItemId!);
  return policies.some((policyId) => linkedReceipts(policyId, input).some((receipt) => {
    const issued = receipt.fields.issue_date;
    if (!issued || issued > input.today || !sameRenewalCycle(receipt, notice)) return false;
    const due = notice.fields.amount;
    const paid = receipt.fields.amount;
    return !due || Boolean(paid && paid.currency === due.currency && Math.round(paid.value * 100) === Math.round(due.value * 100));
  }));
}

/** Deterministic rules and authored wording; no model decides or phrases an action. */
export function generateActions(input: ActionRuleInput): ActionCandidate[] {
  const documents = input.documents.filter((document) => document.inScope !== false && document.userId === input.userId);
  const scoped = { ...input, documents };
  const members = new Map(input.members.filter((member) => member.userId === input.userId).map((member) => [member.id, member]));
  const candidates: ActionCandidate[] = [];
  for (const document of documents) {
    if (!trustedDocument(document)) continue;
    const fields = document.fields;
    const member = document.memberId ? members.get(document.memberId) : undefined;
    const person = member?.name ?? 'Unassigned family member';
    const personHi = member?.name ?? 'अभी तय नहीं किया गया सदस्य';
    const [label, labelHi] = labels[fields.doc_type] ?? ['document', 'दस्तावेज़'];
    const facts = { person, document: label, date: formatIndianDate(fields.expiry_date) };
    const factsHi = { ...facts, person: personHi, document: labelHi };
    if (EXPIRING.has(fields.doc_type) && fields.expiry_date && !newerPolicyExists(document, documents, input.today)) {
      const days = day(fields.expiry_date) - day(input.today);
      if (days >= 0 && days <= 45) {
        candidates.push(make({
          userId: input.userId, memberId: document.memberId, kind: 'expiring', severity: days <= 7 ? 'critical' : 'warn',
          dueDate: fields.expiry_date, evidenceItemIds: [document.itemId], dedupeKey: `expiring:${input.userId}:${document.itemId}:${fields.expiry_date}`,
          templates: {
            en: { title: '{{person}}: {{document}} expires soon', detail: 'The connected {{document}} records an expiry date of {{date}}.', suggestedNextStep: 'Review the document and arrange renewal before {{date}}.' },
            hi: { title: '{{person}}: {{document}} की अवधि जल्द समाप्त होगी', detail: 'जुड़े हुए {{document}} में समाप्ति की तारीख {{date}} दर्ज है।', suggestedNextStep: 'दस्तावेज़ जाँचें और {{date}} से पहले नवीनीकरण की व्यवस्था करें।' },
          }, facts: { en: facts, hi: factsHi },
        }));
      } else if (days < 0 && !hasLaterReceipt(document, scoped)) {
        candidates.push(make({
          userId: input.userId, memberId: document.memberId, kind: 'overdue', severity: 'critical',
          dueDate: fields.expiry_date, evidenceItemIds: [document.itemId], dedupeKey: `overdue:${input.userId}:${document.itemId}:${fields.expiry_date}`,
          templates: {
            en: { title: '{{person}}: {{document}} needs renewal review', detail: 'The recorded expiry was {{date}}. No linked renewal receipt dated on or after that expiry was found.', suggestedNextStep: 'Check renewal status with the provider and add the latest document or receipt.' },
            hi: { title: '{{person}}: {{document}} का नवीनीकरण जाँचें', detail: 'दर्ज समाप्ति की तारीख {{date}} थी। उस तारीख या उसके बाद की जुड़ी नवीनीकरण रसीद नहीं मिली।', suggestedNextStep: 'प्रदाता से नवीनीकरण की स्थिति जाँचें और नया दस्तावेज़ या रसीद जोड़ें।' },
          }, facts: { en: facts, hi: factsHi },
        }));
      }
    }
    if (fields.doc_type === 'renewal_notice' && fields.due_date && day(fields.due_date) - day(input.today) <= 45 && !hasMatchingPayment(document, scoped)) {
      const overdue = fields.due_date < input.today;
      const days = day(fields.due_date) - day(input.today);
      const paymentFacts = { person, amount: money(fields.amount), date: formatIndianDate(fields.due_date) };
      const paymentFactsHi = { ...paymentFacts, person: personHi, amount: fields.amount ? paymentFacts.amount : 'दर्ज प्रीमियम' };
      candidates.push(make({
        userId: input.userId, memberId: document.memberId, kind: 'payment_due', severity: days <= 7 ? 'critical' : 'warn',
        dueDate: fields.due_date, evidenceItemIds: [document.itemId], dedupeKey: `payment_due:${input.userId}:${document.itemId}:${fields.due_date}`,
        templates: {
          en: { title: overdue ? '{{person}}: premium payment is past due' : '{{person}}: premium payment is due', detail: 'The renewal notice requests {{amount}} by {{date}}. No matching receipt for this notice was found.', suggestedNextStep: overdue ? 'Check whether {{amount}} due on {{date}} was paid; the renewal notice is attached.' : 'Pay {{amount}} by {{date}} after checking the renewal notice and payment status.' },
          hi: { title: overdue ? '{{person}}: प्रीमियम की देय तारीख बीत गई है' : '{{person}}: प्रीमियम का भुगतान देय है', detail: 'नवीनीकरण सूचना में {{date}} तक {{amount}} माँगा गया है। इस सूचना से मेल खाने वाली रसीद नहीं मिली।', suggestedNextStep: overdue ? 'जाँचें कि {{date}} को देय {{amount}} का भुगतान हुआ था या नहीं; नवीनीकरण सूचना संलग्न है।' : 'नवीनीकरण सूचना और भुगतान की स्थिति जाँचकर {{date}} तक {{amount}} का भुगतान करें।' },
        }, facts: { en: paymentFacts, hi: paymentFactsHi },
      }));
    }
  }

  if (!input.deferGaps) {
    for (const member of members.values()) {
      const age = ageOn(member.dateOfBirth, input.today);
      if (age === null || age < 40) continue;
      const health = documents.filter((document) => document.fields.doc_type === 'health_insurance' && coversMember(document, member.id));
      if (health.some((document) => currentCoverage(document, input.today))) continue;
      candidates.push(make({
        userId: input.userId, memberId: member.id, kind: 'missing', severity: 'critical', dueDate: null,
        evidenceItemIds: health.map((document) => document.itemId), dedupeKey: `missing:${input.userId}:health_insurance:${member.id}`,
        templates: {
          en: { title: '{{person}}: current health insurance not found', detail: 'No verified current health policy covering {{person}} was found in the connected records. This does not establish that they are uninsured.', suggestedNextStep: 'Check existing coverage and add the current health policy, including family floater coverage if applicable.' },
          hi: { title: '{{person}}: वर्तमान स्वास्थ्य बीमा नहीं मिला', detail: 'जुड़े रिकॉर्ड में {{person}} को कवर करने वाली सत्यापित वर्तमान स्वास्थ्य पॉलिसी नहीं मिली। इससे यह साबित नहीं होता कि उनका बीमा नहीं है।', suggestedNextStep: 'मौजूदा कवरेज जाँचें और वर्तमान स्वास्थ्य पॉलिसी जोड़ें; लागू होने पर फैमिली फ्लोटर कवरेज भी जोड़ें।' },
        }, facts: { en: { person: member.name }, hi: { person: member.name } },
      }));
    }
    const vehicles = new Map<string, LinkDocument[]>();
    for (const document of documents) {
      const registration = vehicleMatchIdentity(document.fields);
      if (document.fields.doc_type !== 'rc' || !registration || !trustedDocument(document)
        || !vehicleDisplayLast4(document.fields.vehicle_reg)
        || (document.fields.issue_date && document.fields.issue_date > input.today)) continue;
      const group = vehicles.get(registration) ?? [];
      group.push(document); vehicles.set(registration, group);
    }
    for (const [registration, registrations] of vehicles) {
      registrations.sort((a, b) => a.itemId.localeCompare(b.itemId));
      const first = registrations[0]!;
      const last4 = vehicleDisplayLast4(first.fields.vehicle_reg)!;
      for (const type of ['motor_insurance', 'puc'] as const) {
        const related = documents.filter((document) => document.fields.doc_type === type && vehicleMatchIdentity(document.fields) === registration);
        if (related.some((document) => currentCoverage(document, input.today))) continue;
        const [label, labelHi] = labels[type]!;
        candidates.push(make({
          userId: input.userId, memberId: first.memberId, kind: 'missing', severity: 'critical', dueDate: null,
          evidenceItemIds: [...registrations.map((document) => document.itemId), ...related.map((document) => document.itemId)],
          dedupeKey: `missing:${input.userId}:${type}:${digest(registration)}`,
          templates: {
            en: { title: '{{vehicle}}: current {{document}} not found', detail: 'A registration certificate for {{vehicle}} was found, but no verified current {{document}} for that registration was found in the connected records.', suggestedNextStep: 'Check the vehicle records and add a valid {{document}} for {{vehicle}}.' },
            hi: { title: '{{vehicle}}: वर्तमान {{document}} नहीं मिला', detail: '{{vehicle}} का पंजीकरण प्रमाणपत्र मिला, लेकिन जुड़े रिकॉर्ड में इस पंजीकरण के लिए सत्यापित वर्तमान {{document}} नहीं मिला।', suggestedNextStep: 'वाहन के रिकॉर्ड जाँचें और {{vehicle}} के लिए वैध {{document}} जोड़ें।' },
          }, facts: {
            en: { vehicle: `vehicle ending ${last4}`, document: label },
            hi: { vehicle: `अंतिम चार अक्षर ${last4} वाला वाहन`, document: labelHi },
          },
        }));
      }
    }
  }

  const byId = new Map(documents.map((document) => [document.itemId, document]));
  for (const link of input.links) {
    if (link.score < 0.7) continue;
    for (const conflict of link.conflicts) {
      const involved = conflict.itemIds.map((id) => byId.get(id));
      if (involved.length < 2 || involved.some((document) => !document || !trustedDocument(document) || document.status === 'needs_review') || conflict.left === conflict.right) continue;
      const memberId = involved.find((document) => document?.memberId)?.memberId ?? null;
      const ids = [...new Set(conflict.itemIds)].sort();
      const kind = conflict.kind;
      const currency = involved.find((document) => document?.fields.amount)?.fields.amount?.currency ?? 'INR';
      const format = (value: string | number) => kind === 'expiry_date' ? formatIndianDate(String(value)) : money({ value: Number(value), currency });
      const facts = { left: format(conflict.left), right: format(conflict.right) };
      if (facts.left === '—' || facts.right === '—' || facts.left.includes('NaN') || facts.right.includes('NaN')) continue;
      candidates.push(make({
        userId: input.userId, memberId, kind: 'mismatch', severity: 'warn', dueDate: null, evidenceItemIds: ids,
        dedupeKey: `mismatch:${input.userId}:${kind}:${ids.join(':')}:${digest([conflict.left, conflict.right])}`,
        templates: kind === 'expiry_date' ? {
          en: { title: 'Linked records disagree on the expiry date', detail: 'The linked policy and renewal notice record different expiry dates: {{left}} and {{right}}.', suggestedNextStep: 'Compare both records and confirm the correct expiry date with the provider before renewing.' },
          hi: { title: 'जुड़े रिकॉर्ड में समाप्ति की तारीख अलग है', detail: 'जुड़ी पॉलिसी और नवीनीकरण सूचना में समाप्ति की तारीखें अलग हैं: {{left}} और {{right}}।', suggestedNextStep: 'दोनों रिकॉर्ड की तुलना करें और नवीनीकरण से पहले प्रदाता से सही समाप्ति की तारीख की पुष्टि करें।' },
        } : {
          en: { title: 'Receipt and renewal notice amounts differ', detail: 'The linked receipt and renewal notice record amounts of {{left}} and {{right}} in the same currency.', suggestedNextStep: 'Compare the receipt with the renewal notice and ask the provider to explain the difference.' },
          hi: { title: 'रसीद और नवीनीकरण सूचना की राशियाँ अलग हैं', detail: 'जुड़ी रसीद और नवीनीकरण सूचना में एक ही मुद्रा की राशियाँ {{left}} और {{right}} दर्ज हैं।', suggestedNextStep: 'रसीद की तुलना नवीनीकरण सूचना से करें और प्रदाता से अंतर का कारण पूछें।' },
        }, facts: { en: facts, hi: facts },
      }));
    }
  }
  const priority = { critical: 0, warn: 1, info: 2 };
  return [...new Map(candidates.map((candidate) => [candidate.dedupeKey, candidate])).values()]
    .sort((a, b) => priority[a.severity] - priority[b.severity] || (a.dueDate ?? '9999').localeCompare(b.dueDate ?? '9999') || a.dedupeKey.localeCompare(b.dedupeKey));
}
