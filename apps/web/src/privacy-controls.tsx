import { ShieldCheck, Trash2 } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { careDeskApi, useDeleteMeMutation, useGetPrivacySettingsQuery } from "./api";
import { Button, Modal, Notice } from "./components";
import { useLanguage } from "./i18n";
import { clearSourcePages, errorMessage } from "./lib";
import { store } from "./store";

export function ProcessingModeBadge() {
  const { t } = useLanguage();
  const settings = useGetPrivacySettingsQuery(undefined, { refetchOnFocus: true });
  const current = settings.data;
  const mode = t("Local rules", "स्थानीय नियम");
  const gate = current ? t("No language models", "कोई भाषा मॉडल नहीं") : t("Status unavailable", "स्थिति उपलब्ध नहीं");
  return <Link to="/settings" className="processing-mode-badge"
    aria-label={`${t("Privacy settings", "गोपनीयता सेटिंग्स")}: ${current ? `${mode} · ${gate}` : gate}`}>
    <ShieldCheck size={14} aria-hidden="true" />
    <span>{current ? `${mode} · ${gate}` : gate}</span>
  </Link>;
}

/** Shared by the footer and Settings so account deletion always has the same checks. */
export function DeleteDataControl({ placement = "footer" }: { placement?: "footer" | "settings" }) {
  const { t } = useLanguage();
  const navigate = useNavigate();
  const [deleteMe, deletion] = useDeleteMeMutation();
  const [open, setOpen] = useState(false);
  const [confirmation, setConfirmation] = useState("");
  const [error, setError] = useState<string>();
  const remove = async () => {
    if (confirmation !== "DELETE") return;
    try {
      setError(undefined);
      await deleteMe().unwrap();
      clearSourcePages();
      setOpen(false);
      store.dispatch(careDeskApi.util.resetApiState());
      navigate("/", { replace: true });
    } catch (failure) {
      setError(errorMessage(failure));
    }
  };
  const start = () => { setConfirmation(""); setError(undefined); setOpen(true); };
  return <>
    {placement === "footer"
      ? <button type="button" className="footer-delete" onClick={start}><Trash2 size={14} />{t("Delete my CareDesk data", "मेरा CareDesk डेटा हटाएँ")}</button>
      : <Button variant="danger" onClick={start}><Trash2 size={16} />{t("Delete all my data", "मेरा सारा डेटा हटाएँ")}</Button>}
    {open && <Modal title={t("Delete your CareDesk data?", "आपका CareDesk डेटा हटाएँ?")} onClose={() => { if (!deletion.isLoading) setOpen(false); }}>
      <div className="modal-body">
        <p>{t(
          "This deletes your family profiles, Google connection, extracted records, short excerpts, learned correction rules and audit history from CareDesk. Your original Drive files and Gmail messages remain in Google. No message is sent.",
          "इससे CareDesk में परिवार की प्रोफ़ाइल, Google कनेक्शन, निकाली गई जानकारी, छोटे अंश, सीखे हुए सुधार नियम और ऑडिट इतिहास हटेंगे। Google Drive की मूल फ़ाइलें और Gmail ईमेल बने रहेंगे। कोई संदेश नहीं भेजा जाएगा।",
        )}</p>
        <p>{t("Deleting CareDesk data does not remove the host's existing backups or erase historical requests made by an older release.", "इससे बाहरी प्रदाता को पहले भेजा गया अनुरोध वापस नहीं आता और होस्ट के पुराने बैकअप नहीं हटते।")}</p>
        <label className="field-label" htmlFor={`delete-confirmation-${placement}`}>{t("Type DELETE to confirm", "पुष्टि के लिए DELETE लिखें")}</label>
        <input id={`delete-confirmation-${placement}`} autoComplete="off" value={confirmation} onChange={(event) => setConfirmation(event.target.value)} disabled={deletion.isLoading} />
        {error && <Notice>{error}</Notice>}
      </div>
      <div className="modal-actions">
        <Button variant="secondary" onClick={() => setOpen(false)} disabled={deletion.isLoading}>{t("Keep my data", "मेरा डेटा रखें")}</Button>
        <Button variant="danger" disabled={confirmation !== "DELETE"} busy={deletion.isLoading} onClick={() => void remove()}><Trash2 size={16} />{t("Delete all my data", "मेरा सारा डेटा हटाएँ")}</Button>
      </div>
    </Modal>}
  </>;
}
