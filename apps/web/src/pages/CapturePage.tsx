import { Camera, ShieldCheck } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import type { CapturePreviewResult } from "@caredesk/shared";
import { usePreviewCaptureMutation } from "../api";
import { CaptureQualityCheck, type CaptureSelection } from "../capture/CaptureQualityCheck";
import { Notice } from "../components";
import { useLanguage } from "../i18n";
import { errorMessage } from "../lib";

/** Photo preflight only. Source adapters may reuse the component without retaining an original here. */
export function CapturePage() {
  const { t } = useLanguage();
  const [channel, setChannel] = useState<"camera" | "whatsapp">("camera");
  const [result, setResult] = useState<CapturePreviewResult>();
  const [error, setError] = useState<string>();
  const selectionId = useRef<string | undefined>(undefined);
  const mounted = useRef(true);
  const [preview, previewState] = usePreviewCaptureMutation();
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; selectionId.current = undefined; };
  }, []);

  const select = (selection: CaptureSelection | null) => {
    selectionId.current = selection?.id;
    setResult(undefined); setError(undefined);
    previewState.reset();
  };
  const runOcr = async (selection: CaptureSelection) => {
    setResult(undefined); setError(undefined);
    try {
      const reply = await preview({ selectionId: selection.id, channel, image: selection.file }).unwrap();
      if (mounted.current && selectionId.current === selection.id && reply.selectionId === selection.id) setResult(reply);
    } catch (failure) {
      if (mounted.current && selectionId.current === selection.id) setError(errorMessage(failure));
    }
  };

  return <div className="capture-page">
    <header className="page-heading">
      <div><p className="eyebrow"><Camera size={17} />{t("Photo quality", "तस्वीर की गुणवत्ता")}</p>
        <h1>{t("Make the writing easier to read", "लिखावट को पढ़ना आसान बनाएँ")}</h1>
        <p>{t("Check light and sharpness on your device, then use CareDesk’s local OCR to check readability.", "पहले अपने डिवाइस पर रोशनी और स्पष्टता जाँचें, फिर CareDesk के स्थानीय OCR से पढ़ने की गुणवत्ता जाँचें।")}</p>
      </div>
    </header>
    <Notice tone="info">
      {t("This is a temporary photo check. It does not save a document, connect WhatsApp or change your sources. For tracked records, continue using your connected Drive folder or Gmail source.", "यह तस्वीर की अस्थायी जाँच है। इससे दस्तावेज़ सहेजा नहीं जाता, WhatsApp नहीं जुड़ता और आपके स्रोत नहीं बदलते। रिकॉर्ड जोड़ने के लिए जुड़े Drive फ़ोल्डर या Gmail स्रोत का इस्तेमाल करें।")}
      {" "}<Link to="/sources">{t("Open sources", "स्रोत खोलें")}</Link>
    </Notice>
    <section className="privacy-section">
      <label className="field-label" htmlFor="capture-channel">{t("Where is the photo from?", "तस्वीर कहाँ से है?")}</label>
      <select id="capture-channel" value={channel} disabled={previewState.isLoading} onChange={event => {
        select(null); setChannel(event.target.value === "whatsapp" ? "whatsapp" : "camera");
      }}>
        <option value="camera">{t("Camera or photo library", "कैमरा या तस्वीरों का संग्रह")}</option>
        <option value="whatsapp">{t("An image saved from WhatsApp", "WhatsApp से सहेजी गई तस्वीर")}</option>
      </select>
    </section>
    <CaptureQualityCheck key={channel} channel={channel} onSelection={select} onUseImage={runOcr}
      busy={previewState.isLoading}
      ocrResult={result && result.quality !== "unavailable" ? { selectionId: result.selectionId, confidence: result.ocrConfidence, quality: result.quality } : undefined} />
    {error && <Notice>{error}</Notice>}
    {result?.quality === "unavailable" && <Notice>
      {t("Local OCR could not complete this check. The server may need Tesseract with English and Hindi language data, or the request may have timed out. No document was saved. Check the local OCR setup and try again.", "स्थानीय OCR यह जाँच पूरी नहीं कर सका। सर्वर पर अंग्रेज़ी और हिन्दी भाषा डेटा वाला Tesseract चाहिए हो सकता है, या समय सीमा पूरी हो गई हो। कोई दस्तावेज़ सहेजा नहीं गया। स्थानीय OCR सेटअप जाँचकर फिर कोशिश करें।")}
    </Notice>}
    {result && <section className="privacy-section">
      <div className="privacy-section-title"><ShieldCheck size={20} /><h2>{t("This check", "इस जाँच के बारे में")}</h2></div>
      <p>{t("Processing used the local OCR and rules pipeline. The image was held temporarily in memory; it was not stored in the database, queue or a file.", "प्रक्रिया में स्थानीय OCR और नियम इस्तेमाल हुए। तस्वीर अस्थायी रूप से मेमोरी में थी; उसे डेटाबेस, कतार या फ़ाइल में सहेजा नहीं गया।")}</p>
      <p>{t("Data sent to AI services", "AI सेवाओं को भेजा गया डेटा")}: <strong>{result.aiBytesSent} bytes</strong>.</p>
      <p>{t("The quality result is not a confirmation that names, dates or amounts are correct. Review the original when adding it to your tracked documents.", "गुणवत्ता का परिणाम नाम, तारीख या राशि सही होने की पुष्टि नहीं है। दस्तावेज़ जोड़ते समय मूल से मिलान करें।")}</p>
    </section>}
  </div>;
}
