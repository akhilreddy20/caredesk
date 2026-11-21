import {
  AlertCircle,
  ArrowUpRight,
  Check,
  Heart,
  LoaderCircle,
  LockKeyhole,
  X,
  type LucideIcon,
} from "lucide-react";
import {
  useEffect,
  useRef,
  type ButtonHTMLAttributes,
  type PropsWithChildren,
} from "react";
import { Link } from "react-router-dom";
import { useLanguage } from "./i18n";

export function Brand({ small = false }: { small?: boolean }) {
  return (
    <Link
      to="/"
      className={`brand ${small ? "brand-small" : ""}`}
      aria-label="CareDesk home"
    >
      <span className="brand-mark">
        <Heart size={24} strokeWidth={1.8} />
        <span className="brand-plus">+</span>
      </span>
      <span>
        CareDesk<span className="brand-dot">.</span>
      </span>
    </Link>
  );
}

export function Button({
  children,
  busy,
  variant = "primary",
  className = "",
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  busy?: boolean;
  variant?: "primary" | "secondary" | "ghost" | "danger";
}) {
  return (
    <button
      {...props}
      className={`button button-${variant} ${className}`}
      disabled={props.disabled || busy}
      aria-busy={busy || undefined}
    >
      {busy && <LoaderCircle size={17} className="spin" aria-hidden="true" />}
      {children}
    </button>
  );
}

export function Notice({
  children,
  tone = "error",
  onDismiss,
}: PropsWithChildren<{
  tone?: "error" | "success" | "info";
  onDismiss?: () => void;
}>) {
  const Icon = tone === "success" ? Check : AlertCircle;
  return (
    <div
      className={`notice notice-${tone}`}
      role={tone === "error" ? "alert" : "status"}
    >
      <Icon size={18} aria-hidden="true" />
      <div>{children}</div>
      {onDismiss && (
        <button
          type="button"
          className="icon-button"
          onClick={onDismiss}
          aria-label="Dismiss"
        >
          <X size={16} />
        </button>
      )}
    </div>
  );
}

export function Loading({ label }: { label?: string }) {
  const { t } = useLanguage();
  return (
    <div className="loading-state" role="status">
      <LoaderCircle className="spin" size={25} />
      <span>
        {label ?? t("Loading your workspace…", "आपका वर्कस्पेस खुल रहा है…")}
      </span>
    </div>
  );
}

export function EmptyState({
  icon: Icon,
  title,
  detail,
  children,
}: PropsWithChildren<{ icon: LucideIcon; title: string; detail: string }>) {
  return (
    <div className="empty-state">
      <span className="empty-icon">
        <Icon size={27} strokeWidth={1.5} />
      </span>
      <h3>{title}</h3>
      <p>{detail}</p>
      {children}
    </div>
  );
}

export function PrivacyNote({ compact = false }: { compact?: boolean }) {
  const { t } = useLanguage();
  return (
    <div className={`privacy-note ${compact ? "privacy-note-compact" : ""}`}>
      <LockKeyhole size={16} aria-hidden="true" />
      <span>
        {t(
          "Read-only access. Your originals stay with Google.",
          "केवल पढ़ने की अनुमति। मूल फ़ाइलें Google में ही रहती हैं।",
        )}
      </span>
    </div>
  );
}

export function ExternalIcon() {
  return <ArrowUpRight size={16} aria-hidden="true" />;
}

export function Modal({
  title,
  children,
  onClose,
}: PropsWithChildren<{ title: string; onClose: () => void }>) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  return (
    <dialog
      ref={dialog}
      className="modal"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <div className="modal-head">
        <h2>{title}</h2>
        <button
          type="button"
          className="icon-button"
          onClick={onClose}
          aria-label="Close"
        >
          <X size={20} />
        </button>
      </div>
      {children}
    </dialog>
  );
}
