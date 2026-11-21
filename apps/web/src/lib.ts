export function errorMessage(error: unknown): string {
  if (error && typeof error === "object") {
    if (
      "data" in error &&
      error.data &&
      typeof error.data === "object" &&
      "message" in error.data
    ) {
      const message = error.data.message;
      if (typeof message === "string") return message;
      if (
        Array.isArray(message) &&
        message.every((part) => typeof part === "string")
      )
        return message.join(" ");
    }
    if ("status" in error && error.status === 401)
      return "Your session has expired. Please sign in with Google again.";
    if ("status" in error && error.status === "FETCH_ERROR")
      return "CareDesk could not reach the server. Check that the API is running, then try again.";
    if ("message" in error && typeof error.message === "string")
      return error.message;
  }
  return "Something went wrong. Please try again.";
}

export function isUnauthorized(error: unknown): boolean {
  return Boolean(
    error &&
    typeof error === "object" &&
    "status" in error &&
    error.status === 401,
  );
}

export function formatDate(value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat("en-GB", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    timeZone: "Asia/Kolkata",
  }).format(date);
}

export function dateToInput(value: string | null | undefined): string {
  if (!value) return "";
  const [year, month, day] = value.slice(0, 10).split("-");
  return year && month && day ? `${day}/${month}/${year}` : "";
}

export function dateFromInput(value: string): string | null {
  if (!value.trim()) return null;
  const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(value.trim());
  if (!match) throw new Error("Enter the date of birth in DD/MM/YYYY format.");
  const [, day, month, year] = match;
  const iso = `${year}-${month}-${day}`;
  const parsed = new Date(`${iso}T00:00:00.000Z`);
  if (
    Number.isNaN(parsed.getTime()) ||
    parsed.toISOString().slice(0, 10) !== iso
  )
    throw new Error("Enter a valid calendar date.");
  if (parsed.getTime() > Date.now())
    throw new Error("Date of birth cannot be in the future.");
  return iso;
}

export function splitAliases(value: string): string[] {
  return [
    ...new Set(
      value
        .split(/[,\n]/)
        .map((part) => part.trim())
        .filter(Boolean),
    ),
  ];
}

export function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => Array.from(part)[0] ?? "")
    .join("")
    .toLocaleUpperCase();
}

export function safeExternalLink(value: string): string | undefined {
  try {
    const url = new URL(value);
    return url.protocol === "https:" &&
      ["drive.google.com", "mail.google.com", "docs.google.com"].includes(
        url.hostname,
      )
      ? url.href
      : undefined;
  } catch {
    return undefined;
  }
}

// Continuation tokens live only for the current browser session in memory.
// They are discarded on logout and never persisted to localStorage.
const sourcePages = new Map<string, string | null>();
export function rememberSourcePage(
  sourceId: string,
  nextPageToken?: string,
): void {
  sourcePages.set(sourceId, nextPageToken ?? null);
}
export function sourcePage(sourceId: string): string | null | undefined {
  return sourcePages.get(sourceId);
}
export function clearSourcePages(): void {
  sourcePages.clear();
}
