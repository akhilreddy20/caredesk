import {
  ArrowRight,
  FileText,
  FolderHeart,
  Heart,
  Mail,
  ShieldCheck,
  Sparkles,
  UsersRound,
} from "lucide-react";
import { Brand, Notice, PrivacyNote } from "../components";
import { useLanguage } from "../i18n";
import { GOOGLE_LOGIN_URL } from "../config";

const loginErrors: Record<string, string> = {
  access_denied:
    "Google access was cancelled. You can try again whenever you are ready.",
  missing_scope:
    "CareDesk needs read-only access to both Drive and Gmail. Please select both permissions when you reconnect.",
  missing_scopes:
    "CareDesk needs read-only access to both Drive and Gmail. Please select both permissions when you reconnect.",
  invalid_state:
    "That sign-in attempt expired. Please start again from this page.",
  oauth_state:
    "That sign-in attempt expired. Please start again from this page.",
  google_identity:
    "Google could not verify this account. Please try signing in again.",
  google_connection_failed: "We could not connect to Google. Please try again.",
  oauth_failed: "Google sign-in did not complete. Please try again.",
  oauth_error: "Google sign-in did not complete. Please try again.",
  no_refresh_token:
    "Google did not grant offline access. Please reconnect and allow both read-only permissions.",
  session_expired: "Your session expired. Sign in again to continue.",
  reconnect_required:
    "Your Google connection has expired or was revoked. Reconnect to continue.",
};

function GoogleMark() {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
      <path
        fill="#4285F4"
        d="M21.6 12.23c0-.71-.06-1.39-.18-2.05H12v3.88h5.38a4.6 4.6 0 0 1-1.99 3.02v2.51h3.23c1.89-1.74 2.98-4.31 2.98-7.36Z"
      />
      <path
        fill="#34A853"
        d="M12 22c2.7 0 4.96-.9 6.62-2.41l-3.23-2.51c-.9.6-2.05.96-3.39.96-2.61 0-4.82-1.76-5.61-4.12H3.05v2.59A10 10 0 0 0 12 22Z"
      />
      <path
        fill="#FBBC05"
        d="M6.39 13.92A6 6 0 0 1 6.08 12c0-.66.11-1.31.31-1.92V7.49H3.05A10 10 0 0 0 2 12c0 1.61.38 3.14 1.05 4.51l3.34-2.59Z"
      />
      <path
        fill="#EA4335"
        d="M12 5.96c1.47 0 2.79.5 3.82 1.49l2.87-2.87A9.6 9.6 0 0 0 12 2a10 10 0 0 0-8.95 5.49l3.34 2.59C7.18 7.72 9.39 5.96 12 5.96Z"
      />
    </svg>
  );
}

