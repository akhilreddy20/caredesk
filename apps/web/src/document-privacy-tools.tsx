import { Copy, FileText, RefreshCw, ShieldCheck } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useGetDocumentAiStatusQuery, useGetDocumentDraftQuery, useGetDraftLanguagesQuery, useReprocessDocumentMutation,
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
  const [copying, setCopying] = useState(false);
  const languagesQuery = useGetDraftLanguagesQuery(undefined, { refetchOnMountOrArgChange: true });
  const languages = languagesQuery.currentData?.languages ?? [];
  const selectedLanguageAvailable = languages.some((entry) => entry.code === draftLanguage);
  const draftQuery = useGetDocumentDraftQuery({ id: record.id, kind, language: draftLanguage }, { skip: !draftOpen || !selectedLanguageAvailable, refetchOnMountOrArgChange: true });
  const current = status.currentData;
  // Never render a cached draft for a previously selected document/kind/language.
  const draft = draftQuery.currentData;
  const selection = `${record.id}:${kind}:${draftLanguage}`;
  const selectionRef = useRef(selection);
  selectionRef.current = selection;
  const active = useRef(true);
  useEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
  useEffect(() => {
    if (languages.length > 0 && !selectedLanguageAvailable) {
      const preferred = languages.find((entry) => entry.code === language) ?? languages.find((entry) => entry.code === "en") ?? languages[0];
      if (preferred) setDraftLanguage(preferred.code);
    }
  }, [languages, language, selectedLanguageAvailable]);
  useEffect(() => { setCopied(false); }, [selection, draft?.contextVersion, draft?.templateVersion]);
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
    if (!draft || unavailable || !draftCurrent || copying || !selectedLanguageAvailable) return;
    const requestedSelection = selection;
    setCopying(true); setCopied(false); setError(undefined); setNotice(undefined);
    try {
      // Linked records can change independently of the displayed primary record.
      // Refresh before copying and require another review when any draft fact changes.
      const [latest, liveStatus] = await Promise.all([draftQuery.refetch().unwrap(), status.refetch().unwrap()]);
      if (!active.current || selectionRef.current !== requestedSelection) return;
      if (!liveStatus.inScope || !["done", "needs_review"].includes(liveStatus.status)
        || latest.contentVersion !== liveStatus.contentVersion || latest.correctionVersion !== liveStatus.correctionVersion
        || !latest.sources.some((source) => source.itemId === record.id && source.current)) {
        setNotice(t("The source is no longer ready. Refresh the document before using a draft.", "स्रोत अभी तैयार नहीं है। ड्राफ्ट इस्तेमाल करने से पहले दस्तावेज़ रीफ़्रेश करें।"));
        return;
      }
      if (latest.contextVersion !== draft.contextVersion || latest.templateVersion !== draft.templateVersion
        || latest.text !== draft.text || latest.subject !== draft.subject || latest.recipient !== draft.recipient) {
        setNotice(t("The draft or its source records changed. Review the refreshed draft, then copy it again.", "ड्राफ्ट या उसके स्रोत रिकॉर्ड बदल गए हैं। नया ड्राफ्ट जाँचें, फिर उसे कॉपी करें।"));
        return;
      }
      try {
        await navigator.clipboard.writeText(`${latest.subject ? `${latest.subject}\n\n` : ""}${latest.text}`);
        if (active.current && selectionRef.current === requestedSelection) setCopied(true);
      } catch {
        if (active.current && selectionRef.current === requestedSelection) {
          setError(t("Clipboard unavailable. Select and copy the displayed text.", "क्लिपबोर्ड उपलब्ध नहीं। दिखाए गए टेक्स्ट को चुनकर कॉपी करें।"));
        }
      }
    } catch (failure) {
      if (active.current && selectionRef.current === requestedSelection) setError(errorMessage(failure));
    } finally {
      if (active.current) setCopying(false);
    }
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
      <p>{t("Templates use extracted fields from this document and its linked records. Drafts are for review and copying; CareDesk does not send them.", "टेम्पलेट इस दस्तावेज़ और उससे जुड़े रिकॉर्ड से निकाली गई जानकारी लेते हैं। ड्राफ्ट जाँचने और कॉपी करने के लिए हैं; CareDesk उन्हें भेजता नहीं है।")}</p>
      {languagesQuery.error && <Notice>{errorMessage(languagesQuery.error)}</Notice>}
      <div className="draft-selectors">
        <label><span>{t("Draft type", "ड्राफ्ट का प्रकार")}</span><select value={kind} disabled={copying} onChange={(event) => { setKind(event.target.value as DraftKind); setCopied(false); }}>
          <option value="renewal_email">{t("Renewal email", "नवीनीकरण ईमेल")}</option><option value="checklist">{t("Checklist", "जाँच सूची")}</option><option value="parent_message">{t("Message to parent", "माता-पिता को संदेश")}</option><option value="payment_note">{t("Payment note", "भुगतान नोट")}</option>
        </select></label>
        <label><span>{t("Draft language", "ड्राफ्ट की भाषा")}</span><select value={selectedLanguageAvailable ? draftLanguage : ""} disabled={languages.length === 0 || copying} onChange={(event) => { setDraftLanguage(event.target.value); setCopied(false); }}>
          {!selectedLanguageAvailable && <option value="">{t("Loading languages…", "भाषाएँ लोड हो रही हैं…")}</option>}
          {languages.map((entry) => <option key={entry.code} value={entry.code} lang={entry.code}>{entry.nativeName}</option>)}
        </select></label>
      </div>
      {!draftOpen && <Button variant="secondary" onClick={() => setDraftOpen(true)} disabled={!record.extraction || unavailable || !selectedLanguageAvailable}>{t("Create template draft", "टेम्पलेट ड्राफ्ट बनाएँ")}</Button>}
      {draftOpen && draftQuery.isFetching && <Loading label={t("Preparing your template…", "आपका टेम्पलेट बन रहा है…")} />}
      {draftOpen && draftQuery.error && <Notice>{errorMessage(draftQuery.error)}</Notice>}
      {draftOpen && draft && !draftQuery.isFetching && <>
        {draft.reviewRequired && <Notice tone="info">{t("Review this draft against the original. Missing information is marked for checking.", "ड्राफ्ट को मूल दस्तावेज़ से जाँचें। अधूरी जानकारी जाँचने के लिए चिह्नित है।")}{draft.missingFields.length > 0 && <span> {draft.missingFields.map((field) => field.replaceAll("_", " ")).join(", ")}</span>}</Notice>}
        {draft.language === "hi" && draft.languageReviewStatus === "draft" && <Notice tone="info">{t("The Hindi template wording is awaiting review by a native Hindi speaker.", "हिन्दी टेम्पलेट की भाषा की समीक्षा किसी हिन्दी मातृभाषी से कराना बाकी है।")}</Notice>}
        {draft.warnings.map((warning) => <Notice key={warning} tone="info">{warning}</Notice>)}
        {!draftCurrent && <Notice tone="info">{t("The record changed. Refresh the template before using it.", "रिकॉर्ड बदल गया है। इस्तेमाल से पहले टेम्पलेट रीफ़्रेश करें।")}<Button variant="ghost" onClick={() => void draftQuery.refetch()}>{t("Refresh template", "टेम्पलेट रीफ़्रेश करें")}</Button></Notice>}
        <div className="draft-preview" lang={draft.language}><span className="draft-origin">{t("Template · no AI", "टेम्पलेट · AI नहीं")}</span>{draft.recipient && <p><strong>{t("To", "प्रति")}:</strong> {draft.recipient}</p>}{draft.subject && <h3>{draft.subject}</h3>}<pre>{draft.text}</pre></div>
        <div className="draft-source-links"><span>{t("Source records", "स्रोत रिकॉर्ड")}:</span>{draft.sources.map((source, index) => <Link key={source.itemId} to={`/documents/${encodeURIComponent(source.itemId)}`}>{source.title || `${t("Document", "दस्तावेज़")} ${index + 1}`}</Link>)}</div>
        <div className="draft-copy-row"><Button variant="secondary" disabled={!draftCurrent || unavailable || !selectedLanguageAvailable || draftQuery.isFetching} busy={copying} onClick={() => void copy()}><Copy size={15} />{copied ? t("Copied", "कॉपी हुआ") : t("Copy draft", "ड्राफ्ट कॉपी करें")}</Button></div>
      </>}
    </section>
  </div>;
}
