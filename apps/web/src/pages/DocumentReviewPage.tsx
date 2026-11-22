import { ArrowLeft, Check, FileText, Save, ShieldCheck } from "lucide-react";
import { useState, type FormEvent, type PropsWithChildren } from "react";
import { Link, useParams } from "react-router-dom";
import {
  DOC_TYPES,
  normalizeIndianDigits,
  parseIndianAmount,
  parseIndianDate,
  summarySentenceCount,
  LEARNABLE_FIELDS,
  learningHintSchema,
  type LearnableField,
  type DocType,
  type ExtractionOutput,
  type FamilyMember,
} from "@caredesk/shared";
import {
  useGetDocumentQuery,
  useGetFamilyQuery,
  useUpdateDocumentMutation,
  type DocumentFieldsPatch,
  type DocumentRecord,
} from "../api";
import { Button, ExternalIcon, Loading, Notice } from "../components";
import { useLanguage } from "../i18n";
import { dateToInput, errorMessage, formatDate, safeExternalLink, splitAliases } from "../lib";
import { DocumentPrivacyTools } from "../document-privacy-tools";

const DOC_LABELS: Record<DocType, readonly [string, string]> = {
  health_insurance: ["Health insurance", "स्वास्थ्य बीमा"],
  term_insurance: ["Term / life insurance", "टर्म / जीवन बीमा"],
  motor_insurance: ["Motor insurance", "वाहन बीमा"],
  rc: ["Vehicle registration (RC)", "वाहन पंजीकरण (RC)"],
  puc: ["PUC certificate", "PUC प्रमाणपत्र"],
  driving_licence: ["Driving licence", "ड्राइविंग लाइसेंस"],
  identity: ["Identity document", "पहचान दस्तावेज़"],
  rent_agreement: ["Rent agreement", "किराया समझौता"],
  property_tax: ["Property tax", "संपत्ति कर"],
  utility_bill: ["Utility bill", "बिजली / गैस बिल"],
  premium_receipt: ["Premium receipt", "प्रीमियम रसीद"],
  renewal_notice: ["Renewal notice", "नवीनीकरण नोटिस"],
  lab_report: ["Lab report", "लैब रिपोर्ट"],
  warranty: ["Warranty", "वारंटी"],
  other: ["Other / not identified", "अन्य / पहचान नहीं हुई"],
};

interface ReviewDraft {
  docType: DocType;
  personName: string;
  provider: string;
  reference: string;
  amount: string;
  currency: string;
  issueDate: string;
  coverageStartDate: string;
  expiryDate: string;
  dueDate: string;
  coveredPersons: string;
  vehicleReg: string;
  summary: string;
}

function draftFromDocument(record: DocumentRecord): ReviewDraft {
  const fields = record.extraction?.fields;
  return {
    docType: fields?.doc_type ?? "other",
    personName: fields?.person_name ?? "",
    provider: fields?.provider ?? "",
    reference: fields?.reference_last4 ?? "",
    amount: fields?.amount ? String(fields.amount.value) : "",
    currency: fields?.amount?.currency ?? "INR",
    issueDate: dateToInput(fields?.issue_date),
    coverageStartDate: dateToInput(fields?.coverage_start_date),
    expiryDate: dateToInput(fields?.expiry_date),
    dueDate: dateToInput(fields?.due_date),
    coveredPersons: fields?.covered_persons.join("\n") ?? "",
    vehicleReg: fields?.vehicle_reg ?? "",
    summary: fields?.summary ?? "",
  };
}

function Field({ id, label, hint, wide, children }: PropsWithChildren<{
  id: string; label: string; hint?: string; wide?: boolean;
}>) {
  return (
    <div className={`field ${wide ? "field-wide" : ""}`}>
      <label htmlFor={id}>{label}</label>
      {children}
      {hint && <small id={`${id}-hint`}>{hint}</small>}
    </div>
  );
}

