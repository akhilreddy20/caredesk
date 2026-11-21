import {
  FileStack,
  Languages,
  LogOut,
  Menu,
  Settings2,
  ShieldCheck,
  Trash2,
  UsersRound,
  X,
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
  useDeleteMeMutation,
  useGetFamilyQuery,
  useGetMeQuery,
  useGetSourcesQuery,
  useLogoutMutation,
  useUpdateMeMutation,
} from "./api";
import { Brand, Button, Loading, Modal, Notice } from "./components";
import { LanguageProvider, useLanguage, type UiLanguage } from "./i18n";
import { clearSourcePages, errorMessage, isUnauthorized } from "./lib";
import { LoginPage } from "./pages/LoginPage";
import { OnboardingPage } from "./pages/OnboardingPage";
import { SourcesPage } from "./pages/SourcesPage";
import { DocumentReviewPage } from "./pages/DocumentReviewPage";
import { store } from "./store";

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
  const [deleteMe, deleteState] = useDeleteMeMutation();
  const [error, setError] = useState<string>();
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteInput, setDeleteInput] = useState("");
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
  const deleteAccount = async () => {
    try {
      setError(undefined);
      await deleteMe().unwrap();
      clearSourcePages();
      setDeleteOpen(false);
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
        <button
          type="button"
          className="footer-delete"
          onClick={() => {
            setDeleteInput("");
            setDeleteOpen(true);
          }}
        >
          <Trash2 size={14} />
          {t("Delete my CareDesk data", "मेरा CareDesk डेटा हटाएँ")}
        </button>
      </footer>
      {deleteOpen && (
        <Modal
          title={t("Delete your CareDesk data?", "आपका CareDesk डेटा हटाएँ?")}
          onClose={() => {
            if (!deleteState.isLoading) setDeleteOpen(false);
          }}
        >
          <div className="modal-body">
            <p>
              {t(
                "This removes your family profiles, connections and all stored CareDesk records. Your original Drive files and Gmail messages will remain in Google.",
                "इससे आपके परिवार की प्रोफ़ाइल, कनेक्शन और CareDesk में सहेजा गया सारा डेटा हट जाएगा। Google Drive की मूल फ़ाइलें और Gmail ईमेल बने रहेंगे।",
              )}
            </p>
            <label className="field-label" htmlFor="delete-confirmation">
              {t("Type DELETE to confirm", "पुष्टि के लिए DELETE लिखें")}
            </label>
            <input
              id="delete-confirmation"
              autoComplete="off"
              value={deleteInput}
              onChange={(event) => setDeleteInput(event.target.value)}
              disabled={deleteState.isLoading}
            />
            {error && <Notice>{error}</Notice>}
          </div>
          <div className="modal-actions">
            <Button
              variant="secondary"
              onClick={() => setDeleteOpen(false)}
              disabled={deleteState.isLoading}
            >
              {t("Keep my data", "मेरा डेटा रखें")}
            </Button>
            <Button
              variant="danger"
              disabled={deleteInput !== "DELETE"}
              busy={deleteState.isLoading}
              onClick={() => void deleteAccount()}
            >
              <Trash2 size={16} />
              {t("Delete all my data", "मेरा सारा डेटा हटाएँ")}
            </Button>
          </div>
        </Modal>
      )}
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
