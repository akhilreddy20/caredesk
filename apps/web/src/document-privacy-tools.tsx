import { Check, Copy, FileText, LockKeyhole, RefreshCw, ShieldCheck } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";
import type { AiPurpose, DocumentAiStatus, ExternalAiApproval } from "@caredesk/shared";
import {
  useCreateAiApprovalMutation, useGetAiAuditQuery, useGetDocumentAiStatusQuery, useGetDocumentDraftQuery,
  useGetPrivacySettingsQuery, usePolishDocumentDraftMutation, useReprocessDocumentMutation,
  useRevokeAiApprovalMutation, type DocumentDraft, type DocumentRecord, type DraftKind, type DraftLanguage,
} from "./api";
import { Button, Loading, Notice } from "./components";
import { useLanguage } from "./i18n";
import { errorMessage } from "./lib";
import { privacyTimestamp } from "./pages/SettingsPage";

function currentApproval(approvals: ExternalAiApproval[], purpose: AiPurpose, current: DocumentAiStatus) {
  return approvals.find((approval) => approval.purpose === purpose && approval.contentVersion === current.contentVersion
    && approval.correctionVersion === current.correctionVersion && !approval.consumedAt && !approval.revokedAt
    && new Date(approval.expiresAt).getTime() > Date.now());
}

