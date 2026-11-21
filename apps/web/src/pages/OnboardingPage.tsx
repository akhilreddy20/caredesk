import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronRight,
  Folder,
  FolderOpen,
  Heart,
  Mail,
  Plus,
  Search,
  ShieldCheck,
  Trash2,
  UsersRound,
} from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import {
  DEFAULT_GMAIL_QUERY,
  gmailSourceSchema,
  upsertMemberSchema,
  type DriveFolder,
  type DriveSource,
  type FamilyMember,
  type GmailMessagePreview,
  type GmailSource,
  type Relation,
  type UpsertMemberInput,
} from "@caredesk/shared";
import {
  useDeleteMemberMutation,
  useGetFamilyQuery,
  useGetFoldersQuery,
  useGetLabelsQuery,
  useGetSourcesQuery,
  useLazyPreviewGmailQuery,
  useSelectFolderMutation,
  useSelectGmailMutation,
  useSyncSourceMutation,
  useUpsertMemberMutation,
} from "../api";
import {
  Button,
  EmptyState,
  ExternalIcon,
  Loading,
  Notice,
  PrivacyNote,
} from "../components";
import { useLanguage } from "../i18n";
import { GOOGLE_LOGIN_URL } from "../config";
import {
  dateFromInput,
  dateToInput,
  errorMessage,
  formatDate,
  rememberSourcePage,
  safeExternalLink,
  splitAliases,
} from "../lib";

interface FamilyDraft {
  key: string;
  id?: string;
  name: string;
  relation: Relation;
  dob: string;
  aliases: string;
}

function emptyDraft(relation: Relation): FamilyDraft {
  return { key: crypto.randomUUID(), name: "", relation, dob: "", aliases: "" };
}

function fromMember(member: FamilyMember): FamilyDraft {
  return {
    key: member.id,
    id: member.id,
    name: member.name,
    relation: member.relation,
    dob: dateToInput(member.dateOfBirth),
    aliases: member.aliases.join(", "),
  };
}