export function LoginPage({
  serviceError,
  onRetry,
  onToggleLanguage,
}: {
  serviceError?: string;
  onRetry: () => void;
  onToggleLanguage: () => void;
}) {
  const { language, t } = useLanguage();
  const errorCode = new URLSearchParams(window.location.search).get("error");
  const oauthError = errorCode
    ? (loginErrors[errorCode] ??
      "Google sign-in could not be completed. Please try again.")
    : undefined;
  return (
    <div className="login-page">
      <header className="login-header">
        <Brand />
        <button
          type="button"
          className="language-switch"
          onClick={onToggleLanguage}
        >
          {language === "en" ? "हिन्दी" : "English"}{" "}
          <span aria-hidden="true">↗</span>
        </button>
      </header>
      <main className="login-main">
        <section className="login-copy">
          <span className="eyebrow">
            <span className="status-dot" />
            {t("FAMILY, FROM ANYWHERE", "परिवार, चाहे आप कहीं भी हों")}
          </span>
          <h1>
            {t("A little less paperwork.", "कागज़ों की चिंता कम।")}
            <br />
            <span>{t("A little more peace.", "अपनों के लिए सुकून ज़्यादा।")}</span>
          </h1>
          <p className="login-description">
            {t(
              "Bring your family’s documents together, even when you live miles apart. Start with the people you care for and the places their paperwork lives.",
              "दूर रहकर भी परिवार के दस्तावेज़ एक जगह देखें। शुरुआत करें अपने परिवार और उनके दस्तावेज़ों के स्रोतों से।",
            )}
          </p>
          {oauthError && <Notice>{oauthError}</Notice>}
          {serviceError && (
            <Notice>
              <p>{serviceError}</p>
              <button type="button" className="text-button" onClick={onRetry}>
                {t("Try connecting again", "फिर से कनेक्ट करें")}
              </button>
            </Notice>
          )}
          <a className="google-button" href={GOOGLE_LOGIN_URL}>
            <GoogleMark />
            <span>{t("Continue with Google", "Google से आगे बढ़ें")}</span>
            <ArrowRight size={19} />
          </a>
          <PrivacyNote />
          <div className="login-trust">
            <ShieldCheck size={18} />
            <p>
              {t(
                "Your Drive files and emails stay yours. You can delete your CareDesk data at any time.",
                "आपकी Drive फ़ाइलें और ईमेल आपके ही रहते हैं। CareDesk का डेटा आप कभी भी हटा सकते हैं।",
              )}
            </p>
          </div>
        </section>
        <section
          className="login-visual"
          aria-label={t(
            "Connect your family, Google Drive and Gmail",
            "अपने परिवार, Google Drive और Gmail को जोड़ें",
          )}
        >
          <div className="visual-dot-grid" />
          <div className="visual-orbit orbit-one" />
          <div className="visual-orbit orbit-two" />
          <div className="floating-label">
            <span className="tiny-heart">
              <Heart size={14} fill="currentColor" />
            </span>
            {t("A little closer to home", "घर के थोड़ा और करीब")}
          </div>
          <div className="paper-stack stack-back" />
          <div className="paper-stack stack-middle" />
          <div className="family-paper">
            <div className="paper-top">
              <span className="paper-icon">
                <FolderHeart size={27} strokeWidth={1.6} />
              </span>
              <span className="paper-mini-label">CAREDESK</span>
            </div>
            <h2>
              {t("Your family.", "आपका परिवार।")}
              <br />
              {t("All together.", "सब एक साथ।")}
            </h2>
            <div className="family-avatars">
              <span className="illustration-avatar avatar-sage">
                <UsersRound size={23} />
              </span>
              <span className="illustration-avatar avatar-peach">
                <Heart size={22} />
              </span>
              <span className="illustration-avatar avatar-yellow">
                <span>{t("You", "आप")}</span>
              </span>
              <span className="family-line" />
            </div>
            <div className="paper-divider" />
            <div className="paper-source">
              <span className="source-icon source-drive">
                <FileText size={19} />
              </span>
              <div>
                <strong>Google Drive</strong>
                <small>{t("The documents that matter", "ज़रूरी दस्तावेज़")}</small>
              </div>
              <ShieldCheck size={17} className="paper-source-check" />
            </div>
            <div className="paper-source">
              <span className="source-icon source-gmail">
                <Mail size={19} />
              </span>
              <div>
                <strong>Gmail</strong>
                <small>{t("The emails worth keeping", "काम के ईमेल")}</small>
              </div>
              <ShieldCheck size={17} className="paper-source-check" />
            </div>
            <div className="paper-footer">
              <span className="status-dot" />
              {t("Connected with care", "अपनों की देखभाल के लिए")}
            </div>
          </div>
          <span className="visual-sparkle sparkle-one">
            <Sparkles size={28} strokeWidth={1.2} />
          </span>
          <span className="visual-sparkle sparkle-two">
            <Sparkles size={17} strokeWidth={1.4} />
          </span>
          <div className="visual-caption">
            {t(
              "Care doesn’t need to be in the same city.",
              "देखभाल के लिए एक ही शहर में होना ज़रूरी नहीं।",
            )}
          </div>
        </section>
      </main>
      <footer className="login-footer">
        <span>
          {t(
            "Made for the ones who look after everyone.",
            "उनके लिए, जो सबका ख़याल रखते हैं।",
          )}
        </span>
        <span>
          CareDesk <span aria-hidden="true">·</span>{" "}
          {t("Your family’s paperwork, connected.", "परिवार के दस्तावेज़, एक जगह।")}
        </span>
      </footer>
    </div>
  );
}
