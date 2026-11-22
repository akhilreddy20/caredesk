import { BarChart3, CheckCircle2, RefreshCw, ShieldCheck } from "lucide-react";
import { Link } from "react-router-dom";
import type { EvaluationReport } from "@caredesk/shared";
import { useGetEvaluationReportQuery } from "../api";
import { Button, Loading, Notice } from "../components";
import { useLanguage } from "../i18n";
import { errorMessage } from "../lib";
import "./evaluation.css";

const displayDate = (value: string | null) => value && /^\d{4}-\d{2}-\d{2}$/.test(value)
  ? `${value.slice(8, 10)}/${value.slice(5, 7)}/${value.slice(0, 4)}` : "—";

export function EvaluationPageView({ report, busy, onRefresh }: { report: EvaluationReport; busy: boolean; onRefresh: () => void }) {
  const { t, language } = useLanguage();
  const percent = (value: number) => new Intl.NumberFormat(language === "hi" ? "hi-IN" : "en-IN", { style: "percent", maximumFractionDigits: 1 }).format(value);
  const number = (value: number) => new Intl.NumberFormat(language === "hi" ? "hi-IN" : "en-IN", { maximumFractionDigits: 1 }).format(value);
  const labels = {
    generic: t("Generic rules", "सामान्य नियम"),
    profiles: t("With provider profiles", "प्रदाता प्रोफ़ाइल के साथ"),
    corrected: t("After user corrections", "उपयोगकर्ता के सुधारों के बाद"),
  };
  const descriptions = {
    generic: t("Common labels and parsers, without provider profiles or learned rules.", "प्रदाता प्रोफ़ाइल या सीखे नियमों के बिना सामान्य लेबल और पार्सर।"),
    profiles: t("The same documents, with provider-specific labels enabled.", "वही दस्तावेज़, प्रदाता के विशेष लेबल चालू करके।"),
    corrected: t("The same documents, after learning labels from five separate teaching corrections.", "वही दस्तावेज़, पाँच अलग प्रशिक्षण सुधारों से लेबल सीखने के बाद।"),
  };
  const measuredLocalRun = report.synthetic && report.aiTransfer.bytes === 0 && report.aiTransfer.networkAttempts === 0
    && report.aiTransfer.guardInstalled && report.aiTransfer.scope === "this_fixture_run";
  const generatedAt = new Intl.DateTimeFormat(language === "hi" ? "hi-IN" : "en-IN", {
    dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata",
  }).format(new Date(report.generatedAt));
  const demo = report.correctionDemo;
  return <div className="evaluation-page">
    <div className="page-heading"><span className="eyebrow">{t("SAME DOCUMENTS, THREE CHECKS", "वही दस्तावेज़, तीन जाँच")}</span><h1>{t("Rules evaluation", "नियमों का मूल्यांकन")}</h1>
      <p>{t("Compare local extraction on a fixed set of synthetic documents. These results help check the rules; they are not a promise of accuracy on your family's paperwork.", "स्थिर नमूना दस्तावेज़ों पर स्थानीय जानकारी निकालने के परिणामों की तुलना करें। इससे नियमों की जाँच होती है; आपके परिवार के दस्तावेज़ों पर इतनी ही सटीकता की गारंटी नहीं है।")}</p></div>
    <div className="evaluation-run-meta"><span>{t("Run", "परीक्षण")}: {generatedAt} IST</span><Button variant="secondary" busy={busy} onClick={onRefresh}><RefreshCw size={16} />{t("Refresh report", "रिपोर्ट रीफ़्रेश करें")}</Button></div>
    <section aria-label={t("Field accuracy comparison", "फ़ील्ड की सटीकता की तुलना")} className="evaluation-metrics">
      {report.comparison.map(result => <article className="privacy-section evaluation-metric" key={result.mode}>
        <span className="evaluation-metric-step">{labels[result.mode]}</span>
        <strong className="evaluation-metric-value">{percent(result.fieldAccuracy.accuracy)}</strong>
        <span className="evaluation-metric-label">{t("field accuracy", "फ़ील्ड की सटीकता")}</span>
        <p>{result.fieldAccuracy.correct} / {result.fieldAccuracy.total} {t("field comparisons correct", "फ़ील्ड की तुलना सही")}</p>
        <p>{descriptions[result.mode]}</p>
      </article>)}
    </section>
    {measuredLocalRun ? <div className="evaluation-ai-disclosure" role="status"><ShieldCheck size={22} /><div>
      <strong>{t("Data that left the server: 0 bytes to AI services", "सर्वर से AI सेवाओं को भेजा गया डेटा: 0 बाइट")}</strong>
      <p>{t("Measured for this synthetic fixture run with the network guard installed. Google connections and configured database traffic are explained in Privacy settings.", "यह माप नेटवर्क गार्ड चालू रहते इस नमूना परीक्षण का है। Google कनेक्शन और चुने हुए डेटाबेस के नेटवर्क उपयोग की जानकारी गोपनीयता सेटिंग्स में है।")} <Link to="/settings">{t("Open settings", "सेटिंग्स खोलें")}</Link></p>
    </div></div> : <Notice tone="info">{t("AI-transfer measurement is unavailable for this report.", "इस रिपोर्ट में AI को भेजे गए डेटा का माप उपलब्ध नहीं है।")}</Notice>}
    <section className="privacy-section evaluation-details">
      <div className="privacy-section-title"><BarChart3 size={20} /><h2>{t("What was compared", "किसकी तुलना हुई")}</h2></div>
      <p>{t(`${report.documentCount} documents × ${report.fieldCount} measured fields were scored in every mode. Missing answers and review cases stay in the denominator. The same acquired text and OCR were used across all three runs.`, `हर तरीके में ${report.documentCount} दस्तावेज़ों के ${report.fieldCount} फ़ील्ड जाँचे गए। खाली उत्तर और समीक्षा वाले मामले कुल गिनती में शामिल हैं। तीनों परीक्षणों में वही पाठ और OCR इस्तेमाल हुआ।`)}</p>
      <ul className="evaluation-fixtures">
        <li>{t("Main documents", "मुख्य दस्तावेज़")}: {report.groups.main}</li>
        <li>{t("English/Hindi scans", "अंग्रेज़ी/हिन्दी स्कैन")}: {report.groups.scans}</li>
        <li>{t("Provider-profile examples", "प्रदाता प्रोफ़ाइल के उदाहरण")}: {report.groups.providerProfiles}</li>
        <li>{t("Separate correction hold-outs", "सुधार से अलग रखे गए परीक्षण दस्तावेज़")}: {report.groups.correctionHoldout}</li>
      </ul>
      <p>{t(`${report.corrections.teachingCount} teaching documents for ${report.corrections.provider} are excluded from the scored set. Its ${report.corrections.heldOutCount} held-out documents have different values.`, `${report.corrections.provider} के ${report.corrections.teachingCount} प्रशिक्षण दस्तावेज़ अंक वाले समूह में शामिल नहीं हैं। अलग रखे गए ${report.corrections.heldOutCount} परीक्षण दस्तावेज़ों में मान अलग हैं।`)}</p>
      <div className="privacy-audit-table-wrap"><table className="privacy-audit-table evaluation-table"><caption>{t("Additional checks on the same fixture set", "उन्हीं नमूना दस्तावेज़ों की अतिरिक्त जाँच")}</caption><thead><tr><th scope="col">{t("Check", "जाँच")}</th>{report.comparison.map(result => <th key={result.mode} scope="col">{labels[result.mode]}</th>)}</tr></thead><tbody>
        <tr><th scope="row">{t("Document type", "दस्तावेज़ प्रकार")}</th>{report.comparison.map(result => <td key={result.mode}>{percent(result.docTypeAccuracy.accuracy)}<small>{result.docTypeAccuracy.correct}/{result.docTypeAccuracy.total}</small></td>)}</tr>
        <tr><th scope="row">{t("Person assignment", "व्यक्ति से मिलान")}</th>{report.comparison.map(result => <td key={result.mode}>{percent(result.personAssignmentAccuracy.accuracy)}<small>{result.personAssignmentAccuracy.correct}/{result.personAssignmentAccuracy.total}</small></td>)}</tr>
        <tr><th scope="row">{t("Needs review", "समीक्षा ज़रूरी")}</th>{report.comparison.map(result => <td key={result.mode}>{percent(result.needsReview.rate)}<small>{result.needsReview.count}/{result.needsReview.total}</small></td>)}</tr>
        <tr><th scope="row">{t("Processing failures", "प्रक्रिया में असफल")}</th>{report.comparison.map(result => <td key={result.mode}>{result.failedDocuments}</td>)}</tr>
        <tr><th scope="row">{t("Milliseconds per document", "प्रति दस्तावेज़ मिलीसेकंड")}</th>{report.comparison.map(result => <td key={result.mode}>{number(result.msPerDocument)}</td>)}</tr>
      </tbody></table></div>
      <details className="evaluation-method"><summary>{t("Fixture identity and limitations", "नमूना पहचान और सीमाएँ")}</summary><p>{t("Fixture date", "नमूना तारीख")}: {displayDate(report.fixtureDate)}</p><p>{t("Fixture set hash", "नमूना समूह का हैश")}: <code>{report.fixtureSetHash}</code></p><ul>{report.limitations.map((limitation, index) => <li key={index}>{limitation}</li>)}</ul></details>
    </section>
    <section className="privacy-section evaluation-demo">
      <div className="privacy-section-title"><CheckCircle2 size={20} /><h2>{t("The correction moment", "सुधार से सीखने का उदाहरण")}</h2></div>
      <p>{t("A synthetic example: correct one expiry-date label, then read a different document from the same sender. The rule learns where to look; it does not reuse the corrected date.", "एक नमूना उदाहरण: समाप्ति तारीख का एक लेबल सुधारें, फिर उसी प्रेषक का दूसरा दस्तावेज़ पढ़ें। नियम सीखता है कि कहाँ देखना है; वह सुधारी गई तारीख दोबारा इस्तेमाल नहीं करता।")}</p>
      <p>{t("Sender", "प्रेषक")}: <code>{demo.sender}</code></p>
      <ol className="evaluation-demo-steps">
        <li><strong>{t("First document", "पहला दस्तावेज़")}</strong><span>{t("Before", "पहले")}: {displayDate(demo.before)} → {t("User correction", "उपयोगकर्ता का सुधार")}: {displayDate(demo.corrected)}</span></li>
        <li><strong>{t("Next document from that sender", "उसी प्रेषक का अगला दस्तावेज़")}</strong><span>{t("Before learning", "सीखने से पहले")}: {displayDate(demo.nextBefore)} → {t("After learning", "सीखने के बाद")}: {displayDate(demo.nextAfter)}</span><small>{t("Expected date", "अपेक्षित तारीख")}: {displayDate(demo.nextExpected)}</small></li>
      </ol>
      <Notice tone={demo.success ? "success" : "info"}>{demo.success
        ? t("The next document's different date was read correctly after one correction.", "एक सुधार के बाद अगले दस्तावेज़ की अलग तारीख सही पढ़ी गई।")
        : t("The correction replay did not achieve the expected next-document result. It remains a reported failure.", "सुधार के उदाहरण में अगले दस्तावेज़ का अपेक्षित परिणाम नहीं मिला। इसे असफलता के रूप में दर्ज रखा गया है।")}</Notice>
    </section>
  </div>;
}