export function DocumentPrivacyTools({ record }: { record: DocumentRecord }) {
  const { t, language } = useLanguage();
  const settingsQuery = useGetPrivacySettingsQuery(undefined, { refetchOnFocus: true });
  const statusQuery = useGetDocumentAiStatusQuery(record.id, { refetchOnMountOrArgChange: true, pollingInterval: 5000, skipPollingIfUnfocused: true });
  const audit = useGetAiAuditQuery(undefined, { pollingInterval: 5000, skipPollingIfUnfocused: true });
  const [createApproval, approvalState] = useCreateAiApprovalMutation();
  const [revokeApproval, revokeState] = useRevokeAiApprovalMutation();
  const [reprocess, reprocessState] = useReprocessDocumentMutation();
  const [polish, polishState] = usePolishDocumentDraftMutation();
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [kind, setKind] = useState<DraftKind>("renewal_email");
  const [draftLanguage, setDraftLanguage] = useState<DraftLanguage>(language);
  const [draftOpen, setDraftOpen] = useState(false);
  const [polished, setPolished] = useState<DocumentDraft>();
  const [copied, setCopied] = useState(false);
  const draftQuery = useGetDocumentDraftQuery({ id: record.id, kind, language: draftLanguage }, {
    skip: !draftOpen, refetchOnMountOrArgChange: true,
  });
  const settings = settingsQuery.data;
  const current = statusQuery.currentData;
  const unavailable = !current || !current.inScope || current.status === "pending" || current.status === "processing"
    || current.correctionVersion !== record.correctionVersion || current.contentVersion !== record.contentVersion;
  const busy = approvalState.isLoading || revokeState.isLoading || reprocessState.isLoading || polishState.isLoading;
  const canApprove = !unavailable && !!settings?.externalAiEffective && !busy;
  const extractionApproval = current ? currentApproval(current.approvals, "extraction", current) : undefined;
  const draftApproval = current ? currentApproval(current.approvals, "draft_polish", current) : undefined;
  const template = draftQuery.currentData;
  const usablePolished = polished && polished.kind === kind && polished.language === draftLanguage
    && polished.contentVersion === current?.contentVersion && polished.correctionVersion === current?.correctionVersion ? polished : undefined;
  const draft = usablePolished ?? template;
  const draftCurrent = draft && current && draft.contentVersion === current.contentVersion && draft.correctionVersion === current.correctionVersion;
  const approve = async (purpose: AiPurpose) => {
    if (!current || !canApprove) return;
    try {
      setError(undefined); setNotice(undefined);
      await createApproval({ itemId: record.id, purpose, contentVersion: current.contentVersion, correctionVersion: current.correctionVersion }).unwrap();
      setNotice(t("One-time approval saved for this document revision. It can be used by the next eligible request; the audit history records attempts.", "इस दस्तावेज़ के वर्तमान संस्करण के लिए एक बार की अनुमति सहेजी गई। अगला योग्य अनुरोध इसे इस्तेमाल कर सकता है; प्रयास ऑडिट इतिहास में दर्ज होते हैं।"));
    } catch (failure) { setError(errorMessage(failure)); }
  };
  const revoke = async (approval: ExternalAiApproval) => {
    try {
      setError(undefined); setNotice(undefined);
      await revokeApproval({ id: approval.id, itemId: record.id }).unwrap();
      setNotice(t("Unused approval revoked.", "इस्तेमाल न हुई अनुमति रद्द की गई।"));
    } catch (failure) { setError(errorMessage(failure)); }
  };
  const retry = async () => {
    if (!current || unavailable) return;
    try {
      setError(undefined); setNotice(undefined);
      await reprocess({ id: record.id, contentVersion: current.contentVersion, correctionVersion: current.correctionVersion }).unwrap();
      setNotice(t("Extraction queued. Local processing runs first; hybrid can send redacted text only if confidence is low and this approval is still valid.", "जानकारी निकालने का काम कतार में है। पहले स्थानीय प्रक्रिया होगी; विश्वास कम होने और अनुमति मान्य रहने पर ही हाइब्रिड पहचान छिपाकर टेक्स्ट भेज सकता है।"));
    } catch (failure) { setError(errorMessage(failure)); }
  };
  const polishDraft = async () => {
    if (!current || !draftCurrent || !draftApproval || !canApprove || !draft) return;
    try {
      setError(undefined); setNotice(undefined); setCopied(false);
      const result = await polish({ id: record.id, kind, language: draftLanguage, contentVersion: current.contentVersion, correctionVersion: current.correctionVersion }).unwrap();
      setPolished(result);
      setNotice(t("Wording updated. Check the draft against the original facts before copying. Nothing was sent to the recipient.", "भाषा अपडेट हुई। कॉपी करने से पहले मूल जानकारी से मिलान करें। प्राप्तकर्ता को कुछ नहीं भेजा गया।"));
    } catch (failure) {
      setError(`${errorMessage(failure)} ${t("Your local template remains available.", "आपका स्थानीय टेम्पलेट उपलब्ध है।")}`);
    }
  };
  const copyDraft = async () => {
    if (!draft || unavailable || !draftCurrent) return;
    try {
      await navigator.clipboard.writeText(`${draft.subject ? `${draft.subject}\n\n` : ""}${draft.text}`);
      setCopied(true);
    } catch {
      setError(t("Clipboard access was unavailable. You can select and copy the displayed text.", "क्लिपबोर्ड उपलब्ध नहीं है। दिखाए गए टेक्स्ट को चुनकर कॉपी कर सकते हैं।"));
    }
  };
  const recent = audit.data?.entries.filter((entry) => entry.itemId === record.id).slice(0, 3) ?? [];
  return <div className="document-tools">
    {error && <Notice onDismiss={() => setError(undefined)}>{error}</Notice>}
    {notice && <Notice tone="info" onDismiss={() => setNotice(undefined)}>{notice}</Notice>}
    <section className="privacy-section document-ai-section">
      <div className="privacy-section-title"><ShieldCheck size={20} /><h2>{t("This document's privacy", "इस दस्तावेज़ की गोपनीयता")}</h2></div>
      {settingsQuery.error || statusQuery.error ? <Notice>{errorMessage(settingsQuery.error || statusQuery.error)}</Notice> : !settings || !current ? <Loading /> : <>
        <p>{settings.externalAiEffective
          ? t("You have enabled external AI for your account. This document still needs a separate, one-time approval for each purpose.", "आपने खाते के लिए बाहरी AI चालू किया है। इस दस्तावेज़ के हर काम के लिए अलग, एक बार की अनुमति फिर भी ज़रूरी है।")
          : t("External AI is blocked for this account. Local parsing, OCR and manual review remain available.", "इस खाते के लिए बाहरी AI बंद है। स्थानीय नियम, OCR और हाथ से समीक्षा उपलब्ध हैं।")}</p>
        <dl className="privacy-details">
          <div><dt>{t("Configured mode", "चुना हुआ मोड")}</dt><dd>{settings.extractionMode}</dd></div>
          <div><dt>{t("External provider", "बाहरी प्रदाता")}</dt><dd>{settings.externalProvider ?? t("Not configured", "सेट नहीं है")}</dd></div>
          <div><dt>{t("Correction revision", "सुधार का संस्करण")}</dt><dd>{current.correctionVersion}</dd></div>
          <div><dt>{t("Source revision", "स्रोत का संस्करण")}</dt><dd><code>{current.contentVersion}</code></dd></div>
        </dl>
        <p className="privacy-help">{t("If you approve a send, supported names, contact details, addresses and identifiers are replaced with placeholders before the text leaves the server. Medical and financial facts may remain. The local mapping is never sent. Approval expires after one attempt or when this document changes.", "भेजने की अनुमति देने पर समर्थित नाम, संपर्क, पता और पहचान नंबर सर्वर से बाहर जाने से पहले प्लेसहोल्डर से बदलते हैं। स्वास्थ्य और वित्तीय तथ्य रह सकते हैं। स्थानीय मिलान नहीं भेजा जाता। अनुमति एक प्रयास के बाद या दस्तावेज़ बदलने पर समाप्त होती है।")}</p>
        <Link className="text-button" to="/settings">{t("Manage account privacy", "खाते की गोपनीयता बदलें")}</Link>
        {settings.extractionMode === "hybrid" && <div className="document-approval-row">
          <div><strong>{t("Hybrid extraction", "हाइब्रिड एक्सट्रैक्शन")}</strong><small>{t("Only low-confidence rules results can use this approval. It does not permit draft polishing.", "केवल कम विश्वास वाले नियम परिणाम इस अनुमति को इस्तेमाल कर सकते हैं। इससे ड्राफ्ट की भाषा बदलने की अनुमति नहीं मिलती।")}</small></div>
          {extractionApproval ? <div className="approval-active"><span><Check size={15} />{t("One extraction attempt approved", "एक एक्सट्रैक्शन प्रयास की अनुमति")}</span><small>{t("Expires", "समाप्ति")}: {privacyTimestamp(extractionApproval.expiresAt, language)} IST</small><Button variant="ghost" disabled={busy} onClick={() => void revoke(extractionApproval)}>{t("Revoke approval", "अनुमति रद्द करें")}</Button></div>
            : <Button variant="secondary" disabled={!canApprove} busy={approvalState.isLoading} onClick={() => void approve("extraction")}><LockKeyhole size={15} />{t("Approve one extraction attempt", "एक एक्सट्रैक्शन प्रयास की अनुमति दें")}</Button>}
        </div>}
        <div className="document-retry-row"><Button variant="secondary" disabled={unavailable || busy} busy={reprocessState.isLoading} onClick={() => void retry()}><RefreshCw size={15} />{t("Retry extraction", "फिर से जानकारी निकालें")}</Button><small>{t("Uses the current mode and consent settings. Existing corrections are retained.", "वर्तमान मोड और अनुमति इस्तेमाल होती है। पहले किए सुधार रखे जाते हैं।")}</small></div>
        {!!recent.length && <div className="document-audit-snippets"><h3>{t("Recent AI audit entries", "हाल के AI ऑडिट रिकॉर्ड")}</h3>{recent.map((entry) => <div key={entry.id}><span>{entry.provider} · {entry.purpose === "extraction" ? t("Extraction", "एक्सट्रैक्शन") : t("Draft wording", "ड्राफ्ट की भाषा")} · {entry.status}</span><small>{privacyTimestamp(entry.sentAt ?? entry.createdAt, language)} IST · {entry.payloadBytes.toLocaleString("en-IN")} {t("bytes", "बाइट")}</small><code>{entry.payloadSha256}</code></div>)}<Link className="text-button" to="/settings">{t("View audit history", "ऑडिट इतिहास देखें")}</Link></div>}
      </>}
    </section>
    <section className="privacy-section document-drafts-section">
      <div className="privacy-section-title"><FileText size={20} /><h2>{t("Prepare a draft", "ड्राफ्ट तैयार करें")}</h2></div>
      <p>{t("Start with an English or Hindi template filled from this record. Creating or copying a draft makes no AI request and sends no message.", "इस रिकॉर्ड की जानकारी से अंग्रेज़ी या हिन्दी टेम्पलेट बनाएँ। ड्राफ्ट बनाने या कॉपी करने पर AI अनुरोध या संदेश नहीं भेजा जाता।")}</p>
      <div className="draft-selectors">
        <label><span>{t("Draft type", "ड्राफ्ट का प्रकार")}</span><select value={kind} onChange={(event) => { setKind(event.target.value as DraftKind); setPolished(undefined); setCopied(false); }} disabled={polishState.isLoading}>
          <option value="renewal_email">{t("Renewal email", "नवीनीकरण ईमेल")}</option><option value="checklist">{t("Checklist", "जाँच सूची")}</option><option value="parent_message">{t("Message to parent", "माता-पिता को संदेश")}</option>
        </select></label>
        <label><span>{t("Draft language", "ड्राफ्ट की भाषा")}</span><select value={draftLanguage} onChange={(event) => { setDraftLanguage(event.target.value as DraftLanguage); setPolished(undefined); setCopied(false); }} disabled={polishState.isLoading}><option value="en">English</option><option value="hi">हिन्दी</option></select></label>
      </div>
      {!draftOpen && <Button variant="secondary" onClick={() => setDraftOpen(true)} disabled={!record.extraction || !record.item.inScope || record.item.status === "pending" || record.item.status === "processing"}>{t("Create local template", "स्थानीय टेम्पलेट बनाएँ")}</Button>}
      {draftOpen && draftQuery.isFetching && <Loading label={t("Preparing your template…", "आपका टेम्पलेट बन रहा है…")} />}
      {draftOpen && draftQuery.error && <Notice>{errorMessage(draftQuery.error)}</Notice>}
      {draftOpen && draft && !draftQuery.isFetching && <>
        {draft.reviewRequired && <Notice tone="info">{t("This draft needs your review. Missing or uncertain information is left as a prompt to check.", "इस ड्राफ्ट की समीक्षा ज़रूरी है। अधूरी या अस्पष्ट जानकारी की जगह जाँचने का संकेत दिया गया है।")}{draft.missingFields.length > 0 && <span> {draft.missingFields.map((field) => field.replaceAll("_", " ")).join(", ")}</span>}</Notice>}
        {!draftCurrent && <Notice tone="info">{t("The record changed. Refresh the template before using it.", "रिकॉर्ड बदल गया है। इस्तेमाल से पहले टेम्पलेट रीफ़्रेश करें।")}<Button variant="ghost" onClick={() => { setPolished(undefined); void draftQuery.refetch(); }}>{t("Refresh template", "टेम्पलेट रीफ़्रेश करें")}</Button></Notice>}
        <div className="draft-preview" aria-label={t("Draft text", "ड्राफ्ट का टेक्स्ट")}>
          <span className="draft-origin">{draft.generation === "template" ? t("Local template", "स्थानीय टेम्पलेट") : t("Externally polished — review before use", "बाहरी AI से भाषा बदली — इस्तेमाल से पहले जाँचें")}</span>
          {draft.subject && <h3>{draft.subject}</h3>}<pre>{draft.text}</pre>
        </div>
        <div className="draft-source-links"><span>{t("Source records", "स्रोत रिकॉर्ड")}:</span>{draft.sourceItemIds.map((sourceId, index) => <Link key={sourceId} to={`/documents/${encodeURIComponent(sourceId)}`}>{t("Document", "दस्तावेज़")} {index + 1}</Link>)}</div>
        <div className="draft-copy-row"><Button variant="secondary" onClick={() => void copyDraft()} disabled={!draftCurrent || unavailable}><Copy size={15} />{copied ? t("Copied", "कॉपी हुआ") : t("Copy draft", "ड्राफ्ट कॉपी करें")}</Button><small>{t("Nothing is sent to your parent, insurer or any other recipient.", "माता-पिता, बीमाकर्ता या किसी अन्य प्राप्तकर्ता को कुछ नहीं भेजा जाता।")}</small></div>
        <details className="draft-polish-details"><summary>{t("Optional: polish wording with external AI", "वैकल्पिक: बाहरी AI से भाषा सुधारें")}</summary>
          <p>{t("This is a separate external request. The draft is redacted first; the provider may improve wording only. Check dates, amounts and meaning afterward.", "यह अलग बाहरी अनुरोध है। पहले ड्राफ्ट में पहचान छिपाई जाती है; प्रदाता केवल भाषा सुधार सकता है। बाद में तारीख, राशि और अर्थ जाँचें।")}</p>
          {!settings?.externalAiEffective && <p><Link className="text-button" to="/settings">{t("External AI is blocked in privacy settings.", "गोपनीयता सेटिंग्स में बाहरी AI बंद है।")}</Link></p>}
          <div className="document-approval-row">
            {draftApproval ? <div className="approval-active"><span><Check size={15} />{t("One wording request approved", "भाषा सुधारने के एक अनुरोध की अनुमति")}</span><Button variant="ghost" disabled={busy} onClick={() => void revoke(draftApproval)}>{t("Revoke approval", "अनुमति रद्द करें")}</Button></div>
              : <Button variant="secondary" disabled={!canApprove || !draftCurrent || draft.reviewRequired} busy={approvalState.isLoading} onClick={() => void approve("draft_polish")}><LockKeyhole size={15} />{t("Approve one wording request", "भाषा सुधारने के एक अनुरोध की अनुमति दें")}</Button>}
            <Button variant="secondary" disabled={!canApprove || !draftApproval || !draftCurrent || draft.reviewRequired} busy={polishState.isLoading} onClick={() => void polishDraft()}>{t("Polish approved draft", "अनुमति वाले ड्राफ्ट की भाषा सुधारें")}</Button>
          </div>
        </details>
      </>}
      {!record.extraction && <p className="privacy-help">{t("Complete this document's fields before preparing a draft.", "ड्राफ्ट बनाने से पहले दस्तावेज़ की जानकारी भरें।")}</p>}
    </section>
  </div>;
}
