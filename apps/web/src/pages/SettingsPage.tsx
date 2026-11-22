import { Database, FileText, RefreshCw, ShieldCheck, Trash2 } from "lucide-react";
import { useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import type { PrivacySettings } from "@caredesk/shared";
import { useGetAiAuditQuery, useGetPrivacySettingsQuery, useUpdatePrivacySettingsMutation,
  useGetCorrectionRulesQuery, useDeleteCorrectionRuleMutation, useGetCorrectionAuditQuery } from "../api";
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
    <p>{t("Triage uses these exact sender domains, subject or filename keywords, file type and a content-hash cache. A matching sender is a useful signal, not proof that an email is genuine. No model classifies your inbox.", "दस्तावेज़ की छँटाई में ये सही प्रेषक डोमेन, विषय या फ़ाइल नाम के कीवर्ड, फ़ाइल प्रकार और सामग्री के हैश का कैश इस्तेमाल होता है। डोमेन मिलना एक संकेत है, ईमेल असली होने का प्रमाण नहीं। इनबॉक्स की छँटाई कोई मॉडल नहीं करता।")}</p>
    <label className="field-label" htmlFor="sender-allowlist">{t("One domain per line", "हर पंक्ति में एक डोमेन")}</label>
    <textarea id="sender-allowlist" rows={4} value={domains} onChange={(event) => { setDomains(event.target.value); setSaved(false); }} disabled={state.isLoading} placeholder="insurer.example" autoCapitalize="none" spellCheck={false} aria-describedby="sender-allowlist-help" />
    <small id="sender-allowlist-help">{t("Leave empty to trust no sender domain. Subdomains need their own entry.", "किसी डोमेन को अनुमति न देनी हो तो खाली रखें। सबडोमेन अलग से जोड़ें।")}</small>
    {error && <Notice>{error}</Notice>}
    {saved && <Notice tone="success">{t("Sender allow-list saved.", "प्रेषक डोमेन सहेजे गए।")}</Notice>}
    <Button type="submit" variant="secondary" busy={state.isLoading}>{t("Save sender domains", "प्रेषक डोमेन सहेजें")}</Button>
  </form>;
}

function LearnedRules() {
  const { t, language } = useLanguage();
  const rules = useGetCorrectionRulesQuery(undefined, { refetchOnMountOrArgChange: true });
  const audit = useGetCorrectionAuditQuery(undefined, { refetchOnMountOrArgChange: true });
  const [remove, removal] = useDeleteCorrectionRuleMutation();
  const [error, setError] = useState<string>();
  const [confirm, setConfirm] = useState<string>();
  const deleteRule = async (id: string) => {
    try { setError(undefined); await remove(id).unwrap(); setConfirm(undefined); }
    catch (failure) { setError(errorMessage(failure)); }
  };
  return <section className="privacy-section">
    <div className="privacy-section-title"><FileText size={20} /><h2>{t("Learned correction rules", "सुधार से सीखे गए नियम")}</h2></div>
    <p>{t("Rules remember a provider or sender's label and position, not the personal value you corrected. The next document is read again using that label. Removing a rule stops future use; existing records stay unchanged.", "नियम प्रदाता या प्रेषक का लेबल और स्थान याद रखते हैं, सुधारा गया व्यक्तिगत मान नहीं। अगले दस्तावेज़ को उसी लेबल से फिर पढ़ा जाता है। नियम हटाने पर आगे उसका उपयोग रुकता है; पुराने रिकॉर्ड नहीं बदलते।")}</p>
    {error && <Notice>{error}</Notice>}
    {rules.isLoading ? <Loading /> : rules.error ? <Notice>{errorMessage(rules.error)}</Notice> : !rules.data?.rules.length
      ? <p>{t("No correction rules have been learned yet.", "अभी कोई सुधार नियम नहीं सीखा गया है।")}</p>
      : <div className="privacy-audit-table-wrap"><table className="privacy-audit-table"><thead><tr><th>{t("Provider / sender", "प्रदाता / प्रेषक")}</th><th>{t("Field and label", "फ़ील्ड और लेबल")}</th><th>{t("Supporting corrections", "समर्थन वाले सुधार")}</th><th>{t("Manage", "बदलें")}</th></tr></thead><tbody>{rules.data.rules.map((rule) => <tr key={rule.id}>
        <td><strong>{rule.scopeKey}</strong><small>{rule.scopeType}</small></td>
        <td><strong>{rule.field.replaceAll("_", " ")}</strong><small>{rule.label}</small><small>{rule.page ? `${t("Page", "पृष्ठ")} ${rule.page} · ` : ""}{rule.line ? `${t("Line", "पंक्ति")} ${rule.line}` : ""}</small></td>
        <td>{rule.supportCount}</td><td>{confirm === rule.id ? <><p>{t("Delete this rule?", "यह नियम हटाएँ?")}</p><Button variant="danger" busy={removal.isLoading} onClick={() => void deleteRule(rule.id)}>{t("Delete rule", "नियम हटाएँ")}</Button><Button variant="ghost" disabled={removal.isLoading} onClick={() => setConfirm(undefined)}>{t("Cancel", "रद्द करें")}</Button></> : <Button variant="ghost" disabled={removal.isLoading} onClick={() => setConfirm(rule.id)}><Trash2 size={14} />{t("Delete", "हटाएँ")}</Button>}</td>
      </tr>)}</tbody></table></div>}
    <details><summary>{t("Correction rule audit history", "सुधार नियमों का ऑडिट इतिहास")}</summary>
      {audit.error ? <Notice>{errorMessage(audit.error)}</Notice> : !audit.data?.entries.length ? <p>{t("No rule events recorded.", "कोई नियम घटना दर्ज नहीं है।")}</p> : <ul>{audit.data.entries.map((entry) => <li key={entry.id}>{entry.event} · {entry.scopeKey} · {entry.field.replaceAll("_", " ")} · {privacyTimestamp(entry.createdAt, language)} IST</li>)}</ul>}
    </details>
  </section>;
}