export function EvaluationPage() {
  const { t } = useLanguage();
  const evaluation = useGetEvaluationReportQuery(undefined, { refetchOnMountOrArgChange: true });
  if (evaluation.isLoading) return <Loading label={t("Loading the local fixture report…", "स्थानीय नमूना रिपोर्ट खुल रही है…")} />;
  if (evaluation.error) return <div className="page-error"><Notice>{errorMessage(evaluation.error)}</Notice><Button variant="secondary" onClick={() => void evaluation.refetch()}>{t("Try again", "फिर कोशिश करें")}</Button></div>;
  if (!evaluation.currentData || evaluation.currentData.status === "unavailable") return <div className="evaluation-page"><div className="page-heading"><span className="eyebrow">{t("LOCAL RULES", "स्थानीय नियम")}</span><h1>{t("Rules evaluation", "नियमों का मूल्यांकन")}</h1></div><section className="privacy-section"><Notice tone="info">{evaluation.currentData?.status === "unavailable" && evaluation.currentData.reason === "report_stale"
    ? t("The saved report is for an earlier version of the processing rules. Run the evaluator again to see current results.", "सहेजी गई रिपोर्ट प्रक्रिया के पुराने नियमों की है। वर्तमान परिणामों के लिए मूल्यांकन फिर चलाएँ।")
    : t("No valid fixture comparison is available yet. Accuracy and AI-transfer measurements will appear after a local evaluation finishes.", "अभी मान्य नमूना तुलना उपलब्ध नहीं है। स्थानीय मूल्यांकन पूरा होने पर सटीकता और AI को भेजे गए डेटा का माप दिखेगा।")}</Notice><p>{t("From the full CareDesk source checkout, run", "CareDesk के पूरे स्रोत फ़ोल्डर में चलाएँ")} <code>pnpm eval:caredesk</code>{t(", then refresh this page.", ", फिर यह पेज रीफ़्रेश करें।")}</p><Button variant="secondary" busy={evaluation.isFetching} onClick={() => void evaluation.refetch()}><RefreshCw size={16} />{t("Refresh report", "रिपोर्ट रीफ़्रेश करें")}</Button></section></div>;
  return <EvaluationPageView report={evaluation.currentData.report} busy={evaluation.isFetching} onRefresh={() => void evaluation.refetch()} />;
}
