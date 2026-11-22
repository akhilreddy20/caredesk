import { z } from 'zod';
import { PHASE2_DOC_TYPES } from './phase2';
export * from './phase2';
export * from './india';
export * from './privacy';
export * from './corrections';
export * from './vehicle';
export * from './drafts';
export * from './evaluation';
export * from './capture';

export const DOC_TYPES = PHASE2_DOC_TYPES;
export const docTypeSchema = z.enum(DOC_TYPES);
export type DocType = z.infer<typeof docTypeSchema>;
export const LANGUAGES = ['en', 'hi'] as const;
export const languageSchema = z.enum(LANGUAGES);
export type Language = z.infer<typeof languageSchema>;
export const RELATIONS = ['father', 'mother', 'self', 'other'] as const;
export const relationSchema = z.enum(RELATIONS);
export type Relation = z.infer<typeof relationSchema>;
export const sourceTypeSchema = z.enum(['drive', 'gmail']);
export type SourceType = z.infer<typeof sourceTypeSchema>;
export const itemStatusSchema = z.enum(['pending', 'processing', 'done', 'needs_review', 'failed']);
export type ItemStatus = z.infer<typeof itemStatusSchema>;
export const DEFAULT_GMAIL_QUERY = '{renewal premium policy invoice "due date" report} newer_than:2y';
export const SUPPORTED_MIME_TYPES = [
  'application/pdf', 'image/jpeg', 'image/png',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
] as const;

export const dateOnlySchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a valid date')
  .refine((value) => {
    const parsed = new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
  }, 'Use a real calendar date');

export const upsertMemberSchema = z.object({
  id: z.string().uuid().optional(),
  name: z.string().trim().min(1, 'Enter a name').max(120),
  relation: relationSchema,
  dateOfBirth: dateOnlySchema.nullable().optional(),
  aliases: z.array(z.string().trim().min(1).max(120)).max(20).default([]),
}).strict().refine((value) => !value.dateOfBirth || value.dateOfBirth <= new Date().toISOString().slice(0, 10), {
  message: 'Date of birth cannot be in the future', path: ['dateOfBirth'],
});
export type UpsertMemberInput = z.infer<typeof upsertMemberSchema>;
export type UpsertMemberDto = UpsertMemberInput;
export const selectFolderSchema = z.object({
  folderId: z.string().regex(/^[a-zA-Z0-9_-]+$/).min(1).max(200),
}).strict();
export type SelectFolderDto = z.infer<typeof selectFolderSchema>;
export const gmailSourceSchema = z.object({
  query: z.string().trim().min(1).max(2000).default(DEFAULT_GMAIL_QUERY),
  labelId: z.string().min(1).max(200).optional(),
}).strict();
export type GmailSourceDto = z.infer<typeof gmailSourceSchema>;
export const updateUserSchema = z.object({ language: languageSchema }).strict();
export type UpdateUserDto = z.infer<typeof updateUserSchema>;
export const paginationSchema = z.object({
  page: z.coerce.number().int().min(1).max(100000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});
export type PaginationDto = z.infer<typeof paginationSchema>;

export interface User {
  id: string;
  email: string;
  language: Language;
  createdAt: string;
}
export interface FamilyMember {
  id: string;
  userId: string;
  name: string;
  relation: Relation;
  dateOfBirth: string | null;
  aliases: string[];
  createdAt: string;
}
export interface DriveFolder { id: string; name: string; webViewLink?: string }
export interface DriveFile {
  id: string;
  name: string;
  mimeType: string;
  modifiedTime: string | null;
  webViewLink: string;
  version?: string;
  md5Checksum?: string;
}
export interface GmailLabel { id: string; name: string }
export interface GmailMessagePreview {
  id: string;
  threadId: string;
  title: string;
  from: string;
  receivedAt: string | null;
  externalLink: string;
}
export interface AttachmentMetadata {
  attachmentId: string | null;
  filename: string;
  mimeType: string;
  size: number;
}
interface SourceBase { id: string; userId: string; lastSyncedAt: string | null }
export interface DriveSource extends SourceBase {
  type: 'drive'; config: { folderId: string; folderName: string };
}
export interface GmailSource extends SourceBase {
  type: 'gmail'; config: { query: string; labelId?: string };
}
export type Source = DriveSource | GmailSource;
export interface Item {
  id: string;
  userId: string;
  sourceId: string;
  externalId: string;
  sourceType: SourceType;
  title: string;
  mimeType: string;
  status: ItemStatus;
  externalLink: string;
  modifiedAt: string | null;
  createdAt: string;
  failureReason?: string | null;
  reviewReasons?: string[];
  processedAt?: string | null;
}
export interface FolderListResponse { folders: DriveFolder[]; nextPageToken?: string }
export interface DriveFilesResponse { files: DriveFile[]; nextPageToken?: string }
export interface GmailPreviewResponse {
  messages: GmailMessagePreview[];
  nextPageToken?: string;
  resultSizeEstimate: number;
}
export interface ItemsResponse { items: Item[]; total: number; page: number; pageSize: number }
export interface SyncResponse { source: Source; items: Item[]; nextPageToken?: string; syncedCount: number }

// Future phase contracts only: Phase 1 never creates extracted fields or actions.
export const evidenceSchema = z.object({
  itemId: z.string().uuid(),
  quote: z.string().max(500),
  page: z.number().int().positive().optional(),
}).strict();
export type Evidence = z.infer<typeof evidenceSchema>;
export const extractedDocSchema = z.object({
  id: z.string().uuid(), itemId: z.string().uuid(), memberId: z.string().uuid().nullable(),
  docType: docTypeSchema,
  fields: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])),
  confidence: z.number().min(0).max(1),
  expiryDate: dateOnlySchema.nullable(), issueDate: dateOnlySchema.nullable(),
  amount: z.number().nonnegative().nullable(), currency: z.string().length(3).default('INR'),
  provider: z.string().nullable(), referenceLast4: z.string().max(4).nullable(),
  summary: z.string().max(2000), evidence: z.array(evidenceSchema), createdAt: z.string().datetime(),
}).strict();
export type ExtractedDoc = z.infer<typeof extractedDocSchema>;
export const actionItemSchema = z.object({
  id: z.string().uuid(), userId: z.string().uuid(), memberId: z.string().uuid().nullable(),
  kind: z.enum(['expiring', 'overdue', 'missing', 'mismatch', 'payment_due']),
  severity: z.enum(['info', 'warn', 'critical']), title: z.string(), detail: z.string(),
  dueDate: dateOnlySchema.nullable(), evidenceItemIds: z.array(z.string().uuid()),
  status: z.enum(['open', 'snoozed', 'handled']), handledAt: z.string().datetime().nullable(), dedupeKey: z.string(),
}).strict();
export type ActionItem = z.infer<typeof actionItemSchema>;

export function formatIndianDate(value: string | null | undefined): string {
  if (!value) return '—';
  const dateOnly = value.slice(0, 10);
  const parsed = dateOnlySchema.safeParse(dateOnly);
  if (!parsed.success) return '—';
  const [year, month, day] = dateOnly.split('-');
  return `${day}/${month}/${year}`;
}
export function formatINR(value: number, language: Language = 'en'): string {
  return new Intl.NumberFormat(language === 'hi' ? 'hi-IN' : 'en-IN', {
    style: 'currency', currency: 'INR', maximumFractionDigits: 2,
  }).format(value);
}
