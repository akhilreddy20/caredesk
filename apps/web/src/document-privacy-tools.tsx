import { Copy, FileText, RefreshCw, ShieldCheck } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";
import { useGetDocumentAiStatusQuery, useGetDocumentDraftQuery, useReprocessDocumentMutation,
  type DocumentRecord, type DraftKind, type DraftLanguage } from "./api";
import { Button, Loading, Notice } from "./components";
import { useLanguage } from "./i18n";
import { errorMessage } from "./lib";

export function DocumentPrivacyTools({ record }: { record: DocumentRecord }) {
  const { t, language } = useLanguage();
  const status = useGetDocumentAiStatusQuery(record.id, { refetchOnMountOrArgChange: true, pollingInterval: 5000, skipPollingIfUnfocused: true });
  const [reprocess, processing] = useReprocessDocumentMutation();
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [kind, setKind] = useState<DraftKind>("renewal_email");
  const [draftLanguage, setDraftLanguage] = useState<DraftLanguage>(language);
  const [draftOpen, setDraftOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const draftQuery = useGetDocumentDraftQuery({ id: record.id, kind, language: draftLanguage }, { skip: !draftOpen, refetchOnMountOrArgChange: true });
  const current = status.data;
  const draft = draftQuery.data;
  const unavailable = !record.current || !record.item.inScope || ["pending", "processing"].includes(record.item.status)
    || !current?.inScope || ["pending", "processing"].includes(current.status);
  const draftCurrent = !!draft && !!current && draft.contentVersion === current.contentVersion && draft.correctionVersion === current.correctionVersion;
  const retry = async () => {
    if (!current || unavailable) return;
    try {
      setError(undefined); setNotice(undefined);
      await reprocess({ id: record.id, contentVersion: current.contentVersion, correctionVersion: current.correctionVersion }).unwrap();
      setNotice(t("Server extraction queued. Existing field corrections are retained; new results need fresh review.", "सर्वर पर प्रक्रिया कतार में है। पहले किए सुधार रहेंगे; नए परिणाम की फिर समीक्षा करें।"));
    } catch (failure) { setError(errorMessage(failure)); }
  };
  const copy = async () => {
    if (!draft || unavailable || !draftCurrent) return;
    try { await navigator.clipboard.writeText(`${draft.subject ? `${draft.subject}\n\n` : ""}${draft.text}`); setCopied(true); }
    catch { setError(t("Clipboard unavailable. Select and copy the displayed text.", "क्लिपबोर्ड उपलब्ध नहीं। दिखाए गए टेक्स्ट को चुनकर कॉपी करें।")); }
  };
  return <div className="document-tools">
    {error && <Notice onDismiss={() => setError(undefined)}>{error}</Notice>}
    {notice && <Notice tone="info" onDismiss={() => setNotice(undefined)}>{notice}</Notice>}
    <section className="privacy-section">
      <div className="privacy-section-title"><ShieldCheck size={20} /><h2>{t("Processing on the app server", "ऐप सर्वर पर प्रक्रिया")}</h2></div>
      <p>{t("OCR, classification, extraction, linking and reminders run on the CareDesk app server. Records are saved in the configured database, which can be hosted on Supabase. No language model or external AI is used.", "OCR, वर्गीकरण, जानकारी निकालना, रिकॉर्ड जोड़ना और याद दिलाना CareDesk ऐप सर्वर पर होता है। रिकॉर्ड चुने हुए डेटाबेस में सहेजे जाते हैं, जो Supabase पर हो सकता है। कोई भाषा मॉडल या बाहरी AI इस्तेमाल नहीं होता।")}</p>
      {status.error && <Notice>{errorMessage(status.error)}</Notice>}
      <div className="document-retry-row"><Button variant="secondary" disabled={unavailable || status.isFetching} busy={processing.isLoading} onClick={() => void retry()}><RefreshCw size={15} />{t("Retry extraction", "प्रक्रिया फिर चलाएँ")}</Button><Link className="text-button" to="/settings">{t("Privacy and learned rules", "गोपनीयता और सीखे हुए नियम")}</Link></div>
    </section>
    <section className="privacy-section document-drafts-section">
      <div className="privacy-section-title"><FileText size={20} /><h2>{t("Prepare a draft", "ड्राफ्ट तैयार करें")}</h2></div>
      <p>{t("English and Hindi templates use the fields in this record. Drafts are for review and copying; CareDesk does not send them.", "अंग्रेज़ी और हिन्दी टेम्पलेट इस रिकॉर्ड की जानकारी लेते हैं। ड्राफ्ट जाँचने और कॉपी करने के लिए हैं; CareDesk उन्हें भेजता नहीं है।")}</p>
      <div className="draft-selectors">
        <label><span>{t("Draft type", "ड्राफ्ट का प्रकार")}</span><select value={kind} onChange={(event) => { setKind(event.target.value as DraftKind); setCopied(false); }}>
          <option value="renewal_email">{t("Renewal email", "नवीनीकरण ईमेल")}</option><option value="checklist">{t("Checklist", "जाँच सूची")}</option><option value="parent_message">{t("Message to parent", "माता-पिता को संदेश")}</option>
        </select></label>
        <label><span>{t("Draft language", "ड्राफ्ट की भाषा")}</span><select value={draftLanguage} onChange={(event) => { setDraftLanguage(event.target.value as DraftLanguage); setCopied(false); }}><option value="en">English</option><option value="hi">हिन्दी</option></select></label>
      </div>
      {!draftOpen && <Button variant="secondary" onClick={() => setDraftOpen(true)} disabled={!record.extraction || unavailable}>{t("Create template draft", "टेम्पलेट ड्राफ्ट बनाएँ")}</Button>}
      {draftOpen && draftQuery.isFetching && <Loading label={t("Preparing your template…", "आपका टेम्पलेट बन रहा है…")} />}
      {draftOpen && draftQuery.error && <Notice>{errorMessage(draftQuery.error)}</Notice>}
      {draftOpen && draft && !draftQuery.isFetching && <>
        {draft.reviewRequired && <Notice tone="info">{t("Review this draft against the original. Missing information is marked for checking.", "ड्राफ्ट को मूल दस्तावेज़ से जाँचें। अधूरी जानकारी जाँचने के लिए चिह्नित है।")}{draft.missingFields.length > 0 && <span> {draft.missingFields.map((field) => field.replaceAll("_", " ")).join(", ")}</span>}</Notice>}
        {!draftCurrent && <Notice tone="info">{t("The record changed. Refresh the template before using it.", "रिकॉर्ड बदल गया है। इस्तेमाल से पहले टेम्पलेट रीफ़्रेश करें।")}<Button variant="ghost" onClick={() => void draftQuery.refetch()}>{t("Refresh template", "टेम्पलेट रीफ़्रेश करें")}</Button></Notice>}
        <div className="draft-preview"><span className="draft-origin">{t("Template · no AI", "टेम्पलेट · AI नहीं")}</span>{draft.subject && <h3>{draft.subject}</h3>}<pre>{draft.text}</pre></div>
        <div className="draft-source-links"><span>{t("Source records", "स्रोत रिकॉर्ड")}:</span>{draft.sourceItemIds.map((id, index) => <Link key={id} to={`/documents/${encodeURIComponent(id)}`}>{t("Document", "दस्तावेज़")} {index + 1}</Link>)}</div>
        <div className="draft-copy-row"><Button variant="secondary" disabled={!draftCurrent || unavailable} onClick={() => void copy()}><Copy size={15} />{copied ? t("Copied", "कॉपी हुआ") : t("Copy draft", "ड्राफ्ट कॉपी करें")}</Button></div>
      </>}
    </section>
  </div>;
}