function ReviewForm({ record, family, onSaved }: {
  record: DocumentRecord; family: FamilyMember[]; onSaved: (saved: DocumentRecord) => void;
}) {
  const { t } = useLanguage();
  const [draft, setDraft] = useState(() => draftFromDocument(record));
  const [reviewed, setReviewed] = useState(false);
  const [learn, setLearn] = useState(false);
  const [learnField, setLearnField] = useState<LearnableField>('expiry_date');
  const [learnLabel, setLearnLabel] = useState('');
  const [learnPage, setLearnPage] = useState('');
  const [learnLine, setLearnLine] = useState('');
  const [error, setError] = useState<string>();
  const [save, saveState] = useUpdateDocumentMutation();
  const unavailable = !record.item.inScope || ["pending", "processing"].includes(record.item.status)
    || Boolean(record.extraction && !record.current);
  const knownPerson = family.some((member) => member.name === draft.personName);
  const personChoice = !draft.personName ? "" : knownPerson ? draft.personName : "__custom__";
  const [customPerson, setCustomPerson] = useState(personChoice === "__custom__");

  const update = <K extends keyof ReviewDraft>(key: K, value: ReviewDraft[K]) => {
    setDraft((current) => ({ ...current, [key]: value }));
    setReviewed(false);
    setError(undefined);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (unavailable || saveState.isLoading) return;
    setError(undefined);
    try {
      const date = (value: string, label: string): string | null => {
        if (!value.trim()) return null;
        const normalized = normalizeIndianDigits(value.trim());
        const parsed = /^\d{2}\/\d{2}\/\d{4}$/.test(normalized) ? parseIndianDate(normalized) : null;
        if (!parsed) throw new Error(t(`${label}: enter a real date as DD/MM/YYYY.`, `${label}: सही तारीख DD/MM/YYYY में लिखें।`));
        return parsed;
      };
      let amount: ExtractionOutput["amount"] = null;
      if (draft.amount.trim()) {
        const parsed = parseIndianAmount(draft.amount);
        const currency = draft.currency.trim().toUpperCase();
        if (!parsed || !/^[A-Z]{3}$/.test(currency)) {
          throw new Error(t("Enter a valid amount and three-letter currency, such as INR.", "सही राशि और तीन अक्षर का मुद्रा कोड, जैसे INR, लिखें।"));
        }
        const currencyInAmount = /₹|\bRs\.?\b|रुपये|रूपये|रु\.?/iu.test(draft.amount) ? "INR"
          : /\b(INR|USD|EUR|GBP)\b/i.exec(draft.amount)?.[1]?.toUpperCase();
        if (currencyInAmount && currencyInAmount !== currency) {
          throw new Error(t("The amount and currency do not match. Check the currency field.", "राशि और मुद्रा अलग हैं। मुद्रा का कोड जाँचें।"));
        }
        amount = { value: parsed.value, currency };
      }
      const reference = draft.reference.trim();
      if (reference && !/^[\p{L}\p{N}]{1,4}$/u.test(reference)) {
        throw new Error(t("Enter only the final four letters or digits of the reference.", "संदर्भ नंबर के केवल अंतिम चार अक्षर या अंक लिखें।"));
      }
      const summary = draft.summary.trim() || t("Manually entered document record.", "दस्तावेज़ की जानकारी हाथ से दर्ज की गई है।");
      if (summarySentenceCount(summary) > 2) {
        throw new Error(t("Keep the summary to two sentences.", "सारांश अधिकतम दो वाक्यों में लिखें।"));
      }
      const fields = {
        doc_type: draft.docType,
        person_name: draft.personName.trim() || null,
        provider: draft.provider.trim() || null,
        reference_last4: reference || null,
        amount,
        issue_date: date(draft.issueDate, t("Issue date", "जारी करने की तारीख")),
        coverage_start_date: date(draft.coverageStartDate, t("Coverage starts", "बीमा कवर शुरू होने की तारीख")),
        expiry_date: date(draft.expiryDate, t("Expiry date", "समाप्ति तारीख")),
        due_date: date(draft.dueDate, t("Payment due date", "भुगतान की अंतिम तारीख")),
        covered_persons: splitAliases(draft.coveredPersons),
        vehicle_reg: draft.vehicleReg.trim().toUpperCase() || null,
        summary,
      } satisfies Partial<ExtractionOutput>;
      const existing = record.extraction?.fields;
      const patch: DocumentFieldsPatch = Object.fromEntries(
        Object.entries(fields).filter(([key, value]) => !existing
          || JSON.stringify(existing[key as keyof ExtractionOutput] ?? null) !== JSON.stringify(value)),
      );
      if (!existing && !reviewed) {
        throw new Error(t("Check the original and tick the confirmation before creating this record.", "यह रिकॉर्ड बनाने से पहले मूल दस्तावेज़ जाँचें और पुष्टि पर टिक करें।"));
      }
      if (!Object.keys(patch).length && !reviewed) {
        throw new Error(t("Edit a field or confirm that you checked the record.", "कोई जानकारी बदलें या रिकॉर्ड जाँचने की पुष्टि करें।"));
      }
      if (reviewed) patch.reviewed = true;
      if (learn) {
        if (!Object.hasOwn(patch, learnField) || patch[learnField] == null) {
          throw new Error(t("Change the selected field before teaching its source label.", "स्रोत का लेबल सिखाने से पहले चुनी गई जानकारी बदलें।"));
        }
        patch.learn = [learningHintSchema.parse({ field: learnField, label: learnLabel.trim(),
          ...(learnPage.trim() ? { page: Number(learnPage) } : {}), ...(learnLine.trim() ? { line: Number(learnLine) } : {}) })];
      }
      const result = await save({ id: record.id, correctionVersion: record.correctionVersion, fields: patch }).unwrap();
      onSaved(result);
    } catch (failure) {
      setError(errorMessage(failure));
    }
  };

  return (
    <form onSubmit={(event) => void submit(event)} className="review-form" autoComplete="off">
      <div className="review-section-heading">
        <h2>{t("Check the document details", "दस्तावेज़ की जानकारी जाँचें")}</h2>
        <p>{t("Copy only facts shown in the original. Leave information that is absent or unclear blank.", "मूल दस्तावेज़ में दी गई जानकारी ही भरें। जो जानकारी नहीं है या स्पष्ट नहीं है, उसे खाली छोड़ें।")}</p>
      </div>
      {unavailable && <Notice tone="info">{t(
        "This record is being processed, has changed, or is outside your selected sources. Return to Sources, sync if needed, and reload it before editing.",
        "यह रिकॉर्ड प्रक्रिया में है, बदल गया है, या चुने हुए स्रोतों में नहीं है। स्रोतों पर जाएँ, ज़रूरत हो तो सिंक करें और संपादन से पहले दोबारा खोलें।",
      )}</Notice>}
      {error && <Notice onDismiss={() => setError(undefined)}>{error}</Notice>}
      <fieldset className="review-fields" disabled={unavailable || saveState.isLoading}>
        <legend className="sr-only">{t("Document fields", "दस्तावेज़ की जानकारी")}</legend>
        <div className="form-grid">
          <Field id="review-type" label={t("Document type", "दस्तावेज़ का प्रकार")}>
            <select id="review-type" value={draft.docType} onChange={(event) => update("docType", event.target.value as DocType)}>
              {DOC_TYPES.map((type) => <option key={type} value={type}>{t(...DOC_LABELS[type])}</option>)}
            </select>
          </Field>
          <Field id="review-person" label={t("Whose document is this?", "यह दस्तावेज़ किसका है?")}>
            <select id="review-person" value={customPerson ? "__custom__" : personChoice} onChange={(event) => {
              const custom = event.target.value === "__custom__";
              setCustomPerson(custom);
              update("personName", custom ? "" : event.target.value);
            }}>
              <option value="">{t("Unknown / not assigned", "पता नहीं / सदस्य तय नहीं")}</option>
              {family.map((member) => <option key={member.id} value={member.name}>{member.name}</option>)}
              <option value="__custom__">{t("Another name on the document", "दस्तावेज़ पर कोई और नाम")}</option>
            </select>
          </Field>
          {customPerson && <Field id="review-person-name" label={t("Name printed on the document", "दस्तावेज़ पर लिखा नाम")} wide>
            <input id="review-person-name" maxLength={120} value={draft.personName} onChange={(event) => update("personName", event.target.value)} />
          </Field>}
          <Field id="review-provider" label={t("Provider / issuer", "प्रदाता / जारी करने वाला")}>
            <input id="review-provider" maxLength={160} value={draft.provider} onChange={(event) => update("provider", event.target.value)} />
          </Field>
          <Field id="review-reference" label={t("Reference — last 4 only", "संदर्भ नंबर — केवल अंतिम 4")} hint={t("Use the policy or identity reference's final four characters. Full numbers are not needed.", "पॉलिसी या पहचान नंबर के अंतिम चार अक्षर या अंक लिखें। पूरा नंबर आवश्यक नहीं है।")}>
            <input id="review-reference" maxLength={4} value={draft.reference} aria-describedby="review-reference-hint"
              onChange={(event) => update("reference", event.target.value)}
              onPaste={(event) => {
                const value = event.clipboardData.getData("text").replace(/[^\p{L}\p{N}]/gu, "");
                if (Array.from(value).length > 4) {
                  event.preventDefault();
                  update("reference", Array.from(value).slice(-4).join(""));
                }
              }} />
          </Field>
          <Field id="review-issued" label={t("Issue date", "जारी करने की तारीख")}>
            <input id="review-issued" value={draft.issueDate} onChange={(event) => update("issueDate", event.target.value)} placeholder="DD/MM/YYYY" maxLength={10} inputMode="numeric" />
          </Field>
          <Field id="review-coverage-start" label={t("Coverage starts (optional)", "बीमा कवर शुरू होने की तारीख (वैकल्पिक)")} hint={t("Enter the date cover begins only if it is shown. It can differ from the policy's issue date.", "कवर शुरू होने की तारीख केवल दस्तावेज़ में दी हो तो भरें। यह पॉलिसी जारी होने की तारीख से अलग हो सकती है।")}>
            <input id="review-coverage-start" value={draft.coverageStartDate} onChange={(event) => update("coverageStartDate", event.target.value)} placeholder="DD/MM/YYYY" maxLength={10} inputMode="numeric" aria-describedby="review-coverage-start-hint" />
          </Field>
          <Field id="review-expiry" label={t("Expiry date", "समाप्ति तारीख")}>
            <input id="review-expiry" value={draft.expiryDate} onChange={(event) => update("expiryDate", event.target.value)} placeholder="DD/MM/YYYY" maxLength={10} inputMode="numeric" />
          </Field>
          <Field id="review-due" label={t("Payment due date", "भुगतान की अंतिम तारीख")}>
            <input id="review-due" value={draft.dueDate} onChange={(event) => update("dueDate", event.target.value)} placeholder="DD/MM/YYYY" maxLength={10} inputMode="numeric" />
          </Field>
          <Field id="review-vehicle" label={t("Vehicle registration", "वाहन पंजीकरण नंबर")} hint={t("Saved records show only the last four characters. To correct the vehicle, enter its complete registration from the original; only the suffix and a private matching fingerprint are retained.", "सहेजे गए रिकॉर्ड में केवल अंतिम चार अक्षर दिखते हैं। वाहन बदलने के लिए मूल दस्तावेज़ से पूरा पंजीकरण नंबर लिखें; केवल अंतिम चार अक्षर और मिलान के लिए निजी पहचान-चिह्न सहेजे जाते हैं।")}>
            <input id="review-vehicle" value={draft.vehicleReg} onChange={(event) => update("vehicleReg", event.target.value.toUpperCase())} aria-describedby="review-vehicle-hint" maxLength={24} placeholder="TS09AB1234" />
          </Field>
          <Field id="review-amount" label={t("Amount payable / paid", "देय / भुगतान की गई राशि")} hint={t("For example ₹18,420 or 1.5 lakh. Use the premium or bill amount, not the insurance cover limit.", "उदाहरण: ₹18,420 या 1.5 लाख। प्रीमियम या बिल की राशि भरें, बीमा कवर की सीमा नहीं।")}>
            <input id="review-amount" value={draft.amount} onChange={(event) => update("amount", event.target.value)} maxLength={80} aria-describedby="review-amount-hint" placeholder="₹18,420" />
          </Field>
          <Field id="review-currency" label={t("Currency", "मुद्रा")}>
            <input id="review-currency" value={draft.currency} onChange={(event) => update("currency", event.target.value.toUpperCase())} maxLength={3} placeholder="INR" />
          </Field>
          <Field id="review-covered" label={t("People covered by this policy", "इस पॉलिसी में शामिल लोग")} hint={t("One name per line, or separated by commas. Add every covered family member shown in the original.", "हर नाम अलग पंक्ति में या कॉमा से अलग लिखें। मूल पॉलिसी में शामिल सभी परिवार के सदस्यों को जोड़ें।")} wide>
            <textarea id="review-covered" value={draft.coveredPersons} onChange={(event) => update("coveredPersons", event.target.value)} aria-describedby="review-covered-hint" rows={3} maxLength={3600} />
          </Field>
          <Field id="review-summary" label={t("Product name / brief summary", "उत्पाद का नाम / छोटा सारांश")} hint={t("Up to two sentences. Include the product name if it is shown; it helps match renewal notices and receipts.", "अधिकतम दो वाक्य। उत्पाद का नाम दिया हो तो लिखें; इससे नवीनीकरण नोटिस और रसीद जोड़ने में मदद मिलेगी।")} wide>
            <textarea id="review-summary" value={draft.summary} onChange={(event) => update("summary", event.target.value)} aria-describedby="review-summary-hint" maxLength={500} rows={3} />
          </Field>
        </div>
        <details className="review-learning">
          <summary>{t("Remember a provider’s label", "प्रदाता का लेबल याद रखें")}</summary>
          <p>{t("When correcting a field, teach the printed label that contains its value. CareDesk checks retained source evidence and saves the label for this provider or sender. It reads a fresh value on the next document.", "जानकारी सुधारते समय उसका छपा हुआ लेबल सिखाएँ। CareDesk स्रोत अंश से मिलान करके इस प्रदाता या प्रेषक का लेबल सहेजता है और अगले दस्तावेज़ में नई जानकारी पढ़ता है।")}</p>
          <label className="review-confirmation"><input type="checkbox" checked={learn} onChange={(event) => setLearn(event.target.checked)} /><span>{t("Learn this correction’s label", "इस सुधार का लेबल सीखें")}</span></label>
          {learn && <div className="form-grid">
            <Field id="learn-field" label={t("Corrected field", "सुधारी गई जानकारी")}><select id="learn-field" value={learnField} onChange={(event) => setLearnField(event.target.value as LearnableField)}>{LEARNABLE_FIELDS.map((field) => <option key={field} value={field}>{field.replaceAll('_', ' ')}</option>)}</select></Field>
            <Field id="learn-label" label={t("Label exactly as printed", "लेबल जैसा छपा है")} hint={t("For example, Cover checkpoint. Do not include the date, amount or ID value.", "जैसे Cover checkpoint। तारीख, राशि या पहचान नंबर न जोड़ें।")}><input id="learn-label" value={learnLabel} onChange={(event) => setLearnLabel(event.target.value)} maxLength={80} required={learn} /></Field>
            <Field id="learn-page" label={t("Source page (optional)", "स्रोत पृष्ठ (वैकल्पिक)")}><input id="learn-page" type="number" min={1} max={10000} value={learnPage} onChange={(event) => setLearnPage(event.target.value)} /></Field>
            <Field id="learn-line" label={t("Source line (optional)", "स्रोत पंक्ति (वैकल्पिक)")}><input id="learn-line" type="number" min={1} max={100000} value={learnLine} onChange={(event) => setLearnLine(event.target.value)} /></Field>
          </div>}
          <small>{t("Manage and delete learned labels in Privacy settings. A label that cannot be verified in the retained evidence will be rejected.", "सीखे गए लेबल गोपनीयता सेटिंग्स में देखें और हटाएँ। सहेजे गए स्रोत से लेबल की पुष्टि न हो तो उसे स्वीकार नहीं किया जाएगा।")}</small>
        </details>
        <label className="review-confirmation">
          <input type="checkbox" checked={reviewed} onChange={(event) => setReviewed(event.target.checked)} />
          <span>
            <strong>{t("I checked these fields against the original document.", "मैंने मूल दस्तावेज़ से इन जानकारियों का मिलान किया है।")}</strong>
            <small>{t("Missing expiry dates or an unmatched family member can still require review. Dates and names are never invented.", "समाप्ति तारीख न होने या परिवार के सदस्य से नाम न मिलने पर समीक्षा फिर भी ज़रूरी हो सकती है। तारीख या नाम का अनुमान नहीं लगाया जाता।")}</small>
          </span>
        </label>
        <div className="review-save-row">
          <Button type="submit" busy={saveState.isLoading}>
            <Save size={16} />
            {reviewed ? t("Save checked record", "जाँचा हुआ रिकॉर्ड सहेजें") : t("Save changes", "बदलाव सहेजें")}
          </Button>
          <span>{t("Saving updates links and reminders.", "सहेजने पर संबंधित रिकॉर्ड और रिमाइंडर अपडेट होंगे।")}</span>
        </div>
      </fieldset>
    </form>
  );
}