export function SettingsPage() {
  const { t, language } = useLanguage();
  const privacy = useGetPrivacySettingsQuery(undefined, { refetchOnMountOrArgChange: true, refetchOnFocus: true });
  const audit = useGetAiAuditQuery(undefined, { refetchOnMountOrArgChange: true });
  const settings = privacy.data;
  if (privacy.isLoading) return <Loading />;
  if (!settings || privacy.error) return <div className="page-error"><Notice>{privacy.error ? errorMessage(privacy.error) : t("Privacy settings are unavailable.", "गोपनीयता सेटिंग्स उपलब्ध नहीं हैं।")}</Notice><Button variant="secondary" onClick={() => void privacy.refetch()}>{t("Try again", "फिर कोशिश करें")}</Button></div>;
  return <div className="privacy-settings-page">
    <div className="page-heading"><span className="eyebrow">{t("SERVER PROCESSING", "सर्वर पर प्रक्रिया")}</span><h1>{t("Privacy and learned rules", "गोपनीयता और सीखे हुए नियम")}</h1><p>{t("CareDesk runs OCR, rules and its document classifier on the app server. No language model or external AI service is available.", "CareDesk ऐप सर्वर पर OCR, नियम और दस्तावेज़ वर्गीकरण चलाता है। कोई भाषा मॉडल या बाहरी AI सेवा उपलब्ध नहीं है।")}</p></div>
    <div className="privacy-settings-grid">
      <section className="privacy-section">
        <div className="privacy-section-title"><ShieldCheck size={21} /><h2>{t("No language models or external AI", "कोई भाषा मॉडल या बाहरी AI नहीं")}</h2></div>
        <p><span className="processing-mode-badge"><ShieldCheck size={14} aria-hidden="true" />{settings.localOnly && settings.extractionMode === "rules" && !settings.externalAiEffective
          ? t("Processing: fully local", "प्रक्रिया: पूरी तरह स्थानीय")
          : t("Processing status unavailable", "प्रक्रिया की स्थिति उपलब्ध नहीं")}</span></p>
        <p>{t("Local processing means OCR and rules run on the CareDesk application server. Your configured Supabase database can still store the records listed below. This does not mean that all data stays on your phone or computer.", "स्थानीय प्रक्रिया का मतलब है कि OCR और नियम CareDesk ऐप सर्वर पर चलते हैं। नीचे दिए गए रिकॉर्ड आपके चुने हुए Supabase डेटाबेस में सहेजे जा सकते हैं। इसका मतलब यह नहीं है कि सारा डेटा केवल आपके फ़ोन या कंप्यूटर पर रहता है।")}</p>
        <div className="privacy-current-mode"><span>{t("Extraction", "जानकारी निकालना")}</span><strong>{t("Server rules + OCR", "सर्वर नियम + OCR")}</strong></div>
        <p>{t("There is no setting, document approval or API key that enables a language model. Older approvals cannot be used. Uncertain fields stay in review instead of producing confident alerts.", "कोई सेटिंग, दस्तावेज़ अनुमति या API कुंजी भाषा मॉडल चालू नहीं कर सकती। पुरानी अनुमतियाँ उपयोग नहीं हो सकतीं। अस्पष्ट फ़ील्ड निश्चित अलर्ट बनाने के बजाय समीक्षा में रहती हैं।")}</p>
        <dl className="privacy-details"><div><dt>{t("OCR on app server", "ऐप सर्वर पर OCR")}</dt><dd>{settings.ocrEnabled ? t("Enabled — English and Hindi", "चालू — अंग्रेज़ी और हिन्दी") : t("Disabled — scans need review", "बंद — स्कैन की समीक्षा ज़रूरी")}</dd></div><div><dt>{t("Language models", "भाषा मॉडल")}</dt><dd>{t("Unavailable", "उपलब्ध नहीं")}</dd></div></dl>
      </section>
      <section className="privacy-section privacy-disclosures">
        <div className="privacy-section-title"><Database size={21} /><h2>{t("Where your data goes", "आपका डेटा कहाँ जाता है")}</h2></div>
        <p>{t("Your browser connects to the CareDesk app server. The server reads selected Google Drive and Gmail sources and processes them with OCR and rules. Extracted records and short excerpts are stored in the configured PostgreSQL database, which can be hosted on Supabase.", "आपका ब्राउज़र CareDesk ऐप सर्वर से जुड़ता है। सर्वर चुने हुए Google Drive और Gmail स्रोत पढ़कर OCR और नियमों से जानकारी निकालता है। निकाले गए रिकॉर्ड और छोटे अंश चुने हुए PostgreSQL डेटाबेस में सहेजे जाते हैं, जो Supabase पर हो सकता है।")}</p>
        <dl className="privacy-details"><div><dt>{t("Database", "डेटाबेस")}</dt><dd>{settings.databaseLocation === "loopback" ? t("PostgreSQL on the app server", "ऐप सर्वर पर PostgreSQL") : t("Hosted Supabase PostgreSQL", "Supabase पर PostgreSQL")}</dd></div><div><dt>{t("Queue", "कतार")}</dt><dd>{settings.redisLocation === "loopback" ? t("Redis on the app server", "ऐप सर्वर पर Redis") : t("Private Redis in this deployment", "इस डिप्लॉयमेंट का निजी Redis")}</dd></div></dl>
        <h3>{t("What CareDesk stores", "CareDesk क्या सहेजता है")}</h3><ul>{settings.disclosures.stored.map((entry, index) => <li key={index}>{entry}</li>)}</ul>
        <h3>{t("Network activity", "नेटवर्क का उपयोग")}</h3><ul>{settings.disclosures.outbound.map((entry, index) => <li key={index}>{entry}</li>)}</ul>
        <h3>{t("Not retained", "नहीं रखा जाता")}</h3><ul>{settings.disclosures.notStored.map((entry, index) => <li key={index}>{entry}</li>)}</ul>
      </section>
      <SenderAllowlist key={settings.senderAllowlist.join("\n")} settings={settings} />
      <section className="privacy-section privacy-delete-section"><div className="privacy-section-title"><Trash2 size={20} /><h2>{t("Delete your CareDesk data", "आपका CareDesk डेटा हटाएँ")}</h2></div><p>{t("Delete family profiles, source connections, records, excerpts, learned rules and audit history. Google originals remain. You will be signed out.", "परिवार प्रोफ़ाइल, स्रोत कनेक्शन, रिकॉर्ड, अंश, सीखे नियम और ऑडिट इतिहास हटाएँ। Google की मूल फ़ाइलें रहेंगी। आप साइन आउट हो जाएँगे।")}</p><DeleteDataControl placement="settings" /></section>
    </div>
    <LearnedRules />
    <details className="privacy-section"><summary>{t("Historical external-processing audit", "पुराना बाहरी प्रक्रिया ऑडिट")}</summary><p>{t("Read-only history from older releases. This version cannot create an external AI request. Times are shown in India Standard Time.", "पुराने संस्करणों का केवल पढ़ने योग्य इतिहास। यह संस्करण बाहरी AI अनुरोध नहीं बना सकता। समय भारतीय मानक समय में है।")}</p><Button variant="secondary" busy={audit.isFetching} onClick={() => void audit.refetch()}><RefreshCw size={15} />{t("Refresh history", "इतिहास रीफ़्रेश करें")}</Button>
      {audit.error ? <Notice>{errorMessage(audit.error)}</Notice> : !audit.data?.entries.length ? <p>{t("No historical external requests recorded.", "कोई पुराना बाहरी अनुरोध दर्ज नहीं है।")}</p> : <div className="privacy-audit-table-wrap"><table className="privacy-audit-table"><thead><tr><th>{t("Document", "दस्तावेज़")}</th><th>{t("Provider / time", "प्रदाता / समय")}</th><th>{t("Payload hash / bytes", "डेटा हैश / बाइट")}</th><th>{t("Status", "स्थिति")}</th></tr></thead><tbody>{audit.data.entries.map((entry) => <tr key={entry.id}><td><Link to={`/documents/${encodeURIComponent(entry.itemId)}`}>{t("Open document", "दस्तावेज़ खोलें")}</Link></td><td>{entry.provider}<small>{privacyTimestamp(entry.createdAt, language)} IST</small></td><td><code className="privacy-hash">{entry.payloadSha256}</code><small>{entry.payloadBytes} {t("bytes", "बाइट")}</small></td><td>{entry.status}</td></tr>)}</tbody></table></div>}
    </details>
  </div>;
}
