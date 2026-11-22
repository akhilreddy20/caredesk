import {
  FileStack,
  Languages,
  LogOut,
  Menu,
  Settings2,
  ShieldCheck,
  UsersRound,
  X,
  Camera,
  BarChart3,
} from "lucide-react";
import { useEffect, useState, type PropsWithChildren } from "react";
import {
  Link,
  Navigate,
  NavLink,
  Route,
  Routes,
  useNavigate,
} from "react-router-dom";
import type { User } from "@caredesk/shared";
import {
  careDeskApi,
  useGetFamilyQuery,
  useGetMeQuery,
  useGetSourcesQuery,
  useLogoutMutation,
  useUpdateMeMutation,
} from "./api";
import { Brand, Button, Loading, Notice } from "./components";
import { LanguageProvider, useLanguage, type UiLanguage } from "./i18n";
import { clearSourcePages, errorMessage, isUnauthorized } from "./lib";
import { LoginPage } from "./pages/LoginPage";
import { OnboardingPage } from "./pages/OnboardingPage";
import { SourcesPage } from "./pages/SourcesPage";
import { DocumentReviewPage } from "./pages/DocumentReviewPage";
import { store } from "./store";
import { DeleteDataControl, ProcessingModeBadge } from "./privacy-controls";
import { SettingsPage } from "./pages/SettingsPage";
import { EvaluationPage } from "./pages/EvaluationPage";
import { CapturePage } from "./pages/CapturePage";

function HomeRedirect() {
  const family = useGetFamilyQuery();
  const sources = useGetSourcesQuery();
  if (family.isLoading || sources.isLoading) return <Loading />;
  if (family.error || sources.error)
    return (
      <div className="page-error">
        <Notice>{errorMessage(family.error || sources.error)}</Notice>
        <Button
          variant="secondary"
          onClick={() => {
            void family.refetch();
            void sources.refetch();
          }}
        >
          Try again
        </Button>
      </div>
    );
  const complete = Boolean(
    family.data?.length &&
    sources.data?.some((source) => source.type === "drive") &&
    sources.data?.some((source) => source.type === "gmail"),
  );
  return <Navigate to={complete ? "/sources" : "/onboarding"} replace />;
}