function reviewReason(reason: string, t: (en: string, hi: string) => string): string {
  const known: Record<string, readonly [string, string]> = {
    manual_entry_required: ["Open the original and enter its details manually.", "मूल दस्तावेज़ खोलकर जानकारी हाथ से भरें।"],
    low_confidence: ["The available text did not establish enough reliable fields.", "उपलब्ध टेक्स्ट से पर्याप्त स्पष्ट जानकारी नहीं मिली।"],
    missing_expiry_date: ["An expiry date has not been verified.", "समाप्ति तारीख की पुष्टि नहीं हुई है।"],
    date_order_conflict: ["The expiry date is before the issue date.", "समाप्ति तारीख जारी करने की तारीख से पहले है।"],
    person_unmatched: ["A family member could not be matched confidently.", "परिवार के सदस्य से नाम का स्पष्ट मिलान नहीं हुआ।"],
    person_ambiguous: ["More than one family member may match this name.", "यह नाम परिवार के एक से अधिक सदस्यों से मिल सकता है।"],
    input_truncated: ["Only part of a long document could be read.", "लंबे दस्तावेज़ का केवल कुछ हिस्सा पढ़ा गया।"],
    extraction_validation_failed: ["The stored record needs its fields checked again.", "सहेजे गए रिकॉर्ड की जानकारी फिर से जाँचनी होगी।"],
    document_read_warning: ["Some document text may be incomplete.", "दस्तावेज़ का कुछ टेक्स्ट अधूरा हो सकता है।"],
    ocr_unavailable: ["Local OCR is unavailable. Open the source and enter missing fields.", "स्थानीय OCR उपलब्ध नहीं है। स्रोत खोलकर अधूरी जानकारी भरें।"],
    classification_uncertain: ["The document type is uncertain. Check it against the original.", "दस्तावेज़ का प्रकार स्पष्ट नहीं है। मूल स्रोत से मिलान करें।"],
    file_type_missing: ["The source did not provide a file type. Check the original before using its fields.", "स्रोत से फ़ाइल का प्रकार नहीं मिला। जानकारी इस्तेमाल करने से पहले मूल देखें।"],
    file_type_unsupported: ["The source file type is not supported for automatic triage.", "इस फ़ाइल प्रकार की स्वचालित छँटाई समर्थित नहीं है।"],
    file_type_mismatch: ["The filename and reported file type disagree. Check the original.", "फ़ाइल नाम और बताया गया प्रकार मेल नहीं खाते। मूल जाँचें।"],
    document_metadata_missing: ["The source has no usable subject or filename.", "स्रोत में उपयोगी विषय या फ़ाइल नाम नहीं है।"],
    no_supported_document_keywords: ["The subject or filename did not identify a supported document type.", "विषय या फ़ाइल नाम से दस्तावेज़ का प्रकार पहचाना नहीं गया।"],
    ocr_low_confidence: ["The photo text is unclear. Retake it in even light and review the fields.", "तस्वीर की लिखावट स्पष्ट नहीं है। समान रोशनी में फिर लें और जानकारी जाँचें।"],
  };
  const label = known[reason];
  return label ? t(...label) : reason.replaceAll("_", " ");
}

