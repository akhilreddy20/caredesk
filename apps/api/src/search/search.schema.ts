import { z } from 'zod';

export const askQuerySchema = z.object({ q: z.string().trim().min(1).max(2000) }).strict();
export const groundedAnswerSchema = z.object({
  found: z.boolean(),
  answer: z.string().max(3000),
  citations: z.array(z.object({ chunkId: z.string().uuid(), quote: z.string().min(8).max(500) }).strict()).max(5),
}).strict();
export type GroundedAnswer = z.infer<typeof groundedAnswerSchema>;
export type RetrievalMode = 'hybrid' | 'lexical';
export type ChunkOrigin = 'source' | 'extraction' | 'correction';
export interface AnswerSource {
  itemId: string;
  chunkId: string;
  title: string;
  externalLink: string;
  quote: string;
  origin: ChunkOrigin;
}
export interface AskResponse {
  answer: string;
  sources: AnswerSource[];
  retrievalMode: RetrievalMode;
  degradedReason?: 'embedding_unavailable';
}
