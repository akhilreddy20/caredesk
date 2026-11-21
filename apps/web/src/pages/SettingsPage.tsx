import { Database, FileText, LockKeyhole, RefreshCw, ShieldCheck, Trash2 } from "lucide-react";
import { useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import type { PrivacySettings } from "@caredesk/shared";
import { useGetAiAuditQuery, useGetPrivacySettingsQuery, useUpdatePrivacySettingsMutation, type PrivacySettingsPatch } from "../api";
import { Button, Loading, Notice } from "../components";
import { useLanguage } from "../i18n";
import { errorMessage } from "../lib";
import { DeleteDataControl } from "../privacy-controls";

export function privacyTimestamp(value: string | null, language: "en" | "hi"): string {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : new Intl.DateTimeFormat(language === "hi" ? "hi-IN" : "en-IN", {
    dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata",
  }).format(date);
}

function SenderAllowlist({ settings }: { settings: PrivacySettings }) {
  const { t } = useLanguage();
  const [domains, setDomains] = useState(settings.senderAllowlist.join("\n"));
  const [update, state] = useUpdatePrivacySettingsMutation();
  const [error, setError] = useState<string>();
  const [saved, setSaved] = useState(false);
  const save = async (event: FormEvent) => {
    event.preventDefault();
    try {
      setError(undefined); setSaved(false);
      const senderAllowlist = [...new Set(domains.split(/[\s,]+/u).map((domain) => domain.trim().toLowerCase()).filter(Boolean))];
      if (senderAllowlist.some((domain) => /[/@:*?#]/u.test(domain))) {
        throw new Error(t("Enter exact domains only, without addresses, URLs or wildcards.", "केवल सही डोमेन लिखें; ईमेल पता, URL या वाइल्डकार्ड नहीं।"));
      }
      await update({ senderAllowlist }).unwrap();
      setSaved(true);
    } catch (failure) { setError(errorMessage(failure)); }
  };
  return <form className="privacy-section" onSubmit={(event) => void save(event)}>
    <div className="privacy-section-title"><FileText size={20} /><h2>{t("Sender allow-list", "अनुमत प्रेषकों के डोमेन")}</h2></div>
    <p>{t("Triage uses document keywords and these exact sender domains. A matching sender is a useful signal, not proof that an email is genuine. No model classifies your inbox.", "दस्तावेज़ की छँटाई में कीवर्ड और ये सही प्रेषक डोमेन इस्तेमाल होते हैं। डोमेन मिलना एक संकेत है, ईमेल असली होने का प्रमाण नहीं। इनबॉक्स की छँटाई कोई मॉडल नहीं करता।")}</p>
    <label className="field-label" htmlFor="sender-allowlist">{t("One domain per line", "हर पंक्ति में एक डोमेन")}</label>
    <textarea id="sender-allowlist" rows={4} value={domains} onChange={(event) => { setDomains(event.target.value); setSaved(false); }} disabled={state.isLoading} placeholder="insurer.example" autoCapitalize="none" spellCheck={false} aria-describedby="sender-allowlist-help" />
    <small id="sender-allowlist-help">{t("Leave empty to trust no sender domain. Subdomains need their own entry.", "किसी डोमेन को अनुमति न देनी हो तो खाली रखें। सबडोमेन अलग से जोड़ें।")}</small>
    {error && <Notice>{error}</Notice>}
    {saved && <Notice tone="success">{t("Sender allow-list saved.", "प्रेषक डोमेन सहेजे गए।")}</Notice>}
    <Button type="submit" variant="secondary" busy={state.isLoading}>{t("Save sender domains", "प्रेषक डोमेन सहेजें")}</Button>
  </form>;
}

export function SettingsPage() {
  const { t, language } = useLanguage();
  const privacy = useGetPrivacySettingsQuery(undefined, { refetchOnMountOrArgChange: true, refetchOnFocus: true });
  const audit = useGetAiAuditQuery(undefined, { refetchOnMountOrArgChange: true });
  const [update, updateState] = useUpdatePrivacySettingsMutation();
  const [error, setError] = useState<string>();
  const settings = privacy.data;
  const change = async (patch: Partial<PrivacySettingsPatch>) => {
    try { setError(undefined); await update(patch).unwrap(); }
    catch (failure) { setError(errorMessage(failure)); }
  };
  if (privacy.isLoading) return <Loading />;
  if (!settings || privacy.error) return <div className="page-error">
    <Notice>{privacy.error ? errorMessage(privacy.error) : t("Privacy settings are unavailable.", "गोपनीयता सेटिंग्स उपलब्ध नहीं हैं।")}</Notice>
    <Button variant="secondary" onClick={() => void privacy.refetch()}>{t("Try again", "फिर कोशिश करें")}</Button>
  </div>;
  const busy = updateState.isLoading || privacy.isFetching;
  const modeLabel = settings.extractionMode === "rules" ? t("Rules and local OCR", "नियम और स्थानीय OCR")
    : settings.extractionMode === "local" ? t("Local model", "स्थानीय मॉडल") : t("Hybrid — rules first", "हाइब्रिड — पहले नियम");
  return <div className="privacy-settings-page">
    <div className="page-heading">
      <span className="eyebrow">{t("YOUR DATA, YOUR CHOICE", "आपका डेटा, आपका चुनाव")}</span>
      <h1>{t("Privacy settings", "गोपनीयता सेटिंग्स")}</h1>
      <p>{t("Choose whether a document may leave the CareDesk server for external AI processing.", "तय करें कि बाहरी AI की प्रक्रिया के लिए कोई दस्तावेज़ CareDesk सर्वर से बाहर जा सकता है या नहीं।")}</p>
    </div>
    {error && <Notice onDismiss={() => setError(undefined)}>{error}</Notice>}
    <div className="privacy-settings-grid">
      <section className="privacy-section privacy-processing-section">
        <div className="privacy-section-title"><ShieldCheck size={21} /><h2>{t("Processing controls", "प्रक्रिया के विकल्प")}</h2></div>
        <div className="privacy-current-mode"><span>{t("Configured extraction", "चुना हुआ एक्सट्रैक्शन")}</span><strong>{modeLabel}</strong></div>
        <p>{t("The server configuration selects the extractor. These account controls decide whether it may contact an external AI provider.", "सर्वर की सेटिंग एक्सट्रैक्टर चुनती है। आपके खाते के ये विकल्प तय करते हैं कि वह बाहरी AI प्रदाता से संपर्क कर सकता है या नहीं।")}</p>
        <label className="privacy-switch-row">
          <span><strong>{t("Local-only mode", "केवल स्थानीय मोड")}</strong><small>{t("Block every external AI request for this account. Local OCR and a configured local model may still run.", "इस खाते के सभी बाहरी AI अनुरोध रोकें। स्थानीय OCR और चुना हुआ स्थानीय मॉडल फिर भी चल सकते हैं।")}</small></span>
          <input type="checkbox" role="switch" checked={settings.localOnly || settings.globalLocalOnly} disabled={busy || settings.globalLocalOnly} onChange={(event) => void change({ localOnly: event.target.checked })} />
        </label>
        {settings.globalLocalOnly && <Notice tone="info">{t("Local-only mode is enforced by the server administrator and cannot be disabled here.", "सर्वर व्यवस्थापक ने केवल स्थानीय मोड लागू किया है; इसे यहाँ बंद नहीं किया जा सकता।")}</Notice>}
        <label className="privacy-switch-row">
          <span><strong>{t("Allow external AI", "बाहरी AI की अनुमति")}</strong><small>{t("Off by default. Enabling this still requires separate, one-time approval for each document and purpose. Turning it off revokes unused approvals.", "डिफ़ॉल्ट रूप से बंद। इसे चालू करने पर भी हर दस्तावेज़ और काम के लिए अलग, एक बार की अनुमति ज़रूरी है। बंद करने पर बची हुई अनुमतियाँ रद्द होती हैं।")}</small></span>
          <input type="checkbox" role="switch" checked={settings.allowExternalAi} disabled={busy || settings.localOnly || settings.globalLocalOnly} onChange={(event) => void change({ allowExternalAi: event.target.checked })} />
        </label>
        <div className={`privacy-gate ${settings.externalAiEffective ? "privacy-gate-approval" : ""}`} role="status">
          <LockKeyhole size={17} />
          <p>{settings.externalAiEffective
            ? t("External AI is available only after document approval. No permission is granted by opening a page or creating a template draft.", "बाहरी AI केवल दस्तावेज़ की अनुमति के बाद उपलब्ध है। पेज खोलने या टेम्पलेट बनाने से अनुमति नहीं मिलती।")
            : t("External AI is blocked. Nothing is sent to an AI provider under the current settings.", "बाहरी AI बंद है। वर्तमान सेटिंग्स में किसी AI प्रदाता को कुछ नहीं भेजा जाता।")}</p>
        </div>
        <dl className="privacy-details">
          <div><dt>{t("External provider", "बाहरी प्रदाता")}</dt><dd>{settings.externalProvider ?? t("Not configured", "सेट नहीं है")}</dd></div>
          <div><dt>{t("External model", "बाहरी मॉडल")}</dt><dd>{settings.externalModel ?? "—"}</dd></div>
          <div><dt>{t("Rules confidence threshold", "नियमों का विश्वास स्तर")}</dt><dd>{Math.round(settings.hybridThreshold * 100)}%</dd></div>
          <div><dt>{t("Local OCR", "स्थानीय OCR")}</dt><dd>{settings.ocrEnabled ? t("Enabled — English and Hindi", "चालू — अंग्रेज़ी और हिन्दी") : t("Disabled", "बंद")}</dd></div>
          <div><dt>{t("Local model endpoint", "स्थानीय मॉडल का पता")}</dt><dd><code>{settings.localModelEndpoint}</code></dd></div>
        </dl>
        {!settings.externalConfigured && <p className="privacy-help">{t("An external provider has not been configured. An account opt-in alone cannot enable external requests.", "बाहरी प्रदाता सेट नहीं है। केवल खाते में अनुमति देने से बाहरी अनुरोध चालू नहीं होते।")}</p>}
      </section>
      <section className="privacy-section privacy-disclosures">
        <div className="privacy-section-title"><Database size={21} /><h2>{t("Where your data goes", "आपका डेटा कहाँ जाता है")}</h2></div>
        <p>{t("Local-only refers to AI processing. Google connections still use the network, and a remotely configured database or Redis service receives the data described below.", "केवल स्थानीय विकल्प AI की प्रक्रिया पर लागू होता है। Google कनेक्शन फिर भी नेटवर्क इस्तेमाल करते हैं; रिमोट डेटाबेस या Redis को नीचे बताया गया डेटा मिलता है।")}</p>
        <dl className="privacy-details">
          <div><dt>{t("Database", "डेटाबेस")}</dt><dd>{settings.databaseLocation === "loopback" ? t("On this server", "इसी सर्वर पर") : t("Remote host", "रिमोट होस्ट")}</dd></div>
          <div><dt>{t("Redis / queue", "Redis / कतार")}</dt><dd>{settings.redisLocation === "loopback" ? t("On this server", "इसी सर्वर पर") : t("Remote host", "रिमोट होस्ट")}</dd></div>
        </dl>
        <h3>{t("Stored by CareDesk", "CareDesk में सहेजा जाता है")}</h3>
        <ul>{settings.disclosures.stored.map((entry, index) => <li key={index}>{entry}</li>)}</ul>
        <h3>{t("May leave this server", "इस सर्वर से बाहर जा सकता है")}</h3>
        <ul>{settings.disclosures.outbound.map((entry, index) => <li key={index}>{entry}</li>)}</ul>
        <h3>{t("Not retained by CareDesk", "CareDesk में नहीं रखा जाता")}</h3>
        <ul>{settings.disclosures.notStored.map((entry, index) => <li key={index}>{entry}</li>)}</ul>
        <p className="privacy-help">{t("Redaction reduces identifying details; it does not make medical or financial text anonymous. The placeholder mapping stays on the server and is not included in provider requests or audit records.", "पहचान छिपाने से व्यक्तिगत विवरण कम होते हैं; स्वास्थ्य या वित्तीय टेक्स्ट पूरी तरह अनाम नहीं होता। प्लेसहोल्डर का मिलान सर्वर पर रहता है और प्रदाता अनुरोध या ऑडिट रिकॉर्ड में शामिल नहीं होता।")}</p>
      </section>
      <SenderAllowlist key={settings.senderAllowlist.join("\n")} settings={settings} />
      <section className="privacy-section privacy-delete-section">
        <div className="privacy-section-title"><Trash2 size={20} /><h2>{t("Delete your CareDesk data", "आपका CareDesk डेटा हटाएँ")}</h2></div>
        <p>{t("Remove this account's family profiles, connections, records, excerpts, approvals and audit history. Original files and messages remain in Google. You will be signed out.", "इस खाते की परिवार प्रोफ़ाइल, कनेक्शन, रिकॉर्ड, अंश, अनुमतियाँ और ऑडिट इतिहास हटाएँ। मूल फ़ाइलें और ईमेल Google में रहेंगे। आप साइन आउट हो जाएँगे।")}</p>
        <DeleteDataControl placement="settings" />
      </section>
    </div>
    <section className="privacy-section privacy-audit-section">
      <div className="privacy-audit-heading"><div><h2>{t("External AI audit history", "बाहरी AI का ऑडिट इतिहास")}</h2><p>{t("Recent requests and blocked attempts. Times are shown in India Standard Time. The log stores a hash and byte count, never the sent text or placeholder mapping.", "हाल के अनुरोध और रोके गए प्रयास। समय भारतीय मानक समय में है। लॉग में हैश और बाइट संख्या रहती है; भेजा गया टेक्स्ट या प्लेसहोल्डर मिलान नहीं।")}</p></div><Button variant="secondary" busy={audit.isFetching} onClick={() => void audit.refetch()}><RefreshCw size={15} />{t("Refresh", "रीफ़्रेश")}</Button></div>
      {audit.isLoading ? <Loading /> : audit.error ? <Notice>{errorMessage(audit.error)}</Notice> : !audit.data?.entries.length ? <p className="privacy-empty">{t("No AI requests are recorded in this audit history.", "इस ऑडिट इतिहास में कोई AI अनुरोध दर्ज नहीं है।")}</p> : <div className="privacy-audit-table-wrap"><table className="privacy-audit-table">
        <thead><tr><th>{t("Document / purpose", "दस्तावेज़ / काम")}</th><th>{t("Provider / time (IST)", "प्रदाता / समय (IST)")}</th><th>{t("Payload record", "भेजे गए डेटा का रिकॉर्ड")}</th><th>{t("Status", "स्थिति")}</th></tr></thead>
        <tbody>{audit.data.entries.map((entry) => <tr key={entry.id}>
          <td><Link to={`/documents/${encodeURIComponent(entry.itemId)}`}>{t("Open document", "दस्तावेज़ खोलें")}</Link><small>{entry.purpose === "extraction" ? t("Extraction", "जानकारी निकालना") : t("Draft wording", "ड्राफ्ट की भाषा")}</small></td>
          <td><strong>{entry.provider}</strong><small>{entry.model}</small><small>{privacyTimestamp(entry.createdAt, language)}</small></td>
          <td><span>{entry.payloadBytes.toLocaleString(language === "hi" ? "hi-IN" : "en-IN")} {t("bytes", "बाइट")}</span><code className="privacy-hash">{entry.payloadSha256}</code></td>
          <td><span className={`privacy-audit-status privacy-audit-${entry.status}`}>{entry.status}</span></td>
        </tr>)}</tbody>
      </table></div>}
    </section>
  </div>;
}
