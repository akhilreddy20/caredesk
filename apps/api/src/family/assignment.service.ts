import { Inject, Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { FamilyMember } from '@caredesk/shared';
import { transliterate } from 'transliteration';

export interface PersonMatch {
  memberId: string | null;
  score: number;
  reason: string;
  ambiguous: boolean;
}
export interface AssignmentResult {
  memberId: string | null;
  score: number;
  reason: string;
  coveredMemberIds: string[];
  reviewReasons: string[];
}
export interface PersonMatchOptions { threshold?: number; ambiguityMargin?: number }

const TITLES = new Set(['mr', 'mrs', 'ms', 'miss', 'dr', 'shri', 'sri', 'smt', 'shrimati', 'shriman', 'श्री', 'श्रीमती', 'डॉ']);
const DEVANAGARI = /[\u0900-\u097f]/u;

function words(value: string): string[] {
  return value.normalize('NFKC').toLocaleLowerCase('en')
    .replace(/[\u200b-\u200d\ufeff]/gu, '')
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    .trim().split(/\s+/u).filter((part) => part && !TITLES.has(part));
}

/** Honorific/punctuation normalization preserves Hindi combining marks. */
export function normalizePersonName(value: string): string {
  return words(value).join(' ');
}

function latinWords(value: string): string[] {
  return words(transliterate(normalizePersonName(value)))
    .map((part) => part.normalize('NFKD').replace(/\p{M}/gu, ''));
}

function editSimilarity(left: string, right: string): number {
  if (left === right) return 1;
  if (!left.length || !right.length) return 0;
  let previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let row = 1; row <= left.length; row += 1) {
    const current: number[] = [row];
    for (let column = 1; column <= right.length; column += 1) {
      current[column] = Math.min(
        (current[column - 1] ?? 0) + 1,
        (previous[column] ?? 0) + 1,
        (previous[column - 1] ?? 0) + (left[row - 1] === right[column - 1] ? 0 : 1),
      );
    }
    previous = current;
  }
  return 1 - (previous[right.length] ?? right.length) / Math.max(left.length, right.length);
}

function consonants(value: string): string {
  return value.replace(/([a-z])\1+/g, '$1').replace(/[aeiou]/g, '');
}

function pairScore(left: string, right: string, crossScript: boolean): number {
  if (left === right) return 1;
  if ((left.length === 1 || right.length === 1) && left[0] === right[0]) return 0.9;
  if (crossScript) {
    const a = consonants(left);
    const b = consonants(right);
    if (a.length >= 3 && a === b) return 0.94;
  }
  return editSimilarity(left, right);
}

function nameScore(input: string, candidate: string): number {
  if (normalizePersonName(input) === normalizePersonName(candidate)) return 1;
  const left = latinWords(input);
  const right = latinWords(candidate);
  if (!left.length || !right.length) return 0;
  if (left.join(' ') === right.join(' ')) return 0.99;
  if ([...left].sort().join(' ') === [...right].sort().join(' ')) return 0.98;
  // A matching first name alone is not enough evidence for a longer full name.
  if (left.length !== right.length) return 0;
  const crossScript = DEVANAGARI.test(input) || DEVANAGARI.test(candidate);
  if (left.length === 1) {
    const score = pairScore(left[0]!, right[0]!, crossScript);
    return crossScript && score >= 0.94 ? score : Math.min(0.81, score);
  }
  const remaining = new Set(right.map((_part, index) => index));
  const scores: number[] = [];
  let exactFullWord = false;
  for (const token of left) {
    let bestIndex: number | undefined;
    let bestScore = -1;
    for (const index of remaining) {
      const score = pairScore(token, right[index]!, crossScript);
      if (score > bestScore) { bestScore = score; bestIndex = index; }
    }
    if (bestIndex === undefined || bestScore < 0.78) return 0;
    if (token.length > 1 && token === right[bestIndex]) exactFullWord = true;
    remaining.delete(bestIndex);
    scores.push(bestScore);
  }
  // Initial-only or unrelated fuzzy matches never establish a person by themselves.
  if (!exactFullWord && !(crossScript && scores.every((score) => score >= 0.94))) return 0;
  return scores.reduce((sum, score) => sum + score, 0) / scores.length * 0.97;
}

/** Returns an unassigned result for low confidence or near-tied household names. */
export function matchPerson(
  personName: string | null,
  members: FamilyMember[],
  options: PersonMatchOptions = {},
): PersonMatch {
  if (!personName || !normalizePersonName(personName)) {
    return { memberId: null, score: 0, reason: 'The document has no supported person name.', ambiguous: false };
  }
  const threshold = options.threshold ?? 0.82;
  const margin = options.ambiguityMargin ?? 0.06;
  const ranked = members.map((member) => ({
    id: member.id,
    score: Math.max(0, ...[member.name, ...member.aliases].filter(Boolean).map((alias) => nameScore(personName, alias))),
  })).sort((left, right) => right.score - left.score || left.id.localeCompare(right.id));
  const first = ranked[0];
  if (!first || first.score < threshold) {
    return { memberId: null, score: first?.score ?? 0, reason: 'No family name or alias matches with sufficient confidence.', ambiguous: false };
  }
  const second = ranked[1];
  if (second && second.score >= threshold && first.score - second.score < margin) {
    return { memberId: null, score: first.score, reason: 'More than one family member has a plausible name match.', ambiguous: true };
  }
  return {
    memberId: first.id,
    score: Math.round(first.score * 10000) / 10000,
    reason: first.score === 1 ? 'Exact family name or alias match.' : 'Normalized name, initials, or transliteration match.',
    ambiguous: false,
  };
}

@Injectable()
export class AssignmentService {
  constructor(@Optional() @Inject(ConfigService) private readonly config?: ConfigService) {}

  assign(personName: string | null, coveredPersons: string[], members: FamilyMember[]): AssignmentResult {
    const options: PersonMatchOptions = {
      threshold: this.config?.get<number>('PERSON_MATCH_THRESHOLD', 0.82),
      ambiguityMargin: this.config?.get<number>('PERSON_MATCH_MARGIN', 0.06),
    };
    const match = matchPerson(personName, members, options);
    const coveredMemberIds = new Set<string>();
    const reviewReasons = new Set<string>();
    if (!match.memberId) reviewReasons.add(match.ambiguous ? 'person_ambiguous' : 'person_unassigned');
    for (const person of coveredPersons) {
      const covered = matchPerson(person, members, options);
      if (covered.memberId) coveredMemberIds.add(covered.memberId);
      else reviewReasons.add(covered.ambiguous ? 'covered_person_ambiguous' : 'covered_person_unassigned');
    }
    return { ...match, coveredMemberIds: [...coveredMemberIds].sort(), reviewReasons: [...reviewReasons] };
  }
}