function AppLayout({ user, children }: PropsWithChildren<{ user: User }>) {
  const { t, language } = useLanguage();
  const navigate = useNavigate();
  const [updateMe, updateState] = useUpdateMeMutation();
  const [logout, logoutState] = useLogoutMutation();
  const [error, setError] = useState<string>();
  const [menuOpen, setMenuOpen] = useState(false);

  const changeLanguage = async () => {
    try {
      setError(undefined);
      await updateMe({ language: language === "en" ? "hi" : "en" }).unwrap();
    } catch (failure) {
      setError(errorMessage(failure));
    }
  };
  const signOut = async () => {
    try {
      setError(undefined);
      await logout().unwrap();
      clearSourcePages();
      store.dispatch(careDeskApi.util.resetApiState());
      navigate("/", { replace: true });
    } catch (failure) {
      setError(errorMessage(failure));
    }
  };


  return (
    <div className="app-shell">
      <a className="skip-link" href="#main-content">
        {t("Skip to content", "मुख्य सामग्री पर जाएँ")}
      </a>
      <header className="app-header">
        <Brand small />
        <nav
          className={`main-nav ${menuOpen ? "main-nav-open" : ""}`}
          aria-label={t("Main navigation", "मुख्य नेविगेशन")}
        >
          <NavLink to="/sources" onClick={() => setMenuOpen(false)}>
            <FileStack size={17} />
            {t("Sources preview", "स्रोतों की झलक")}
          </NavLink>
          <NavLink to="/onboarding" onClick={() => setMenuOpen(false)}>
            <Settings2 size={17} />
            {t("Family & connections", "परिवार और कनेक्शन")}
          </NavLink>
          <NavLink to="/settings" onClick={() => setMenuOpen(false)}>
            <ShieldCheck size={17} />
            {t("Privacy settings", "गोपनीयता सेटिंग्स")}
          </NavLink>
          <NavLink to="/capture" onClick={() => setMenuOpen(false)}>
            <Camera size={17} />{t("Photo check", "तस्वीर जाँच")}
          </NavLink>
          <NavLink to="/evaluation" onClick={() => setMenuOpen(false)}>
            <BarChart3 size={17} />{t("Evaluation", "मूल्यांकन")}
          </NavLink>
        </nav>
        <div className="header-right">
          <button
            type="button"
            className="language-switch"
            disabled={updateState.isLoading}
            onClick={() => void changeLanguage()}
            aria-label={t("Switch to Hindi", "Switch to English")}
          >
            <Languages size={16} />
            <span>{language === "en" ? "हिन्दी" : "English"}</span>
          </button>
          <span className="header-divider" />
          <span className="user-initial" title={user.email}>
            {user.email.charAt(0).toLocaleUpperCase()}
          </span>
          <button
            type="button"
            className="icon-button logout-button"
            onClick={() => void signOut()}
            disabled={logoutState.isLoading}
            aria-label={t("Sign out", "साइन आउट करें")}
            title={t("Sign out", "साइन आउट करें")}
          >
            <LogOut size={18} />
          </button>
          <button
            type="button"
            className="icon-button mobile-menu"
            onClick={() => setMenuOpen((open) => !open)}
            aria-expanded={menuOpen}
            aria-label={t("Toggle navigation", "नेविगेशन खोलें")}
          >
            {menuOpen ? <X size={20} /> : <Menu size={20} />}
          </button>
        </div>
      </header>
      <div className="processing-mode-bar"><ProcessingModeBadge /></div>
      {error && (
        <div className="global-error">
          <Notice onDismiss={() => setError(undefined)}>{error}</Notice>
        </div>
      )}
      <main id="main-content" className="app-content">
        {children}
      </main>
      <footer className="app-footer">
        <span>
          <ShieldCheck size={15} />
          {t(
            "Connected with read-only Google access.",
            "Google से केवल पढ़ने की अनुमति के साथ कनेक्ट है।",
          )}
        </span>
        <DeleteDataControl />
      </footer>

    </div>
  );
}

export function App() {
  const me = useGetMeQuery(undefined, { refetchOnFocus: true });
  const [guestLanguage, setGuestLanguage] = useState<UiLanguage>("en");
  const language = me.data?.language ?? guestLanguage;
  useEffect(() => {
    document.documentElement.lang = language;
  }, [language]);
  return (
    <LanguageProvider language={language}>
      {me.isLoading ? (
        <div className="bootstrap">
          <Brand />
          <Loading />
        </div>
      ) : !me.data ? (
        <LoginPage
          onToggleLanguage={() =>
            setGuestLanguage((value) => (value === "en" ? "hi" : "en"))
          }
          onRetry={() => void me.refetch()}
          serviceError={
            me.error && !isUnauthorized(me.error)
              ? errorMessage(me.error)
              : undefined
          }
        />
      ) : (
        <AppLayout user={me.data}>
          <Routes>
            <Route path="/" element={<HomeRedirect />} />
            <Route path="/onboarding" element={<OnboardingPage />} />
            <Route path="/sources" element={<SourcesPage />} />
            <Route path="/settings" element={<SettingsPage />} />
            <Route path="/capture" element={<CapturePage />} />
            <Route path="/evaluation" element={<EvaluationPage />} />
            <Route path="/documents/:id" element={<DocumentReviewPage />} />
            <Route
              path="*"
              element={
                <div className="empty-state">
                  <UsersRound size={28} />
                  <h1>Let’s get you home.</h1>
                  <p>This page doesn’t exist.</p>
                  <Link className="button button-primary" to="/">
                    Open your workspace
                  </Link>
                </div>
              }
            />
          </Routes>
        </AppLayout>
      )}
    </LanguageProvider>
  );
}