export function DocumentReviewPage() {
  const { id = "" } = useParams<{ id: string }>();
  const { t } = useLanguage();
  const document = useGetDocumentQuery(id, { skip: !id, refetchOnMountOrArgChange: true, pollingInterval: 5000, skipPollingIfUnfocused: true });
  const family = useGetFamilyQuery();
  const [saved, setSaved] = useState<DocumentRecord>();
  const record = document.currentData;
  if (document.isLoading || (document.isFetching && !record) || family.isLoading) return <Loading />;
  if (document.error || family.error || !record) return (
    <div className="page-error">
      <Notice>{document.error || family.error ? errorMessage(document.error || family.error) : t("Document not found.", "दस्तावेज़ नहीं मिला।")}</Notice>
      <Link to="/sources" className="button button-secondary"><ArrowLeft size={16} />{t("Back to sources", "स्रोतों पर लौटें")}</Link>
    </div>
  );
  const originalLink = safeExternalLink(record.item.externalLink);
  const imageSource = record.item.mimeType.startsWith("image/");
  const ocrConfidence = record.extraction?.fields.processing?.ocrConfidence;
  const ocrUnavailable = record.item.reviewReasons.some(reason => ["ocr_disabled", "ocr_unavailable", "ocr_worker_unavailable",
    "ocr_languages_unavailable", "ocr_timeout", "ocr_failed", "ocr_output_limit", "ocr_input_unavailable"].includes(reason));
  const noReadableText = record.item.reviewReasons.includes("no_readable_text");
  const photoNeedsRetake = record.current && imageSource && !ocrUnavailable
    && ((typeof ocrConfidence === "number" && ocrConfidence < 0.7) || noReadableText || record.item.reviewReasons.includes("ocr_low_confidence"));
  return (
    <div className="document-review-page">
      <Link to="/sources" className="review-back"><ArrowLeft size={15} />{t("Back to sources", "स्रोतों पर लौटें")}</Link>
      <div className="page-heading review-page-heading">
        <span className="eyebrow">{t("DOCUMENT REVIEW", "दस्तावेज़ की समीक्षा")}</span>
        <h1>{record.item.title || t("Untitled document", "बिना शीर्षक का दस्तावेज़")}</h1>
        <p>{t("Check the facts that power your family’s reminders.", "परिवार के रिमाइंडर के लिए ज़रूरी जानकारी जाँचें।")}</p>
      </div>
      {saved?.id === record.id && <Notice tone="success" onDismiss={() => setSaved(undefined)}>
        {saved.item.status === "needs_review"
          ? t("Saved. Some missing or uncertain fields still need review.", "सहेजा गया। कुछ अधूरी या अस्पष्ट जानकारी की समीक्षा अभी बाकी है।")
          : t("Saved. CareDesk has updated the linked records and reminders.", "सहेजा गया। CareDesk ने संबंधित रिकॉर्ड और रिमाइंडर अपडेट कर दिए हैं।")}
      </Notice>}
      <div className="review-layout">
        <div className="review-main">
          <ReviewForm key={`${record.id}:${record.correctionVersion}:${record.extraction?.updatedAt ?? "none"}`} record={record} family={family.data ?? []} onSaved={(result) => setSaved(result)} />
          <DocumentPrivacyTools key={record.id} record={record} />
        </div>
        <aside className="review-sidebar">
          <section className="review-card">
            <span className="review-source-icon"><FileText size={24} /></span>
            <h2>{t("Keep the original nearby", "मूल दस्तावेज़ साथ में खोलें")}</h2>
            <p>{t("Use the original to verify dates, amounts and covered people.", "तारीख, राशि और शामिल लोगों की पुष्टि मूल दस्तावेज़ से करें।")}</p>
            {originalLink && <a className="button button-secondary" href={originalLink} target="_blank" rel="noopener noreferrer">
              {t("Open in Google", "Google में खोलें")}<ExternalIcon />
            </a>}
            <dl className="review-metadata">
              <div><dt>{t("Source", "स्रोत")}</dt><dd>{record.item.sourceType === "drive" ? "Google Drive" : "Gmail"}</dd></div>
              <div><dt>{t("Last updated", "अंतिम बदलाव")}</dt><dd>{formatDate(record.item.modifiedAt)}</dd></div>
              <div><dt>{t("Status", "स्थिति")}</dt><dd>{({
                pending: t("Pending", "लंबित"), processing: t("Processing", "प्रक्रिया में"),
                done: t("Ready", "तैयार"), needs_review: t("Needs review", "समीक्षा ज़रूरी"), failed: t("Failed", "असफल"),
              })[record.item.status]}</dd></div>
            </dl>
            <Button variant="ghost" onClick={() => void document.refetch()} disabled={document.isFetching}>
              {t("Reload record", "रिकॉर्ड दोबारा लोड करें")}
            </Button>
          </section>
          {(record.item.reviewReasons.length > 0 || record.item.failureReason) && <section className="review-card review-warnings">
            <h2>{t("What needs checking", "क्या जाँचना है")}</h2>
            {record.item.failureReason && <p>{record.item.failureReason}</p>}
            <ul>{record.item.reviewReasons.map((reason) => <li key={reason}>{reviewReason(reason, t)}</li>)}</ul>
          </section>}
          {!!record.extraction?.fields.evidence.length && <section className="review-card review-evidence">
            <h2>{t("Supporting excerpts", "जानकारी के स्रोत अंश")}</h2>
            <p>{t("Short excerpts used for the current fields.", "वर्तमान जानकारी के लिए इस्तेमाल किए गए छोटे अंश।")}</p>
            {record.extraction.fields.evidence.map((entry, index) => <blockquote key={`${entry.field}:${index}`}>
              <span>{entry.field.replaceAll("_", " ")}</span>
              {entry.line && <small>{entry.page ? t(`Page ${entry.page}, line ${entry.line}`, `पृष्ठ ${entry.page}, पंक्ति ${entry.line}`) : t(`Text line ${entry.line} (no fixed page)`, `टेक्स्ट पंक्ति ${entry.line} (निश्चित पृष्ठ नहीं)`)}</small>}
              <p><mark>{entry.quote}</mark></p>
              {entry.ocrConfidence !== undefined && <small>{t("OCR confidence", "OCR विश्वास स्तर")}: {Math.round(entry.ocrConfidence * 100)}%</small>}
            </blockquote>)}
          </section>}
          {record.extraction?.fields.processing && <section className="review-card">
            <h2>{t("Local extraction confidence", "स्थानीय जानकारी का विश्वास स्तर")}</h2>
            <dl className="review-metadata">
              <div><dt>{t("OCR", "OCR")}</dt><dd>{record.extraction.fields.processing.ocrConfidence === null
                ? imageSource ? noReadableText && !ocrUnavailable ? t("No readable text", "पढ़ने योग्य लिखावट नहीं मिली") : t("OCR unavailable", "OCR उपलब्ध नहीं है")
                  : t("Text source", "टेक्स्ट स्रोत")
                : `${Math.round(record.extraction.fields.processing.ocrConfidence * 100)}%`}</dd></div>
              <div><dt>{t("Document type", "दस्तावेज़ का प्रकार")}</dt><dd>{Math.round(record.extraction.fields.processing.classificationConfidence * 100)}%</dd></div>
              <div><dt>{t("Label match", "लेबल का मिलान")}</dt><dd>{Math.round(record.extraction.fields.processing.labelStrength * 100)}%</dd></div>
              <div><dt>{t("Candidate agreement", "मिले मानों की सहमति")}</dt><dd>{Math.round(record.extraction.fields.processing.candidateAgreement * 100)}%</dd></div>
            </dl>
            <small>{t("These are local heuristic scores, not a guarantee that a field is correct.", "ये स्थानीय नियमों के स्कोर हैं; जानकारी सही होने की गारंटी नहीं।")}</small>
          </section>}
          {photoNeedsRetake && <Notice tone="info">
            {t("Retake recommended: hold steady, avoid shadows and keep the whole page visible. A clearer photo can help local OCR.", "तस्वीर फिर से लें: स्थिर रखें, छाया से बचें और पूरा पन्ना दिखाएँ। स्पष्ट तस्वीर स्थानीय OCR में मदद कर सकती है।")}
            {" "}<Link to="/capture">{t("Check a clearer photo", "स्पष्ट तस्वीर जाँचें")}</Link>
          </Notice>}
          {!!record.links.length && <section className="review-card">
            <h2>{t("Related records", "संबंधित रिकॉर्ड")}</h2>
            <ul className="review-related-records">{record.links.map((link) => <li key={link.id}>
              {link.source ? <Link to={`/documents/${encodeURIComponent(link.source.itemId)}`}>{link.source.title}</Link> : <span>{t("Family member link", "परिवार के सदस्य से जुड़ा")}</span>}
              <small>{link.reason}</small>
            </li>)}</ul>
          </section>}
          <div className="review-privacy"><ShieldCheck size={17} /><p>{t("CareDesk processes documents on its app server and stores fields and short excerpts in the configured database, including Supabase. No language model or external AI service receives your documents.", "CareDesk ऐप सर्वर पर दस्तावेज़ पढ़कर जानकारी और छोटे अंश चुने हुए डेटाबेस में सहेजता है, जिसमें Supabase भी शामिल है। दस्तावेज़ किसी भाषा मॉडल या बाहरी AI सेवा को नहीं भेजे जाते।")}</p></div>
        </aside>
      </div>
      <div className="review-bottom-note"><Check size={16} /><span>{t("Only verified facts should drive a reminder.", "रिमाइंडर केवल पुष्टि की गई जानकारी पर आधारित होना चाहिए।")}</span></div>
    </div>
  );
}
