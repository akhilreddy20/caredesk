import { createHash } from 'node:crypto';
import type { SourceType } from '@caredesk/shared';

export interface InventoryRecord {
  externalId: string;
  title: string;
  mimeType: string;
  externalLink: string;
  modifiedAt: string | null;
  /** Google's monotonic Drive revision; absent in historical/synthetic inventories. */
  sourceVersion?: string;
  /** Drive's binary-content checksum, never original bytes. */
  contentChecksum?: string;
}

/** Shared by inventory and transient readers so approval versions bind the fetched source. */
export function contentVersion(sourceType: SourceType, record: InventoryRecord): string {
  const parts: unknown[] = [sourceType, record.externalId, record.modifiedAt, record.title, record.mimeType];
  // Preserve the historical digest when revision metadata is absent. Newly listed real
  // Drive files include version, preventing a restored modifiedTime from reusing consent.
  if (sourceType === 'drive' && (record.sourceVersion !== undefined || record.contentChecksum !== undefined)) {
    parts.push({ version: record.sourceVersion ?? null, md5Checksum: record.contentChecksum?.toLowerCase() ?? null });
  }
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}
