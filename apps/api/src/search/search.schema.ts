import { z } from 'zod';

export const askQuerySchema = z.object({ q: z.string().trim().min(1).max(2000) }).strict();
export type RetrievalMode = 'lexical';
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
  answerMode: 'excerpts';
}