function FamilyStep({
  members,
  onNext,
}: {
  members: FamilyMember[];
  onNext: () => void;
}) {
  const { t } = useLanguage();
  const [drafts, setDrafts] = useState<FamilyDraft[]>(() =>
    members.length
      ? members.map(fromMember)
      : [emptyDraft("father"), emptyDraft("mother"), emptyDraft("self")],
  );
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [upsertMember] = useUpsertMemberMutation();
  const [deleteMember, deleteState] = useDeleteMemberMutation();
  const busy = saving || deleteState.isLoading;
  const relationLabel = (relation: Relation) =>
    ({
      father: t("Dad", "पापा"),
      mother: t("Mom", "माँ"),
      self: t("Self", "मैं"),
      other: t("Family member", "परिवार के सदस्य"),
    })[relation];
  const update = (key: string, patch: Partial<FamilyDraft>) =>
    setDrafts((rows) =>
      rows.map((row) => (row.key === key ? { ...row, ...patch } : row)),
    );
  const remove = async (draft: FamilyDraft) => {
    if (
      draft.id &&
      !window.confirm(
        t(
          `Remove ${draft.name} from your family profile?`,
          `क्या ${draft.name} को परिवार की प्रोफ़ाइल से हटाएँ?`,
        ),
      )
    )
      return;
    try {
      setError(undefined);
      if (draft.id) await deleteMember(draft.id).unwrap();
      setDrafts((rows) => rows.filter((row) => row.key !== draft.key));
    } catch (failure) {
      setError(errorMessage(failure));
    }
  };
  const save = async (event: FormEvent) => {
    event.preventDefault();
    setError(undefined);
    try {
      const meaningful = drafts.filter(
        (draft) =>
          draft.id ||
          draft.name.trim() ||
          draft.aliases.trim() ||
          draft.dob.trim(),
      );
      if (!meaningful.length)
        throw new Error(
          t(
            "Add at least one family member to continue.",
            "आगे बढ़ने के लिए परिवार का कम से कम एक सदस्य जोड़ें।",
          ),
        );
      const parsed: { key: string; input: UpsertMemberInput }[] =
        meaningful.map((draft) => {
          const result = upsertMemberSchema.safeParse({
            ...(draft.id ? { id: draft.id } : {}),
            name: draft.name.trim(),
            relation: draft.relation,
            aliases: splitAliases(draft.aliases),
            dateOfBirth: dateFromInput(draft.dob),
          });
          if (!result.success)
            throw new Error(
              `${relationLabel(draft.relation)}: ${result.error.issues.map((issue) => issue.message).join(". ")}`,
            );
          return { key: draft.key, input: result.data };
        });
      setSaving(true);
      for (const entry of parsed) {
        const saved = await upsertMember(entry.input).unwrap();
        update(entry.key, { id: saved.id });
      }
      onNext();
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setSaving(false);
    }
  };
  return (
    <form onSubmit={(event) => void save(event)}>
      <div className="step-heading">
        <span className="section-kicker">
          01 / {t("YOUR PEOPLE", "आपके अपने")}
        </span>
        <h2>{t("Who are you looking after?", "आप किन अपनों का ख़याल रखते हैं?")}</h2>
        <p>
          {t(
            "Add their names as they appear on documents. Different spellings help bring their paperwork together later.",
            "दस्तावेज़ों पर लिखे नाम जोड़ें। नाम की अलग-अलग वर्तनी आगे उनके दस्तावेज़ जोड़ने में मदद करेगी।",
          )}
        </p>
      </div>
      {error && <Notice>{error}</Notice>}
      <div className="family-form-list">
        {drafts.map((draft, index) => (
          <fieldset className="family-card" key={draft.key} disabled={busy}>
            <legend className="sr-only">
              {relationLabel(draft.relation)} {index + 1}
            </legend>
            <div className="family-card-heading">
              <span className={`family-avatar family-avatar-${draft.relation}`}>
                <UsersRound size={20} />
              </span>
              <div>
                <strong>{relationLabel(draft.relation)}</strong>
                <small>{t("Family profile", "परिवार की प्रोफ़ाइल")}</small>
              </div>
              <button
                type="button"
                className="icon-button remove-member"
                aria-label={t(
                  `Remove ${draft.name || relationLabel(draft.relation)}`,
                  `${draft.name || relationLabel(draft.relation)} को हटाएँ`,
                )}
                onClick={() => void remove(draft)}
              >
                <Trash2 size={16} />
              </button>
            </div>
            <div className="form-grid">
              <div className="field">
                <label htmlFor={`${draft.key}-name`}>
                  {t("Full name", "पूरा नाम")}
                </label>
                <input
                  id={`${draft.key}-name`}
                  value={draft.name}
                  onChange={(event) =>
                    update(draft.key, { name: event.target.value })
                  }
                  maxLength={120}
                  placeholder={t(
                    "Name on their documents",
                    "दस्तावेज़ों पर लिखा नाम",
                  )}
                  autoComplete="off"
                />
              </div>
              <div className="field">
                <label htmlFor={`${draft.key}-relation`}>
                  {t("Relationship", "रिश्ता")}
                </label>
                <select
                  id={`${draft.key}-relation`}
                  value={draft.relation}
                  onChange={(event) =>
                    update(draft.key, {
                      relation: event.target.value as Relation,
                    })
                  }
                >
                  <option value="father">{t("Father", "पिता")}</option>
                  <option value="mother">{t("Mother", "माता")}</option>
                  <option value="self">{t("Self", "स्वयं")}</option>
                  <option value="other">{t("Other", "अन्य")}</option>
                </select>
              </div>
              <div className="field field-wide">
                <label htmlFor={`${draft.key}-aliases`}>
                  {t("Other spellings", "नाम की अन्य वर्तनी")}{" "}
                  <span>{t("Optional", "वैकल्पिक")}</span>
                </label>
                <input
                  id={`${draft.key}-aliases`}
                  value={draft.aliases}
                  onChange={(event) =>
                    update(draft.key, { aliases: event.target.value })
                  }
                  placeholder={"e.g. Ramesh K., K Ramesh, रमेश"}
                  aria-describedby={`${draft.key}-aliases-help`}
                />
                <small id={`${draft.key}-aliases-help`}>
                  {t(
                    "Separate names with commas. Hindi names are welcome.",
                    "नामों को कॉमा से अलग करें। हिन्दी नाम भी जोड़ सकते हैं।",
                  )}
                </small>
              </div>
              <div className="field">
                <label htmlFor={`${draft.key}-dob`}>
                  {t("Date of birth", "जन्म तिथि")}{" "}
                  <span>{t("Optional", "वैकल्पिक")}</span>
                </label>
                <input
                  id={`${draft.key}-dob`}
                  value={draft.dob}
                  onChange={(event) =>
                    update(draft.key, { dob: event.target.value })
                  }
                  placeholder="DD/MM/YYYY"
                  maxLength={10}
                  inputMode="numeric"
                  autoComplete="off"
                />
              </div>
            </div>
          </fieldset>
        ))}
      </div>
      <button
        type="button"
        className="add-member"
        disabled={busy || drafts.length >= 20}
        onClick={() => setDrafts((rows) => [...rows, emptyDraft("other")])}
      >
        <Plus size={18} />
        {t("Add another family member", "परिवार का एक और सदस्य जोड़ें")}
      </button>
      <div className="step-actions">
        <span className="optional-hint">
          {t(
            "You can update these details anytime.",
            "आप ये जानकारी कभी भी बदल सकते हैं।",
          )}
        </span>
        <Button type="submit" busy={saving} disabled={deleteState.isLoading}>
          {t("Save & continue", "सहेजें और आगे बढ़ें")}
          <ArrowRight size={17} />
        </Button>
      </div>
    </form>
  );
}

