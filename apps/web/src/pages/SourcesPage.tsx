import {
  ArrowDown,
  ArrowRight,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock3,
  FileText,
  Files,
  Folder,
  Image as ImageIcon,
  Mail,
  RefreshCw,
  Settings2,
  ShieldCheck,
  UsersRound,
} from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import type { Item, ItemStatus, Source, SourceType } from "@caredesk/shared";
import {
  useGetFamilyQuery,
  useGetItemsQuery,
  useGetSourcesQuery,
  useSyncDocumentsMutation,
  useSyncSourceMutation,
} from "../api";
import {
  Button,
  EmptyState,
  ExternalIcon,
  Loading,
  Notice,
} from "../components";
import { useLanguage } from "../i18n";
import { GOOGLE_LOGIN_URL } from "../config";
import {
  errorMessage,
  formatDate,
  initials,
  rememberSourcePage,
  safeExternalLink,
  sourcePage,
} from "../lib";

function mimeLabel(item: Item): string {
  if (item.sourceType === "gmail") return "Email";
  const labels: Record<string, string> = {
    "application/pdf": "PDF",
    "image/jpeg": "JPG",
    "image/png": "PNG",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document":
      "DOCX",
  };
  return labels[item.mimeType] ?? "File";
}

function ItemIcon({ item }: { item: Item }) {
  const Icon =
    item.sourceType === "gmail"
      ? Mail
      : item.mimeType.startsWith("image/")
        ? ImageIcon
        : FileText;
  return (
    <span
      className={`item-icon ${item.sourceType === "gmail" ? "item-icon-email" : item.mimeType === "application/pdf" ? "item-icon-pdf" : ""}`}
    >
      <Icon size={20} strokeWidth={1.5} />
    </span>
  );
}

