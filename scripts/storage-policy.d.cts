export interface StorageTarget {
  hostname: string;
  port: number;
  location: 'loopback' | 'supabase' | 'rds' | 'private-docker';
  tls: boolean;
}
export function databaseTarget(value: string, sslMode?: 'verify-full' | 'disable'): StorageTarget;
export function redisTarget(value: string): StorageTarget;
export function normalizeSocketHost(host: unknown): string;
