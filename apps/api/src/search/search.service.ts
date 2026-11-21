import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import type { QueryResultRow } from 'pg';
import { DatabaseService } from '../common/database.service';
import { maskSensitiveText, redactSensitiveText } from '../common/privacy';
import { askQuerySchema, type AskResponse, type ChunkOrigin } from './search.schema';

interface RetrievedChunk extends QueryResultRow {
  chunk_id: string;
  item_id: string;
  title: string;
  external_link: string;
  content: string;
  origin: ChunkOrigin;
  score: number | string;
}

// Every result is scoped to the authenticated owner and the current source
// revision. Text search runs inside Postgres; nothing is sent to a model service.
const ELIGIBLE = `SELECT c.id AS chunk_id,c.item_id,c.content,c.origin,c.search_vector,
  i.title,i.external_link FROM chunks c
  JOIN items i ON i.id=c.item_id
  JOIN extractions e ON e.item_id=i.id AND e.user_id=i.user_id
  WHERE i.user_id=$1 AND e.user_id=$1 AND i.in_scope=true
    AND i.processed_version=i.content_version AND i.status='done'`;

export const LEXICAL_SEARCH_SQL = `WITH eligible AS NOT MATERIALIZED (${ELIGIBLE})
 SELECT chunk_id,item_id,title,external_link,content,origin,
   ts_rank_cd(search_vector,websearch_to_tsquery('simple',$2)) AS score
 FROM eligible WHERE search_vector@@websearch_to_tsquery('simple',$2)
 ORDER BY score DESC,chunk_id LIMIT 8`;

/** A bounded literal window, never a generated answer or a paraphrase. */
export function literalExcerpt(content: string, query: string, maxLength = 500): string {
  if (content.length <= maxLength) return content.trim();
  const lower = content.toLocaleLowerCase('en-IN');
  const terms = query.toLocaleLowerCase('en-IN').match(/[\p{L}\p{N}_]+/gu) ?? [];
  const positions = terms.filter((term) => term.length > 1 && term !== 'or').map((term) => lower.indexOf(term)).filter((position) => position >= 0);
  const first = positions.length ? Math.min(...positions) : 0;
  let start = Math.max(0, first - 100);
  if (start) {
    const boundary = content.indexOf(' ', start);
    if (boundary >= 0 && boundary < first) start = boundary + 1;
  }
  return content.slice(start, start + maxLength).trim();
}

@Injectable()
export class SearchService {
  constructor(@Inject(DatabaseService) private readonly db: DatabaseService) {}

  async ask(userId: string, question: string): Promise<AskResponse> {
    const parsed = askQuerySchema.safeParse({ q: question });
    if (!parsed.success) throw new BadRequestException('Search must contain 1 to 2000 characters.');
    const query = redactSensitiveText(parsed.data.q).slice(0, 2000);
    const result = await this.db.query<RetrievedChunk>(LEXICAL_SEARCH_SQL, [userId, query]);
    const seen = new Set<string>();
    const sources = result.rows.flatMap((chunk) => {
      if (seen.has(chunk.chunk_id)) return [];
      seen.add(chunk.chunk_id);
      const quote = literalExcerpt(redactSensitiveText(chunk.content), query);
      return quote ? [{ itemId: chunk.item_id, chunkId: chunk.chunk_id, title: maskSensitiveText(chunk.title),
        externalLink: chunk.external_link, quote, origin: chunk.origin }] : [];
    }).slice(0, 5);
    return {
      answer: sources.length ? sources.map((source) => source.quote).join('\n\n') : "I couldn't find that",
      sources, retrievalMode: 'lexical', answerMode: 'excerpts',
    };
  }
}
