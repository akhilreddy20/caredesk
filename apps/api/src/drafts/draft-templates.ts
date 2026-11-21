import { formatIndianDate, formatINR, vehicleDisplayLast4, type ExtractionOutput } from '@caredesk/shared';

export const DRAFT_KINDS = ['renewal_email', 'checklist', 'parent_message'] as const;
export type DraftKind = typeof DRAFT_KINDS[number];
export type DraftLanguage = 'en' | 'hi';
export interface TemplateDraft {
  kind: DraftKind;
  language: DraftLanguage;
  subject: string | null;
  text: string;
  missingFields: string[];
  protectedValues: string[];
}

const LABELS: Record<ExtractionOutput['doc_type'], [string, string]> = {
  health_insurance: ['health insurance', 'स्वास्थ्य बीमा'], term_insurance: ['term insurance', 'टर्म बीमा'],
  motor_insurance: ['motor insurance', 'वाहन बीमा'], rc: ['vehicle registration', 'वाहन पंजीकरण'],
  puc: ['pollution certificate', 'प्रदूषण प्रमाणपत्र'], driving_licence: ['driving licence', 'ड्राइविंग लाइसेंस'],
  identity: ['identity document', 'पहचान दस्तावेज़'], rent_agreement: ['rent agreement', 'किराया समझौता'],
  property_tax: ['property tax receipt', 'संपत्ति कर रसीद'], utility_bill: ['utility bill', 'यूटिलिटी बिल'],
  premium_receipt: ['premium receipt', 'प्रीमियम रसीद'], renewal_notice: ['renewal notice', 'नवीनीकरण सूचना'],
  lab_report: ['lab report', 'जाँच रिपोर्ट'], warranty: ['warranty', 'वारंटी'], other: ['document', 'दस्तावेज़'],
};

/** Facts remain literal slots. Missing values are stated explicitly, never completed by a model. */
export function renderDraft(fields: ExtractionOutput, kind: DraftKind, language: DraftLanguage): TemplateDraft {
  const hi = language === 'hi';
  const unknown = hi ? 'दर्ज नहीं है — मूल दस्तावेज़ से पुष्टि करें' : 'not recorded — confirm in the original';
  const person = fields.person_name ?? (hi ? 'परिवार के सदस्य' : 'family member');
  const provider = fields.provider ?? unknown;
  const reference = fields.reference_last4 ? `••••${fields.reference_last4}` : unknown;
  const amount = fields.amount ? (fields.amount.currency === 'INR' ? formatINR(fields.amount.value, language)
    : `${fields.amount.currency} ${new Intl.NumberFormat('en-IN').format(fields.amount.value)}`) : unknown;
  const due = fields.due_date ? formatIndianDate(fields.due_date) : unknown;
  const expiry = fields.expiry_date ? formatIndianDate(fields.expiry_date) : unknown;
  const label = LABELS[fields.doc_type][hi ? 1 : 0];
  const details = hi
    ? [`दस्तावेज़: ${label}`, `नाम: ${person}`, `प्रदाता: ${provider}`, `संदर्भ: ${reference}`,
      `दर्ज राशि: ${amount}`, `भुगतान की अंतिम तारीख: ${due}`, `समाप्ति तारीख: ${expiry}`]
    : [`Document: ${label}`, `Name: ${person}`, `Provider: ${provider}`, `Reference: ${reference}`,
      `Recorded amount: ${amount}`, `Payment due date: ${due}`, `Expiry date: ${expiry}`];
  const vehicleSuffix = vehicleDisplayLast4(fields.vehicle_reg);
  if (vehicleSuffix) details.push(hi ? `वाहन पंजीकरण के अंतिम चार अक्षर: ${vehicleSuffix}` : `Vehicle registration ending: ${vehicleSuffix}`);
  const missingFields = (['person_name', 'provider', 'reference_last4', 'amount', 'due_date', 'expiry_date'] as const)
    .filter((key) => fields[key] === null);
  let subject: string | null = null;
  let text: string;
  if (kind === 'renewal_email') {
    subject = hi ? `${label} के नवीनीकरण की जानकारी की पुष्टि` : `Please confirm renewal details for ${label}`;
    text = hi
      ? `नमस्ते,\n\nकृपया ${person} के दस्तावेज़ के नवीनीकरण की आवश्यकताओं की पुष्टि करें। जुड़े रिकॉर्ड में यह जानकारी है:\n\n${details.join('\n')}\n\nकिसी भी भुगतान से पहले देय राशि, अंतिम तारीख और वर्तमान कवर की पुष्टि करें। यदि नया दस्तावेज़ या रसीद उपलब्ध है, तो कृपया साझा करें।\n\nधन्यवाद।`
      : `Hello,\n\nPlease confirm the renewal requirements for ${person}'s document. The connected record contains:\n\n${details.join('\n')}\n\nBefore any payment, please verify the amount payable, the deadline, and the current cover. Please share the latest document or receipt if one is available.\n\nThank you.`;
  } else if (kind === 'checklist') {
    text = hi
      ? `दस्तावेज़ जाँच सूची\n\n${details.join('\n')}\n\n• मूल दस्तावेज़ खोलें और नाम तथा संदर्भ मिलाएँ।\n• दर्ज राशि और तारीखों की पुष्टि करें; खाली जानकारी का अनुमान न लगाएँ।\n• जुड़े नोटिस या रसीद में अंतर हो तो प्रदाता से पुष्टि करें।\n• नया दस्तावेज़ उपलब्ध हो तो जोड़ें और दोबारा सिंक करें।\n• पुष्टि के बाद ही संबंधित काम को पूरा चिह्नित करें।`
      : `Paperwork checklist\n\n${details.join('\n')}\n\n• Open the original and compare the name and reference.\n• Confirm the recorded amount and dates; do not infer missing details.\n• Ask the provider about differences in linked notices or receipts.\n• Add any newer document and sync again.\n• Mark the related task handled only after confirmation.`;
  } else {
    text = hi
      ? `नमस्ते ${person}, मैं हमारे दस्तावेज़ों की जाँच कर रहा/रही हूँ। जुड़े ${label} में यह जानकारी है:\n\n${details.join('\n')}\n\nकृपया बताएँ कि क्या आपके पास नया दस्तावेज़ या रसीद है। किसी भी भुगतान या नवीनीकरण से पहले हम मूल जानकारी की पुष्टि कर लेंगे।`
      : `Hi ${person}, I am checking our paperwork. The connected ${label} contains:\n\n${details.join('\n')}\n\nPlease let me know if you have a newer document or receipt. We will verify the original details before making a payment or arranging renewal.`;
  }
  return { kind, language, subject, text, missingFields,
    protectedValues: [...new Set([person, provider, reference, amount, due, expiry, label, vehicleSuffix ?? ''].filter(Boolean))] };
}

/** Wording polish cannot add/remove numeric facts, URLs, or email destinations. */
export function unchangedLiteralFacts(before: string, after: string): boolean {
  const tokens = (text: string) => (text.match(/(?:https?:\/\/|www\.)\S+|[\w.+-]+@[\w.-]+|[\p{Nd}]+(?:[.,/:-][\p{Nd}]+)*/gu) ?? []).sort();
  return JSON.stringify(tokens(before)) === JSON.stringify(tokens(after));
}
