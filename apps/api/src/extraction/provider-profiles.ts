import type { ExtractionOutput } from '@caredesk/shared';

export type ProfileField = Exclude<ExtractionOutput['evidence'][number]['field'], 'doc_type' | 'summary' | 'confidence' | 'amount.value' | 'amount.currency'>;
export interface ProviderProfile {
  id: string;
  name: string;
  names: readonly string[];
  senderDomains: readonly string[];
  documentTypes: readonly ExtractionOutput['doc_type'][];
  anchors: Partial<Record<ProfileField, readonly string[]>>;
  layoutHints: { nextLineValue: boolean; maximumLineGap: 1 };
}

/** Versioned local configuration, not downloaded templates or executable user rules. */
export const PROVIDER_PROFILES: readonly ProviderProfile[] = [
  {
    id: 'star-health', name: 'Star Health', names: ['Star Health', 'Star Health and Allied Insurance', 'Star Health and Allied Insurance Co Ltd'],
    senderDomains: ['starhealth.in'], documentTypes: ['health_insurance', 'renewal_notice', 'premium_receipt'],
    anchors: { person_name: ['Name of Proposer', 'Name of the Insured'], expiry_date: ['Policy End Date', 'Cover Ends On'],
      coverage_start_date: ['Policy Start Date'], due_date: ['Renewal Payment Date'], amount: ['Total Premium Including GST', 'Total Premium Incl. GST'],
      reference_last4: ['Policy Identifier'] }, layoutHints: { nextLineValue: true, maximumLineGap: 1 },
  },
  {
    id: 'hdfc-ergo', name: 'HDFC ERGO', names: ['HDFC ERGO', 'HDFC ERGO General Insurance'],
    senderDomains: ['hdfcergo.com'], documentTypes: ['motor_insurance', 'health_insurance', 'renewal_notice', 'premium_receipt'],
    anchors: { person_name: ['Name of Insured'], expiry_date: ['Risk End Date'], coverage_start_date: ['Risk Start Date'],
      amount: ['Total Premium With GST'], reference_last4: ['Policy No.'], vehicle_reg: ['Registration Mark'] },
    layoutHints: { nextLineValue: true, maximumLineGap: 1 },
  },
  {
    id: 'lic', name: 'LIC', names: ['LIC', 'Life Insurance Corporation of India'],
    senderDomains: ['licindia.in'], documentTypes: ['term_insurance', 'renewal_notice', 'premium_receipt'],
    anchors: { person_name: ['Name of Life Assured'], due_date: ['Next Premium Due Date'], coverage_start_date: ['Date of Commencement'],
      amount: ['Instalment Premium'], reference_last4: ['Policy Number'] }, layoutHints: { nextLineValue: true, maximumLineGap: 1 },
  },
  {
    id: 'sbi-bank', name: 'State Bank of India', names: ['State Bank of India', 'SBI Bank'],
    senderDomains: ['sbi.co.in'], documentTypes: ['other'],
    anchors: { person_name: ['Account Holder Name'], reference_last4: ['Account Number'],
      due_date: ['Payment Due Date'], amount: ['Total Amount Due'] },
    layoutHints: { nextLineValue: true, maximumLineGap: 1 },
  },
  {
    id: 'bescom', name: 'BESCOM', names: ['BESCOM', 'Bangalore Electricity Supply Company'],
    senderDomains: ['bescom.karnataka.gov.in'], documentTypes: ['utility_bill'],
    anchors: { person_name: ['Consumer Name'], issue_date: ['Bill Date'], due_date: ['Last Date for Payment'],
      amount: ['Net Amount Due'], reference_last4: ['Account ID', 'RR Number'] }, layoutHints: { nextLineValue: true, maximumLineGap: 1 },
  },
  {
    id: 'parivahan', name: 'Transport Department', names: ['Transport Department', 'Transport Department Telangana', 'Parivahan', 'Ministry of Road Transport and Highways'],
    senderDomains: ['parivahan.gov.in'], documentTypes: ['rc', 'puc', 'driving_licence'],
    anchors: { person_name: ['Registered Owner'], expiry_date: ['Registration Valid Upto', 'Non-Transport Valid Till'],
      issue_date: ['Date of Registration'], vehicle_reg: ['Registration Mark', 'Registration No.'], reference_last4: ['Licence Number', 'DL Number'] },
    layoutHints: { nextLineValue: true, maximumLineGap: 1 },
  },
];

export function exactSenderDomain(sender: string | undefined): string | null {
  if (!sender || /[\r\n]/u.test(sender)) return null;
  const trimmed = sender.trim();
  const mailbox = /^(?:[^<>]*<([^<>]+)>|([^<>\s]+))$/u.exec(trimmed);
  const address = mailbox?.[1] ?? mailbox?.[2];
  if (!address || !/^[^\s@,;<>]+@[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z]{2,}$/iu.test(address)) return null;
  return address.slice(address.lastIndexOf('@') + 1).toLowerCase();
}

export function normalizeProvider(value: string): string { return value.normalize('NFKC').toLocaleLowerCase('en-IN').replace(/[^\p{L}\p{N}]/gu, ''); }

export function identifyProvider(text: string, sender?: string): { profile: ProviderProfile | null; source: 'body' | 'sender' | null } {
  const lines = text.split(/\r?\n|[;|]/u).map((line) => line.trim());
  const providers = lines.map((line) => line.replace(/^(?:provider|insurer|insurance company|प्रदाता|बीमा कंपनी)\s*[:：]\s*/iu, ''));
  const matches = PROVIDER_PROFILES.filter((profile) => providers.some((line) => profile.names.some((name) => normalizeProvider(line) === normalizeProvider(name))));
  if (matches.length === 1) return { profile: matches[0]!, source: 'body' };
  if (matches.length > 1) return { profile: null, source: null };
  // An explicit different provider in the source defeats a sender-only hint.
  if (lines.some((line) => /^(?:provider|insurer|insurance company|प्रदाता|बीमा कंपनी)\s*[:：]\s*\S/iu.test(line))) return { profile: null, source: null };
  const domain = exactSenderDomain(sender);
  const fromSender = domain ? PROVIDER_PROFILES.find((profile) => profile.senderDomains.includes(domain)) : undefined;
  return { profile: fromSender ?? null, source: fromSender ? 'sender' : null };
}

export function escapePattern(value: string): string { return value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&'); }

export function profileAnchor(profile: ProviderProfile | null, field: ProfileField): RegExp | null {
  const labels = profile?.anchors[field];
  return labels?.length ? new RegExp(`^(?:${[...labels].sort((a, b) => b.length - a.length).map(escapePattern).join('|')})(?=\\s|[:：#]|$)\\s*[:：#]?\\s*`, 'iu') : null;
}
