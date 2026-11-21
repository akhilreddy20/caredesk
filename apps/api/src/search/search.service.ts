import { BadRequestException, Inject, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { QueryResultRow } from 'pg';
import { DatabaseService } from '../common/database.service';
import { EmbeddingService, pgVector } from '../common/embedding.service';
import { maskSensitiveText, redactSensitiveText } from '../common/privacy';
import { JsonLlmService, InvalidLlmOutputError } from '../extraction/json-llm.service';
import { SEARCH_SYSTEM_PROMPT } from './search.prompt';
import { askQuerySchema, groundedAnswerSchema, type AskResponse, type ChunkOrigin, type GroundedAnswer, type RetrievalMode } from './search.schema';

interface RetrievedChunk extends QueryResultRow {
  chunk_id: string;
  item_id: string;
  title: string;
  external_link: string;
  content: string;
  origin: ChunkOrigin;
  score: number | string;
}

// Both retrieval paths scope each row through its item and extraction owner and
// exclude stale revisions. Source edits are not searchable until processing ends.
const ELIGIBLE = `SELECT c.id AS chunk_id,c.item_id,c.content,c.origin,c.embedding,c.embedding_model,c.search_vector,
  i.title,i.external_link FROM chunks c
  JOIN items i ON i.id=c.item_id
  JOIN extractions e ON e.item_id=i.id AND e.user_id=i.user_id
  WHERE i.user_id=$1 AND e.user_id=$1 AND i.in_scope=true
    AND i.processed_version=i.content_version AND i.status IN('done','needs_review')`;

export const HYBRID_SEARCH_SQL = `WITH eligible AS NOT MATERIALIZED (${ELIGIBLE}),
 lexical AS (
   SELECT chunk_id,row_number() OVER(ORDER BY ts_rank_cd(search_vector,websearch_to_tsquery('simple',$2)) DESC,chunk_id) AS rank
   FROM eligible WHERE search_vector@@websearch_to_tsquery('simple',$2)
   ORDER BY ts_rank_cd(search_vector,websearch_to_tsquery('simple',$2)) DESC,chunk_id LIMIT 20
 ), semantic_candidates AS MATERIALIZED (
   SELECT chunk_id,embedding <=> $3::vector AS distance
   FROM eligible WHERE embedding IS NOT NULL AND embedding_model=$4
   ORDER BY embedding <=> $3::vector LIMIT 20
 ), semantic AS (
   SELECT chunk_id,row_number() OVER(ORDER BY distance,chunk_id) AS rank
   FROM semantic_candidates WHERE 1-distance >= $5
 ), fused AS (
   SELECT chunk_id,SUM(1.0/(60+rank)) AS score FROM (
     SELECT chunk_id,rank FROM lexical UNION ALL SELECT chunk_id,rank FROM semantic
   ) ranks GROUP BY chunk_id
 ) SELECT e.chunk_id,e.item_id,e.title,e.external_link,e.content,e.origin,f.score
 FROM fused f JOIN eligible e ON e.chunk_id=f.chunk_id ORDER BY f.score DESC,e.chunk_id LIMIT 8`;

export const LEXICAL_SEARCH_SQL = `WITH eligible AS NOT MATERIALIZED (${ELIGIBLE})
 SELECT chunk_id,item_id,title,external_link,content,origin,
   ts_rank_cd(search_vector,websearch_to_tsquery('simple',$2)) AS score
 FROM eligible WHERE search_vector@@websearch_to_tsquery('simple',$2)
 ORDER BY score DESC,chunk_id LIMIT 8`;

/** Every returned answer character belongs to an exact retrieved source quote. */
export function isGroundedAnswer(answer: GroundedAnswer, chunks: RetrievedChunk[]): boolean {
  if (!answer.found || !answer.citations.length) return false;
  const byId = new Map(chunks.map((chunk) => [chunk.chunk_id, chunk]));
  const duplicateKeys = new Set<string>();
  for (const citation of answer.citations) {
    const chunk = byId.get(citation.chunkId);
    if (!chunk || !chunk.content.includes(citation.quote)) return false;
    const key = `${citation.chunkId}:${citation.quote}`;
    if (duplicateKeys.has(key)) return false;
    duplicateKeys.add(key);
  }
  return answer.answer.trim() === answer.citations.map((citation) => citation.quote).join('\n');
}

@Injectable()
export class SearchService {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(EmbeddingService) private readonly embeddings: EmbeddingService,
    @Inject(JsonLlmService) private readonly llm: JsonLlmService,
    @Inject(ConfigService) private readonly config: ConfigService,
  ) {}

  async ask(userId: string, question: string): Promise<AskResponse> {
    const parsed = askQuerySchema.safeParse({ q: question });
    if (!parsed.success) throw new BadRequestException('Question must contain 1 to 2000 characters.');
    const query = redactSensitiveText(parsed.data.q).slice(0, 2000);
    let mode: RetrievalMode = 'hybrid';
    let vector: number[] | undefined;
    try { [vector] = await this.embeddings.embed([query], 'query'); }
    catch { mode = 'lexical'; }
    // An empty or malformed provider response must not produce a fabricated vector.
    if (!vector) mode = 'lexical';
    const result = mode === 'hybrid' && vector
      ? await this.db.query<RetrievedChunk>(HYBRID_SEARCH_SQL, [userId, query, pgVector(vector), this.embeddings.model, this.config.get<number>('SEARCH_MIN_SIMILARITY', 0.35)])
      : await this.db.query<RetrievedChunk>(LEXICAL_SEARCH_SQL, [userId, query]);
    const chunks = result.rows.map((chunk) => ({ ...chunk, title: maskSensitiveText(chunk.title), content: redactSensitiveText(chunk.content).slice(0, 2000) }));
    const base = { retrievalMode: mode, ...(mode === 'lexical' ? { degradedReason: 'embedding_unavailable' as const } : {}) };
    const notFound: AskResponse = { answer: "I couldn't find that", sources: [], ...base };
    if (!chunks.length) return notFound;
    let answer: GroundedAnswer;
    try {
      answer = await this.llm.generate({
        system: SEARCH_SYSTEM_PROMPT,
        text: JSON.stringify({ question: query, excerpts: chunks.map((chunk) => ({ chunkId: chunk.chunk_id, origin: chunk.origin, title: chunk.title, content: chunk.content })) }),
        schema: groundedAnswerSchema,
        maxTokens: 2500,
      });
    } catch (error) {
      if (error instanceof InvalidLlmOutputError) return notFound;
      throw new ServiceUnavailableException('The answer service is unavailable. Your document sources are unchanged; try again later.');
    }
    if (!isGroundedAnswer(answer, chunks)) return notFound;
    const byId = new Map(chunks.map((chunk) => [chunk.chunk_id, chunk]));
    return {
      answer: answer.answer.trim(), ...base,
      sources: answer.citations.map((citation) => {
        const chunk = byId.get(citation.chunkId)!;
        return { itemId: chunk.item_id, chunkId: chunk.chunk_id, title: chunk.title, externalLink: chunk.external_link, quote: citation.quote, origin: chunk.origin };
      }),
    };
  }
}
