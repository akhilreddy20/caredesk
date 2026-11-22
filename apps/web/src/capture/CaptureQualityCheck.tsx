import { Camera, CheckCircle2, Image as ImageIcon, RotateCcw, ShieldCheck } from "lucide-react";
import { useEffect, useId, useRef, useState, type ChangeEvent } from "react";
import { Button, Loading, Notice } from "../components";
import { useLanguage } from "../i18n";
import { CaptureFileError, inspectCapture, type CaptureFileErrorCode, type CaptureIssue, type ImageQualityAssessment } from "./image-quality";
import "./capture.css";

export interface CaptureSelection { id: string; file: File; quality: ImageQualityAssessment }
export interface CaptureQualityCheckProps {
  channel: "camera" | "whatsapp";
  onSelection?: (selection: CaptureSelection | null) => void;
  onUseImage?: (selection: CaptureSelection) => Promise<void> | void;
  busy?: boolean;
  ocrResult?: { selectionId: string; confidence: number | null; quality?: "readable" | "retake" | "unavailable" };
}

export function CaptureQualityCheck({ channel, onSelection, onUseImage, busy = false, ocrResult }: CaptureQualityCheckProps) {
  const { t } = useLanguage();
  const inputId = useId();
  const input = useRef<HTMLInputElement>(null);
  const generation = useRef(0);
  const previewRef = useRef<string | undefined>(undefined);
  const mounted = useRef(true);
  const [preview, setPreview] = useState<string>();
  const [selection, setSelection] = useState<CaptureSelection>();
  const [checking, setChecking] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string>();

  const fileError = (code: CaptureFileErrorCode) => ({
    file_too_large: t("Choose a JPG or PNG image smaller than 10 MiB.", "10 MiB से छोटी JPG या PNG तस्वीर चुनें।"),
    unsupported_image: t("Choose a JPG or PNG image. This file is not a supported photo.", "JPG या PNG तस्वीर चुनें। यह फ़ाइल समर्थित तस्वीर नहीं है।"),
    invalid_image: t("This image could not be read safely. Retake it or choose another JPG or PNG.", "यह तस्वीर सुरक्षित रूप से नहीं पढ़ी जा सकी। फिर लें या दूसरी JPG या PNG चुनें।"),
    image_too_large: t("This photo is too large to check here. Choose an image of at most 20 megapixels and 10,000 pixels per side.", "यह तस्वीर जाँचने के लिए बहुत बड़ी है। अधिकतम 20 मेगापिक्सेल और हर ओर 10,000 पिक्सेल वाली तस्वीर चुनें।"),
    image_unreadable: t("The browser could not open this image. Retake it or choose another JPG or PNG.", "ब्राउज़र यह तस्वीर नहीं खोल सका। फिर लें या दूसरी JPG या PNG चुनें।"),
  })[code];
  const issueText = (issue: CaptureIssue) => ({
    small_image: t("The photo is small. Move closer while keeping the full page in view.", "तस्वीर छोटी है। पूरा पन्ना दिखाते हुए थोड़ा पास आएँ।"),
    too_dark: t("The image is dark. Use even light across the page.", "तस्वीर अँधेरी है। पूरे पन्ने पर समान रोशनी रखें।"),
    washed_out: t("The page looks washed out. Avoid glare and direct flash.", "पन्ना बहुत उजला दिख रहा है। चमक और सीधी फ़्लैश से बचें।"),
    low_contrast: t("Text and background may be hard to separate. Use better lighting and focus.", "लिखावट और पृष्ठभूमि में अंतर कम हो सकता है। रोशनी और फ़ोकस सुधारें।"),
    likely_blur: t("The photo may be blurred. Hold steady and tap the text to focus.", "तस्वीर धुँधली हो सकती है। स्थिर रखें और लिखावट पर टैप करके फ़ोकस करें।"),
    uneven_light: t("There may be shadows across the page. Change the light or camera angle.", "पन्ने पर छाया हो सकती है। रोशनी या कैमरे का कोण बदलें।"),
  })[issue];

  const discard = () => {
    generation.current++;
    if (previewRef.current) URL.revokeObjectURL(previewRef.current);
    previewRef.current = undefined;
    setPreview(undefined); setSelection(undefined); setChecking(false); setError(undefined);
    if (input.current) input.current.value = "";
    onSelection?.(null);
  };
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false; generation.current++;
      if (previewRef.current) URL.revokeObjectURL(previewRef.current);
      previewRef.current = undefined;
    };
  }, []);

  const choose = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    discard();
    const request = generation.current;
    setChecking(true);
    try {
      const quality = await inspectCapture(file);
      if (!mounted.current || generation.current !== request) return;
      const url = URL.createObjectURL(file);
      previewRef.current = url;
      const selected = { id: crypto.randomUUID(), file, quality };
      setPreview(url); setSelection(selected); onSelection?.(selected);
    } catch (failure) {
      if (!mounted.current || generation.current !== request) return;
      setError(fileError(failure instanceof CaptureFileError ? failure.code : "image_unreadable"));
    } finally {
      if (mounted.current && generation.current === request) setChecking(false);
    }
  };
  const useImage = async () => {
    if (!selection || !onUseImage || busy || submitting) return;
    const request = generation.current;
    setSubmitting(true); setError(undefined);
    try { await onUseImage(selection); }
    catch {
      if (mounted.current && generation.current === request) setError(t("The OCR check did not finish. Try again or choose another photo.", "OCR जाँच पूरी नहीं हुई। फिर कोशिश करें या दूसरी तस्वीर चुनें।"));
    } finally {
      if (mounted.current) setSubmitting(false);
    }
  };
  const matchedOcr = selection && ocrResult?.selectionId === selection.id ? ocrResult : undefined;
  const confidence = matchedOcr && typeof matchedOcr.confidence === "number" && Number.isFinite(matchedOcr.confidence)
    && matchedOcr.confidence >= 0 && matchedOcr.confidence <= 1 ? matchedOcr.confidence : null;
  const lowOcr = matchedOcr && (matchedOcr.quality === "retake" || (confidence !== null && confidence < 0.7));
  const disabled = busy || submitting || checking;
  return <section className="privacy-section capture-quality" aria-labelledby={`${inputId}-heading`}>
    <div className="privacy-section-title"><Camera size={21} /><h2 id={`${inputId}-heading`}>{channel === "camera" ? t("Check a document photo", "दस्तावेज़ की तस्वीर जाँचें") : t("Check a WhatsApp photo", "WhatsApp की तस्वीर जाँचें")}</h2></div>
    <p>{t("Hold steady, avoid shadows, and keep all four corners of the page visible. Tap the writing to focus before taking the photo.", "स्थिर रखें, छाया से बचें और पन्ने के चारों कोने दिखाएँ। तस्वीर लेने से पहले लिखावट पर टैप करके फ़ोकस करें।")}</p>
    {channel === "whatsapp" && <p>{t("Save the photo from WhatsApp, then choose it here. This photo check does not connect to or send messages through WhatsApp.", "WhatsApp से तस्वीर सहेजें, फिर यहाँ चुनें। यह तस्वीर जाँच WhatsApp से नहीं जुड़ती और संदेश नहीं भेजती।")}</p>}
    <label className="field-label" htmlFor={inputId}>{channel === "camera" ? t("Take or choose a photo", "तस्वीर लें या चुनें") : t("Choose the saved WhatsApp image", "सहेजी गई WhatsApp तस्वीर चुनें")}</label>
    <input ref={input} id={inputId} type="file" accept="image/jpeg,image/png" capture={channel === "camera" ? "environment" : undefined}
      onChange={(event) => void choose(event)} disabled={disabled} aria-describedby={`${inputId}-help`} />
    <small id={`${inputId}-help`}>{t("JPG or PNG, up to 10 MiB and 20 megapixels. The on-screen check runs in this browser and does not upload the photo.", "JPG या PNG, अधिकतम 10 MiB और 20 मेगापिक्सेल। स्क्रीन पर जाँच इसी ब्राउज़र में होती है और तस्वीर अपलोड नहीं करती।")}</small>
    {checking && <Loading label={t("Checking light and sharpness on this device…", "इस डिवाइस पर रोशनी और स्पष्टता जाँची जा रही है…")} />}
    {error && <Notice>{error}</Notice>}
    {selection && preview && <>
      <div className="capture-preview"><img src={preview} alt={t("Selected document photo for your review", "आपकी समीक्षा के लिए चुनी गई दस्तावेज़ की तस्वीर")} /></div>
      <div className="capture-result" role="status" aria-live="polite">
        <strong>{selection.quality.status === "looks_readable" ? <><CheckCircle2 size={18} />{t("Basic photo checks look okay", "तस्वीर की शुरुआती जाँच ठीक दिखती है")}</> : <><ImageIcon size={18} />{t("A retake may help", "तस्वीर दोबारा लेने से मदद मिल सकती है")}</>}</strong>
        <p>{selection.quality.width} × {selection.quality.height} {t("pixels", "पिक्सेल")}</p>
        {selection.quality.issues.length > 0 && <ul>{selection.quality.issues.map(issue => <li key={issue}>{issueText(issue)}</li>)}</ul>}
        <p>{t("These are simple image checks, not OCR. They cannot confirm that the text, dates or amounts will be read correctly.", "ये तस्वीर की सामान्य जाँच हैं, OCR नहीं। इससे यह पुष्टि नहीं होती कि लिखावट, तारीख या राशि सही पढ़ी जाएगी।")}</p>
      </div>
      {matchedOcr && <Notice tone={lowOcr || confidence === null ? "info" : "success"}>
        {confidence === null ? (lowOcr
          ? t("Retake recommended: OCR could not read enough text in this photo. Hold steady, avoid shadows and move closer.", "फिर से तस्वीर लें: OCR इस तस्वीर में पर्याप्त लिखावट नहीं पढ़ सका। स्थिर रखें, छाया से बचें और थोड़ा पास आएँ।")
          : t("OCR confidence is unavailable. Check the local OCR setup and review the original document.", "OCR का विश्वास स्तर उपलब्ध नहीं है। स्थानीय OCR सेटअप जाँचें और मूल दस्तावेज़ देखें।"))
          : <>{t("Local OCR confidence", "स्थानीय OCR का विश्वास स्तर")}: {Math.round(confidence * 100)}%. {lowOcr
            ? t("Retake recommended: hold steady, avoid shadows and move closer. Low-confidence results need review.", "फिर से तस्वीर लें: स्थिर रखें, छाया से बचें और थोड़ा पास आएँ। कम विश्वास वाले परिणामों की समीक्षा ज़रूरी है।")
            : t("Review names, dates and amounts before using the result.", "परिणाम इस्तेमाल करने से पहले नाम, तारीख और राशि जाँचें।")}</>}
      </Notice>}
      <div className="capture-actions">
        <Button type="button" variant={lowOcr ? "primary" : "secondary"} disabled={disabled} onClick={() => { discard(); input.current?.click(); }}><RotateCcw size={16} />{channel === "camera" ? t("Retake photo", "फिर से तस्वीर लें") : t("Choose a clearer photo", "अधिक स्पष्ट तस्वीर चुनें")}</Button>
        <Button type="button" variant="ghost" disabled={disabled} onClick={discard}>{t("Discard photo", "तस्वीर हटाएँ")}</Button>
        {onUseImage && <Button type="button" busy={disabled} onClick={() => void useImage()}>{t("Check with local OCR", "स्थानीय OCR से जाँचें")}</Button>}
      </div>
      {onUseImage && <p className="capture-help"><ShieldCheck size={15} />{t("Choosing “Check with local OCR” sends this photo to your CareDesk application server for a temporary OCR check. No AI service receives it.", "“स्थानीय OCR से जाँचें” चुनने पर तस्वीर अस्थायी OCR जाँच के लिए आपके CareDesk ऐप सर्वर को भेजी जाती है। यह किसी AI सेवा को नहीं भेजी जाती।")}</p>}
    </>}
  </section>;
}