function DriveStep({
  source,
  onNext,
  onBack,
}: {
  source?: DriveSource;
  onNext: () => void;
  onBack: () => void;
}) {
  const { t } = useLanguage();
  const [path, setPath] = useState<DriveFolder[]>([
    { id: "root", name: "My Drive" },
  ]);
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [pageToken, setPageToken] = useState<string>();
  const [folders, setFolders] = useState<DriveFolder[]>([]);
  const [selected, setSelected] = useState<DriveFolder | undefined>(() =>
    source
      ? { id: source.config.folderId, name: source.config.folderName }
      : undefined,
  );
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [selectFolder] = useSelectFolderMutation();
  const [syncSource] = useSyncSourceMutation();
  const currentFolder = path[path.length - 1] ?? {
    id: "root",
    name: "My Drive",
  };
  useEffect(() => {
    if (search.trim() === debouncedSearch) return;
    const timeout = setTimeout(() => {
      setDebouncedSearch(search.trim());
      setPageToken(undefined);
      setFolders([]);
    }, 300);
    return () => clearTimeout(timeout);
  }, [search, debouncedSearch]);
  const query = useGetFoldersQuery({
    ...(debouncedSearch
      ? { q: debouncedSearch }
      : { parentId: currentFolder.id }),
    ...(pageToken ? { pageToken } : {}),
  });
  useEffect(() => {
    if (!query.currentData) return;
    setFolders((previous) =>
      pageToken
        ? [
            ...new Map(
              [...previous, ...query.currentData!.folders].map((folder) => [
                folder.id,
                folder,
              ]),
            ).values(),
          ]
        : query.currentData!.folders,
    );
  }, [query.currentData, pageToken]);
  const openFolder = (folder: DriveFolder) => {
    setPath((previous) => [...previous, folder]);
    setSearch("");
    setDebouncedSearch("");
    setPageToken(undefined);
    setFolders([]);
  };
  const openBreadcrumb = (index: number) => {
    setPath((previous) => previous.slice(0, index + 1));
    setSearch("");
    setDebouncedSearch("");
    setPageToken(undefined);
    setFolders([]);
  };
  const save = async () => {
    if (!selected) return;
    try {
      setError(undefined);
      setBusy(true);
      const saved = await selectFolder({ folderId: selected.id }).unwrap();
      const synced = await syncSource({ sourceId: saved.id }).unwrap();
      rememberSourcePage(saved.id, synced.nextPageToken);
      onNext();
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section>
      <div className="step-heading">
        <span className="section-kicker">02 / GOOGLE DRIVE</span>
        <h2>{t("Where do the documents live?", "दस्तावेज़ कहाँ रखे हैं?")}</h2>
        <p>
          {t(
            "Choose a folder with your family’s paperwork. We’ll list the PDF, JPG, PNG and DOCX files directly inside it.",
            "परिवार के दस्तावेज़ों वाला फ़ोल्डर चुनें। हम उसके भीतर की PDF, JPG, PNG और DOCX फ़ाइलें दिखाएँगे।",
          )}
        </p>
      </div>
      {error && (
        <Notice>
          {error}{" "}
          <a href={GOOGLE_LOGIN_URL} className="text-button">
            {t("Reconnect Google", "Google फिर जोड़ें")}
          </a>
        </Notice>
      )}
      <div className="folder-browser">
        <div className="folder-toolbar">
          <div className="search-field">
            <Search size={18} aria-hidden="true" />
            <input
              type="search"
              aria-label={t("Search Drive folders", "Drive फ़ोल्डर खोजें")}
              placeholder={t("Search your folders…", "अपने फ़ोल्डर खोजें…")}
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              disabled={busy}
            />
          </div>
        </div>
        <div
          className="folder-breadcrumbs"
          aria-label={t("Folder path", "फ़ोल्डर पथ")}
        >
          {path.map((folder, index) => (
            <span key={`${folder.id}-${index}`}>
              <button
                type="button"
                disabled={busy}
                onClick={() => openBreadcrumb(index)}
              >
                {index === 0 && <FolderOpen size={14} />}
                {folder.name}
              </button>
              {index < path.length - 1 && <ChevronRight size={13} />}
            </span>
          ))}
          {!debouncedSearch && currentFolder.id !== "root" && (
            <button
              type="button"
              className="text-button use-current-folder"
              disabled={busy}
              onClick={() => setSelected(currentFolder)}
            >
              {t("Select this folder", "यह फ़ोल्डर चुनें")}
            </button>
          )}
        </div>
        {query.error ? (
          <div className="browser-error">
            <Notice>
              {errorMessage(query.error)}{" "}
              <a className="text-button" href={GOOGLE_LOGIN_URL}>
                {t("Reconnect Google", "Google फिर जोड़ें")}
              </a>
            </Notice>
            <Button variant="secondary" onClick={() => void query.refetch()}>
              {t("Try again", "फिर कोशिश करें")}
            </Button>
          </div>
        ) : query.isFetching && !folders.length ? (
          <Loading label={t("Finding your folders…", "आपके फ़ोल्डर खोज रहे हैं…")} />
        ) : !folders.length ? (
          <EmptyState
            icon={Folder}
            title={t("No folders here yet", "यहाँ कोई फ़ोल्डर नहीं है")}
            detail={t(
              "Try another search or folder. Create folders in Google Drive; CareDesk has read-only access.",
              "कोई और खोज या फ़ोल्डर आज़माएँ। नए फ़ोल्डर Google Drive में बनाएँ; CareDesk केवल पढ़ सकता है।",
            )}
          />
        ) : (
          <div
            className="folder-list"
            role="radiogroup"
            aria-label={t("Choose a Drive folder", "एक Drive फ़ोल्डर चुनें")}
          >
            {folders.map((folder) => (
              <div
                className={`folder-row ${selected?.id === folder.id ? "folder-row-selected" : ""}`}
                key={folder.id}
              >
                <label>
                  <input
                    type="radio"
                    name="drive-folder"
                    checked={selected?.id === folder.id}
                    onChange={() => setSelected(folder)}
                    disabled={busy}
                  />
                  <span className="folder-row-icon">
                    <Folder size={20} />
                  </span>
                  <span>{folder.name}</span>
                </label>
                <button
                  type="button"
                  className="icon-button"
                  onClick={() => openFolder(folder)}
                  disabled={busy}
                  aria-label={t(`Open ${folder.name}`, `${folder.name} खोलें`)}
                >
                  <ChevronRight size={18} />
                </button>
              </div>
            ))}
          </div>
        )}
        {query.currentData?.nextPageToken && (
          <div className="folder-pagination">
            <Button
              variant="ghost"
              busy={query.isFetching}
              disabled={busy}
              onClick={() => setPageToken(query.currentData?.nextPageToken)}
            >
              {t("Show more folders", "और फ़ोल्डर दिखाएँ")}
            </Button>
          </div>
        )}
      </div>
      {selected && (
        <div className="selected-folder">
          <span>
            <Check size={17} />
            {t("Selected folder", "चुना हुआ फ़ोल्डर")}
          </span>
          <strong>{selected.name}</strong>
        </div>
      )}
      <div className="context-note">
        <ShieldCheck size={18} />
        <p>
          {t(
            "Only files directly in this folder are included. Subfolders are not scanned. Your originals are never saved to CareDesk.",
            "केवल इस फ़ोल्डर की फ़ाइलें शामिल होंगी। भीतर के अन्य फ़ोल्डर स्कैन नहीं होंगे। आपकी मूल फ़ाइलें CareDesk में सहेजी नहीं जातीं।",
          )}
        </p>
      </div>
      <div className="step-actions">
        <Button variant="ghost" onClick={onBack} disabled={busy}>
          <ArrowLeft size={17} />
          {t("Back", "पीछे")}
        </Button>
        <Button onClick={() => void save()} disabled={!selected} busy={busy}>
          {t("Connect folder & continue", "फ़ोल्डर जोड़ें और आगे बढ़ें")}
          <ArrowRight size={17} />
        </Button>
      </div>
    </section>
  );
}

function GmailStep({
  source,
  onBack,
}: {
  source?: GmailSource;
  onBack: () => void;
}) {
  const { t } = useLanguage();
  const navigate = useNavigate();
  const [query, setQuery] = useState(
    source?.config.query ?? DEFAULT_GMAIL_QUERY,
  );
  const [labelId, setLabelId] = useState(source?.config.labelId ?? "");
  const labels = useGetLabelsQuery();
  const [preview, previewState] = useLazyPreviewGmailQuery();
  const [messages, setMessages] = useState<GmailMessagePreview[]>([]);
  const [previewKey, setPreviewKey] = useState<string>();
  const [nextPageToken, setNextPageToken] = useState<string>();
  const [estimate, setEstimate] = useState<number>();
  const [selectGmail] = useSelectGmailMutation();
  const [syncSource] = useSyncSourceMutation();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const configKey = `${query.trim()}|${labelId}`;
  const showPreview = previewKey === configKey;
  const config = () => {
    const parsed = gmailSourceSchema.safeParse({
      query: query.trim(),
      ...(labelId ? { labelId } : {}),
    });
    if (!parsed.success) {
      throw new Error(parsed.error.issues.map((issue) => issue.message).join('. '));
    }
    return parsed.data;
  };
  const fetchPreview = async (loadMore = false) => {
    try {
      setError(undefined);
      const result = await preview({
        ...config(),
        ...(loadMore && nextPageToken ? { pageToken: nextPageToken } : {}),
      }).unwrap();
      setMessages((previous) =>
        loadMore
          ? [
              ...new Map(
                [...previous, ...result.messages].map((message) => [
                  message.id,
                  message,
                ]),
              ).values(),
            ]
          : result.messages,
      );
      setNextPageToken(result.nextPageToken);
      setEstimate(result.resultSizeEstimate);
      setPreviewKey(configKey);
    } catch (failure) {
      setError(errorMessage(failure));
    }
  };
  const save = async () => {
    try {
      setError(undefined);
      const validated = config();
      setBusy(true);
      const saved = await selectGmail(validated).unwrap();
      const synced = await syncSource({ sourceId: saved.id }).unwrap();
      rememberSourcePage(saved.id, synced.nextPageToken);
      navigate("/sources");
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section>
      <div className="step-heading">
        <span className="section-kicker">03 / GMAIL</span>
        <h2>{t("Find the emails that matter.", "ज़रूरी ईमेल खोजें।")}</h2>
        <p>
          {t(
            "Choose the search CareDesk should use for renewal notices, premium receipts, bills and reports.",
            "नवीनीकरण नोटिस, प्रीमियम रसीदें, बिल और रिपोर्ट खोजने के लिए CareDesk की खोज तय करें।",
          )}
        </p>
      </div>
      {error && (
        <Notice>
          {error}{" "}
          <a href={GOOGLE_LOGIN_URL} className="text-button">
            {t("Reconnect Google", "Google फिर जोड़ें")}
          </a>
        </Notice>
      )}
      <div className="gmail-config">
        <div className="gmail-heading">
          <span className="source-icon source-gmail">
            <Mail size={22} />
          </span>
          <div>
            <h3>{t("Your email search", "आपके ईमेल की खोज")}</h3>
            <p>
              {t(
                "Works with familiar Gmail search terms.",
                "Gmail के परिचित खोज शब्दों का इस्तेमाल करें।",
              )}
            </p>
          </div>
        </div>
        <div className="field">
          <label htmlFor="gmail-label">
            {t("Limit to a label", "एक लेबल तक सीमित करें")}{" "}
            <span>{t("Optional", "वैकल्पिक")}</span>
          </label>
          <select
            id="gmail-label"
            value={labelId}
            onChange={(event) => setLabelId(event.target.value)}
            disabled={busy || labels.isLoading}
          >
            <option value="">{t("All labels", "सभी लेबल")}</option>
            {labels.data?.labels.map((label) => (
              <option key={label.id} value={label.id}>
                {label.name}
              </option>
            ))}
          </select>
          {labels.error && (
            <small className="field-warning">
              {t(
                "Labels could not load. You can still use a query, or",
                "लेबल लोड नहीं हुए। आप खोज का इस्तेमाल कर सकते हैं, या",
              )}{" "}
              <button
                type="button"
                className="text-button"
                onClick={() => void labels.refetch()}
              >
                {t("retry", "फिर कोशिश करें")}
              </button>
              .
            </small>
          )}
        </div>
        <div className="field">
          <div className="field-label-row">
            <label htmlFor="gmail-query">{t("Gmail query", "Gmail खोज")}</label>
            <button
              type="button"
              className="text-button"
              disabled={busy}
              onClick={() => setQuery(DEFAULT_GMAIL_QUERY)}
            >
              {t("Use suggested search", "सुझाई गई खोज चुनें")}
            </button>
          </div>
          <textarea
            id="gmail-query"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            rows={4}
            maxLength={2000}
            disabled={busy}
            spellCheck={false}
            aria-describedby="gmail-query-help"
          />
          <small id="gmail-query-help">
            {t(
              "The suggested search finds any of these terms from the last two years. Add terms such as from: or label: to narrow it down.",
              "सुझाई गई खोज पिछले दो साल के ईमेल में इनमें से कोई भी शब्द ढूँढ़ती है। खोज सीमित करने के लिए from: या label: जोड़ें।",
            )}
          </small>
        </div>
        <Button
          variant="secondary"
          busy={previewState.isFetching}
          disabled={busy || !query.trim()}
          onClick={() => void fetchPreview()}
        >
          <Search size={17} />
          {t("Preview matching emails", "मिलने वाले ईमेल देखें")}
        </Button>
      </div>
      {showPreview && (
        <div className="gmail-match-preview">
          <div className="section-label">
            <span>{t("MATCHING EMAILS", "मिलते हुए ईमेल")}</span>
            <span>
              {messages.length} {t("loaded", "लोड हुए")}
              {typeof estimate === "number" && estimate > messages.length
                ? ` · ${t("Google estimate", "Google का अनुमान")}: ${estimate}`
                : ""}
            </span>
          </div>
          {!messages.length ? (
            <EmptyState
              icon={Mail}
              title={t("No matching emails", "कोई ईमेल नहीं मिला")}
              detail={t(
                "Try a broader query or another label. You can still save this search.",
                "खोज को व्यापक करें या दूसरा लेबल चुनें। आप यह खोज फिर भी सहेज सकते हैं।",
              )}
            />
          ) : (
            <div className="gmail-message-list">
              {messages.map((message) => (
                <div className="gmail-message" key={message.id}>
                  <Mail size={17} />
                  <div>
                    <strong>
                      {message.title || t("(No subject)", "(कोई विषय नहीं)")}
                    </strong>
                    <small>{message.from}</small>
                  </div>
                  <span className="message-date">
                    {formatDate(message.receivedAt)}
                  </span>
                  {safeExternalLink(message.externalLink) && (
                    <a
                      className="icon-button"
                      href={safeExternalLink(message.externalLink)}
                      target="_blank"
                      rel="noopener noreferrer"
                      aria-label={t("Open email in Gmail", "Gmail में ईमेल खोलें")}
                    >
                      <ExternalIcon />
                    </a>
                  )}
                </div>
              ))}
            </div>
          )}
          {nextPageToken && (
            <div className="folder-pagination">
              <Button
                variant="ghost"
                busy={previewState.isFetching}
                onClick={() => void fetchPreview(true)}
              >
                {t("Load more matches", "और ईमेल लोड करें")}
              </Button>
            </div>
          )}
        </div>
      )}
      <div className="context-note">
        <ShieldCheck size={18} />
        <p>
          {t(
            "CareDesk can read matching emails. It cannot send mail, change Gmail labels or delete Gmail messages. Full email bodies are never stored.",
            "CareDesk मिलते हुए ईमेल पढ़ सकता है। यह ईमेल भेज, Gmail के लेबल बदल या Gmail के ईमेल हटा नहीं सकता। पूरे ईमेल का पाठ सहेजा नहीं जाता।",
          )}
        </p>
      </div>
      <div className="step-actions">
        <Button variant="ghost" onClick={onBack} disabled={busy}>
          <ArrowLeft size={17} />
          {t("Back", "पीछे")}
        </Button>
        <Button
          busy={busy}
          disabled={!query.trim() || previewState.isFetching}
          onClick={() => void save()}
        >
          {t("Finish & view sources", "पूरा करें और स्रोत देखें")}
          <ArrowRight size={17} />
        </Button>
      </div>
    </section>
  );
}

export function OnboardingPage() {
  const { t } = useLanguage();
  const [params] = useSearchParams();
  const family = useGetFamilyQuery();
  const sources = useGetSourcesQuery();
  const [step, setStep] = useState(0);
  const [initialized, setInitialized] = useState(false);
  const drive = sources.data?.find((source) => source.type === "drive");
  const gmail = sources.data?.find((source) => source.type === "gmail");
  const hasFamily = Boolean(family.data?.length);
  useEffect(() => {
    if (initialized || !family.data || !sources.data) return;
    const requested = params.get("step");
    const initialStep = !family.data.length
      ? 0
      : requested === "family"
        ? 0
        : requested === "drive"
          ? 1
          : requested === "gmail" && drive
            ? 2
            : !drive
              ? 1
              : 2;
    setStep(initialStep);
    setInitialized(true);
  }, [family.data, sources.data, initialized, params, drive]);
  if (
    family.isLoading ||
    sources.isLoading ||
    (!initialized && !family.error && !sources.error)
  )
    return <Loading />;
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
          {t("Try again", "फिर कोशिश करें")}
        </Button>
      </div>
    );
  const steps = [
    {
      title: t("Your family", "आपका परिवार"),
      detail: t("The people you care for", "जिनका आप ख़याल रखते हैं"),
      icon: UsersRound,
      done: hasFamily,
    },
    {
      title: t("Google Drive", "Google Drive"),
      detail: t("A home for their documents", "उनके दस्तावेज़ों का ठिकाना"),
      icon: Folder,
      done: Boolean(drive),
    },
    {
      title: t("Gmail", "Gmail"),
      detail: t("The emails that matter", "ज़रूरी ईमेल"),
      icon: Mail,
      done: Boolean(gmail),
    },
  ];
  return (
    <div className="onboarding-page">
      <div className="page-heading">
        <span className="eyebrow">
          {t("A GOOD PLACE TO START", "एक अच्छी शुरुआत")}
        </span>
        <h1>{t("Let’s bring it all together.", "आइए, सब कुछ एक जगह लाएँ।")}</h1>
        <p>
          {t(
            "A few connections today. A little less to keep in your head.",
            "आज कुछ कनेक्शन जोड़ें। मन का बोझ थोड़ा हल्का करें।",
          )}
        </p>
      </div>
      <div className="onboarding-layout">
        <aside className="setup-aside">
          <nav
            className="setup-steps"
            aria-label={t("Setup steps", "सेटअप के चरण")}
          >
            {steps.map((item, index) => (
              <button
                type="button"
                className={`setup-step ${step === index ? "setup-step-active" : ""} ${item.done ? "setup-step-done" : ""}`}
                key={item.title}
                onClick={() => setStep(index)}
                disabled={(index > 0 && !hasFamily) || (index > 1 && !drive)}
                aria-current={step === index ? "step" : undefined}
              >
                <span className="step-number">
                  {item.done && step !== index ? (
                    <Check size={17} />
                  ) : (
                    `0${index + 1}`
                  )}
                </span>
                <span>
                  <strong>{item.title}</strong>
                  <small>{item.detail}</small>
                </span>
                {step === index && (
                  <ChevronRight size={16} className="step-chevron" />
                )}
              </button>
            ))}
          </nav>
          <div className="setup-note">
            <span className="setup-note-icon">
              <Heart size={23} strokeWidth={1.5} />
            </span>
            <h3>{t("Care, with boundaries.", "देखभाल, आपकी शर्तों पर।")}</h3>
            <p>
              {t(
                "You choose what to connect. Original files stay with Google, and you stay in control of your family’s data.",
                "आप तय करते हैं कि क्या जोड़ना है। मूल फ़ाइलें Google में रहती हैं, और परिवार के डेटा का नियंत्रण आपके पास रहता है।",
              )}
            </p>
            <PrivacyNote compact />
          </div>
        </aside>
        <div className="setup-panel">
          {step === 0 && (
            <FamilyStep members={family.data ?? []} onNext={() => setStep(1)} />
          )}
          {step === 1 && (
            <DriveStep
              source={drive}
              onBack={() => setStep(0)}
              onNext={() => setStep(2)}
            />
          )}
          {step === 2 && <GmailStep source={gmail} onBack={() => setStep(1)} />}
        </div>
      </div>
    </div>
  );
}