export function SourcesPage() {
  const { t } = useLanguage();
  const sources = useGetSourcesQuery();
  const family = useGetFamilyQuery();
  const [filter, setFilter] = useState<SourceType | "all">("all");
  const [page, setPage] = useState(1);
  const pageSize = 20;
  const inventory = useGetItemsQuery(
    {
      ...(filter === "all" ? {} : { sourceType: filter }),
      page,
      pageSize,
    },
    { pollingInterval: 5000, skipPollingIfUnfocused: true },
  );
  const driveCount = useGetItemsQuery({
    sourceType: "drive",
    page: 1,
    pageSize: 1,
  });
  const gmailCount = useGetItemsQuery({
    sourceType: "gmail",
    page: 1,
    pageSize: 1,
  });
  const [sync] = useSyncSourceMutation();
  const [processDocuments, processState] = useSyncDocumentsMutation();
  const [busySource, setBusySource] = useState<string>();
  const [allBusy, setAllBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [continuations, setContinuations] = useState<
    Record<string, string | null | undefined>
  >({});
  const busy = allBusy || Boolean(busySource) || processState.isLoading;

  const syncAndProcess = async () => {
    setError(undefined);
    setNotice(undefined);
    try {
      const result = await processDocuments().unwrap();
      setPage(1);
      setNotice(
        t(
          `${result.enqueued} records queued for processing; ${result.unchanged} were already up to date. Statuses refresh automatically.`,
          `${result.enqueued} रिकॉर्ड प्रक्रिया के लिए भेजे गए; ${result.unchanged} पहले से अपडेट थे। स्थिति अपने आप रीफ़्रेश होगी।`,
        ),
      );
      if (result.errors.length) setError(result.errors.map((entry) => entry.reason).join(" "));
    } catch (failure) {
      setError(errorMessage(failure));
    }
  };

  useEffect(() => {
    const connectedSources = sources.data;
    if (!connectedSources) return;
    setContinuations((previous) =>
      Object.fromEntries(
        connectedSources.map((source) => [
          source.id,
          previous[source.id] ?? sourcePage(source.id),
        ]),
      ),
    );
  }, [sources.data]);
  useEffect(() => {
    if (
      inventory.currentData &&
      page > 1 &&
      inventory.currentData.total <= (page - 1) * pageSize
    )
      setPage(Math.max(1, Math.ceil(inventory.currentData.total / pageSize)));
  }, [inventory.currentData, page]);

  const refreshOne = async (source: Source, loadMore = false) => {
    setError(undefined);
    setNotice(undefined);
    setBusySource(source.id);
    try {
      const nextPageToken = loadMore ? continuations[source.id] : undefined;
      const result = await sync({
        sourceId: source.id,
        ...(nextPageToken ? { pageToken: nextPageToken } : {}),
      }).unwrap();
      rememberSourcePage(source.id, result.nextPageToken);
      setContinuations((previous) => ({
        ...previous,
        [source.id]: result.nextPageToken ?? null,
      }));
      setNotice(
        t(
          `${result.syncedCount} ${source.type === "drive" ? "file" : "email"} records loaded from ${source.type === "drive" ? "Google Drive" : "Gmail"}.`,
          `${source.type === "drive" ? "Google Drive" : "Gmail"} से ${result.syncedCount} रिकॉर्ड लोड हुए।`,
        ),
      );
      if (!loadMore) setPage(1);
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusySource(undefined);
    }
  };

  const refreshAll = async () => {
    setError(undefined);
    setNotice(undefined);
    setAllBusy(true);
    try {
      const failures: string[] = [];
      let total = 0;
      for (const source of sources.data ?? []) {
        try {
          const result = await sync({ sourceId: source.id }).unwrap();
          total += result.syncedCount;
          rememberSourcePage(source.id, result.nextPageToken);
          setContinuations((previous) => ({
            ...previous,
            [source.id]: result.nextPageToken ?? null,
          }));
        } catch (failure) {
          failures.push(
            `${source.type === "drive" ? "Drive" : "Gmail"}: ${errorMessage(failure)}`,
          );
        }
      }
      setPage(1);
      if (failures.length) setError(failures.join(" "));
      setNotice(
        t(
          `${total} records loaded. Use “Load more” below if more source pages are available.`,
          `${total} रिकॉर्ड लोड हुए। और पेज उपलब्ध हों तो नीचे “और लोड करें” चुनें।`,
        ),
      );
    } finally {
      setAllBusy(false);
    }
  };

  const statusLabel = (status: ItemStatus) =>
    ({
      pending: t("Pending", "लंबित"),
      processing: t("Processing", "प्रक्रिया में"),
      done: t("Done", "पूरा"),
      needs_review: t("Needs review", "समीक्षा ज़रूरी"),
      failed: t("Failed", "असफल"),
    })[status];
  const total = inventory.data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const counts = {
    drive: driveCount.data?.total ?? 0,
    gmail: gmailCount.data?.total ?? 0,
  };
  const initialError = sources.error || family.error;
  if (sources.isLoading || family.isLoading) return <Loading />;
  if (initialError)
    return (
      <div className="page-error">
        <Notice>{errorMessage(initialError)}</Notice>
        <Button
          variant="secondary"
          onClick={() => {
            void sources.refetch();
            void family.refetch();
          }}
        >
          {t("Try again", "फिर कोशिश करें")}
        </Button>
      </div>
    );

  return (
    <div className="sources-page">
      <div className="page-heading sources-heading">
        <div>
          <span className="eyebrow">
            {t("YOUR FAMILY WORKSPACE", "आपके परिवार का वर्कस्पेस")}
          </span>
          <h1>{t("Everything starts here.", "सबकी शुरुआत यहीं से।")}</h1>
          <p>
            {t(
              "A shared picture of the paperwork you’re looking after.",
              "जिन दस्तावेज़ों का आप ख़याल रखते हैं, उनकी एक जगह झलक।",
            )}
          </p>
        </div>
        <div className="sources-heading-actions">
          <Button
            variant="secondary"
            onClick={() => void refreshAll()}
            busy={allBusy}
            disabled={busy || !sources.data?.length}
          >
            <RefreshCw size={16} />
            {t("Refresh preview", "झलक रीफ़्रेश करें")}
          </Button>
          <Button
            onClick={() => void syncAndProcess()}
            busy={processState.isLoading}
            disabled={busy || !sources.data?.length}
          >
            <FileText size={16} />
            {t("Sync and process", "सिंक और प्रोसेस करें")}
          </Button>
        </div>
      </div>
      {error && (
        <Notice onDismiss={() => setError(undefined)}>
          {error}{" "}
          <a className="text-button" href={GOOGLE_LOGIN_URL}>
            {t("Reconnect Google", "Google फिर जोड़ें")}
          </a>
        </Notice>
      )}
      {notice && (
        <Notice tone="success" onDismiss={() => setNotice(undefined)}>
          {notice}
        </Notice>
      )}

      <Notice tone="info">
        {t(
          "CareDesk uses your configured privacy mode. Local OCR can read scans; unclear fields need review. External AI is off by default and needs separate approval for each document.",
          "CareDesk आपके चुने गोपनीयता मोड में काम करता है। स्थानीय OCR स्कैन पढ़ सकता है; अस्पष्ट जानकारी की समीक्षा ज़रूरी है। बाहरी AI डिफ़ॉल्ट रूप से बंद है और हर दस्तावेज़ की अलग अनुमति चाहिए।",
        )}
        {" "}<Link className="text-button" to="/settings">{t("Privacy settings", "गोपनीयता सेटिंग्स")}</Link>
      </Notice>

      <div className="workspace-summary">
        <div className="summary-family">
          <span className="summary-icon">
            <UsersRound size={22} />
          </span>
          <div>
            <span className="summary-label">
              {t("YOUR CARE CIRCLE", "आपके अपने")}
            </span>
            <div className="family-chips">
              {family.data?.length ? (
                family.data.map((member) => (
                  <span
                    className="family-chip"
                    key={member.id}
                    title={
                      member.aliases.length
                        ? `${member.name} · ${member.aliases.join(", ")}`
                        : member.name
                    }
                  >
                    <span
                      className={`member-initial member-initial-${member.relation}`}
                    >
                      {initials(member.name)}
                    </span>
                    {member.name}
                  </span>
                ))
              ) : (
                <span className="muted">
                  {t("No family members added", "परिवार के सदस्य नहीं जोड़े गए")}
                </span>
              )}
            </div>
          </div>
          <Link
            to="/onboarding?step=family"
            className="icon-button summary-edit"
            aria-label={t("Edit family", "परिवार में बदलाव करें")}
          >
            <Settings2 size={17} />
          </Link>
        </div>
        <div className="summary-count">
          <Folder size={20} />
          <strong>{counts.drive}</strong>
          <span>{t("files loaded", "फ़ाइलें लोड हुईं")}</span>
        </div>
        <div className="summary-count">
          <Mail size={20} />
          <strong>{counts.gmail}</strong>
          <span>{t("emails loaded", "ईमेल लोड हुए")}</span>
        </div>
      </div>

      <div className="section-label connected-label">
        <span>{t("YOUR CONNECTIONS", "आपके कनेक्शन")}</span>
        <span>
          <ShieldCheck size={13} />
          {t("Read-only access", "केवल पढ़ने की अनुमति")}
        </span>
      </div>
      <div className="connection-grid">
        {(["drive", "gmail"] as const).map((type) => {
          const source = sources.data?.find((entry) => entry.type === type);
          const Icon = type === "drive" ? Folder : Mail;
          return (
            <section
              className={`connection-card connection-${type}`}
              key={type}
            >
              <div className="connection-top">
                <span className={`source-icon source-${type}`}>
                  <Icon size={22} strokeWidth={1.7} />
                </span>
                <h2>{type === "drive" ? "Google Drive" : "Gmail"}</h2>
                {source ? (
                  <span className="connected-badge">
                    <span className="status-dot" />
                    {t("Connected", "कनेक्ट है")}
                  </span>
                ) : (
                  <span className="not-connected-badge">
                    {t("Not connected", "कनेक्ट नहीं है")}
                  </span>
                )}
              </div>
              {source ? (
                <>
                  <div className="connection-config">
                    {source.type === "drive" ? (
                      <p className="folder-name">
                        <Folder size={16} />
                        {source.config.folderName}
                      </p>
                    ) : (
                      <p className="query-preview" title={source.config.query}>
                        {source.config.query}
                      </p>
                    )}
                  </div>
                  <div className="connection-meta">
                    <span>
                      <Clock3 size={13} />
                      {source.lastSyncedAt
                        ? `${t("Last loaded", "पिछली बार लोड")} ${formatDate(source.lastSyncedAt)}`
                        : t("No preview loaded yet", "झलक अभी लोड नहीं हुई")}
                    </span>
                    <Link
                      to={`/onboarding?step=${type}`}
                      className="text-button"
                    >
                      {t("Edit", "बदलें")}
                    </Link>
                  </div>
                  <div className="connection-actions">
                    <Button
                      variant="ghost"
                      busy={busySource === source.id}
                      disabled={busy}
                      onClick={() => void refreshOne(source)}
                    >
                      <RefreshCw size={14} />
                      {t("Refresh first page", "पहला पेज रीफ़्रेश करें")}
                    </Button>
                    {continuations[source.id] ? (
                      <Button
                        variant="secondary"
                        disabled={busy}
                        onClick={() => void refreshOne(source, true)}
                      >
                        <ArrowDown size={14} />
                        {t("Load more", "और लोड करें")}
                      </Button>
                    ) : continuations[source.id] === null ? (
                      <span className="all-loaded">
                        <Check size={14} />
                        {t("All available pages loaded", "सभी उपलब्ध पेज लोड हुए")}
                      </span>
                    ) : (
                      <span className="continuation-help">
                        {t(
                          "Refresh to check for more",
                          "और देखने के लिए रीफ़्रेश करें",
                        )}
                      </span>
                    )}
                  </div>
                </>
              ) : (
                <div className="disconnected-body">
                  <p>
                    {type === "drive"
                      ? t(
                          "Choose the folder that holds your family’s documents.",
                          "परिवार के दस्तावेज़ों वाला फ़ोल्डर चुनें।",
                        )
                      : t(
                          "Find renewal notices, receipts, bills and reports.",
                          "नवीनीकरण नोटिस, रसीदें, बिल और रिपोर्ट खोजें।",
                        )}
                  </p>
                  <Link className="text-button" to={`/onboarding?step=${type}`}>
                    {t("Set up connection", "कनेक्शन जोड़ें")}
                    <ArrowRight size={15} />
                  </Link>
                </div>
              )}
            </section>
          );
        })}
      </div>

      <section className="inventory-section">
        <div className="inventory-heading">
          <div>
            <h2>{t("Sources preview", "स्रोतों की झलक")}</h2>
            <p>
              {t(
                "Loaded file and email records. Open an original to view it in Google.",
                "लोड की गई फ़ाइलों और ईमेल का रिकॉर्ड। मूल दस्तावेज़ Google में खोलकर देखें।",
              )}
            </p>
          </div>
          <span className="inventory-total">
            {total} {t("loaded", "लोड हुए")}
          </span>
        </div>
        <div className="inventory-controls">
          <div
            className="source-tabs"
            role="group"
            aria-label={t("Filter by source", "स्रोत के अनुसार छाँटें")}
          >
            {(
              [
                {
                  value: "all",
                  label: t("All sources", "सभी स्रोत"),
                  count: counts.drive + counts.gmail,
                  icon: Files,
                },
                {
                  value: "drive",
                  label: "Google Drive",
                  count: counts.drive,
                  icon: Folder,
                },
                {
                  value: "gmail",
                  label: "Gmail",
                  count: counts.gmail,
                  icon: Mail,
                },
              ] as const
            ).map((tab) => (
              <button
                key={tab.value}
                type="button"
                className={
                  filter === tab.value ? "source-tab active" : "source-tab"
                }
                onClick={() => {
                  setFilter(tab.value);
                  setPage(1);
                }}
                aria-pressed={filter === tab.value}
              >
                <tab.icon size={15} />
                <span>{tab.label}</span>
                <span className="tab-count">{tab.count}</span>
              </button>
            ))}
          </div>
          <span className="date-format-note">DD/MM/YYYY</span>
        </div>
        {inventory.error ? (
          <div className="browser-error">
            <Notice>{errorMessage(inventory.error)}</Notice>
            <Button
              variant="secondary"
              onClick={() => void inventory.refetch()}
            >
              {t("Try again", "फिर कोशिश करें")}
            </Button>
          </div>
        ) : inventory.isFetching && !inventory.currentData ? (
          <Loading
            label={t(
              "Loading your source preview…",
              "स्रोतों की झलक लोड हो रही है…",
            )}
          />
        ) : !inventory.data?.items.length ? (
          <EmptyState
            icon={filter === "gmail" ? Mail : Files}
            title={t(
              "Your preview is ready for its first records.",
              "पहले रिकॉर्ड के लिए आपकी झलक तैयार है।",
            )}
            detail={t(
              "Connect a source or refresh one above. Only supported files in the selected folder and emails matching your query will appear.",
              "ऊपर कोई स्रोत जोड़ें या रीफ़्रेश करें। केवल चुने हुए फ़ोल्डर की समर्थित फ़ाइलें और खोज से मिलते ईमेल दिखेंगे।",
            )}
          >
            <Link className="button button-secondary" to="/onboarding">
              {t("Review connections", "कनेक्शन देखें")}
              <ArrowRight size={16} />
            </Link>
          </EmptyState>
        ) : (
          <>
            <div
              className="inventory-table-wrap"
              aria-busy={inventory.isFetching}
            >
              <table className="inventory-table inventory-table-review">
                <thead>
                  <tr>
                    <th>{t("DOCUMENT / EMAIL", "दस्तावेज़ / ईमेल")}</th>
                    <th>{t("SOURCE", "स्रोत")}</th>
                    <th>{t("LAST UPDATED", "अंतिम बदलाव")}</th>
                    <th>{t("STATUS", "स्थिति")}</th>
                    <th>
                      <span className="sr-only">
                        {t("Review or open original", "समीक्षा करें या मूल खोलें")}
                      </span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {inventory.data.items.map((item) => (
                    <tr key={item.id}>
                      <td>
                        <div className="item-title-cell">
                          <ItemIcon item={item} />
                          <div>
                            <strong>
                              {item.title || t("Untitled", "बिना शीर्षक")}
                            </strong>
                            <small>{mimeLabel(item)}</small>
                          </div>
                        </div>
                      </td>
                      <td>
                        <span
                          className={`table-source table-source-${item.sourceType}`}
                        >
                          {item.sourceType === "drive" ? (
                            <Folder size={13} />
                          ) : (
                            <Mail size={13} />
                          )}
                          {item.sourceType === "drive" ? "Drive" : "Gmail"}
                        </span>
                      </td>
                      <td className="date-cell">
                        {formatDate(item.modifiedAt)}
                      </td>
                      <td>
                        <span
                          className={`item-status item-status-${item.status}`}
                        >
                          <span />
                          {statusLabel(item.status)}
                        </span>
                        {item.failureReason && (
                          <small className="item-failure-reason">{item.failureReason}</small>
                        )}
                      </td>
                      <td>
                        <div className="item-row-actions">
                          <Link
                            className="text-button"
                            to={`/documents/${encodeURIComponent(item.id)}`}
                            aria-label={t(`Review ${item.title}`, `${item.title} की समीक्षा करें`)}
                          >
                            {t("Review", "समीक्षा")}
                          </Link>
                        {safeExternalLink(item.externalLink) && (
                          <a
                            className="icon-button open-original"
                            href={safeExternalLink(item.externalLink)}
                            target="_blank"
                            rel="noopener noreferrer"
                            title={t("Open original", "मूल खोलें")}
                            aria-label={t(
                              `Open ${item.title} in Google`,
                              `${item.title} Google में खोलें`,
                            )}
                          >
                            <ExternalIcon />
                          </a>
                        )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="inventory-pagination">
              <span>
                {t("Showing", "दिखाए जा रहे हैं")} {(page - 1) * pageSize + 1}–
                {Math.min(page * pageSize, total)} {t("of", "/")} {total}{" "}
                {t("loaded records", "लोड रिकॉर्ड")}
              </span>
              <div>
                <button
                  className="icon-button"
                  type="button"
                  disabled={page <= 1 || inventory.isFetching}
                  onClick={() => setPage((value) => value - 1)}
                  aria-label={t("Previous page", "पिछला पेज")}
                >
                  <ChevronLeft size={17} />
                </button>
                <span>
                  {page} / {totalPages}
                </span>
                <button
                  className="icon-button"
                  type="button"
                  disabled={page >= totalPages || inventory.isFetching}
                  onClick={() => setPage((value) => value + 1)}
                  aria-label={t("Next page", "अगला पेज")}
                >
                  <ChevronRight size={17} />
                </button>
              </div>
            </div>
          </>
        )}
      </section>
      <div className="inventory-footnote">
        <ShieldCheck size={16} />
        <p>
          {t(
            "CareDesk keeps document fields and short, masked text excerpts. Original files and full email bodies are not stored. Open Review to check or complete a record.",
            "CareDesk दस्तावेज़ की जानकारी और संवेदनशील नंबर छिपाकर छोटे टेक्स्ट अंश सहेजता है। मूल फ़ाइलें और पूरे ईमेल नहीं रखे जाते। रिकॉर्ड जाँचने या पूरा करने के लिए समीक्षा खोलें।",
          )}
        </p>
      </div>
    </div>
  );
}
