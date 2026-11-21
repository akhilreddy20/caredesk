import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import type { FamilyMember } from '@caredesk/shared';
import { AssignmentService, matchPerson, normalizePersonName } from '../family/assignment.service';

const member = (id: string, name: string, aliases: string[] = []): FamilyMember => ({
  id, userId: 'household', name, aliases, relation: 'other', dateOfBirth: null, createdAt: '2026-01-01T00:00:00.000Z',
});
const dad = member('dad', 'Ramesh Kumar', ['Ramesh K.', 'K Ramesh', 'रमेश']);
const mom = member('mom', 'Sunita Kumar', ['सुनीता']);

describe('household person assignment', () => {
  it.each(['Ramesh Kumar', 'Ramesh K.', 'K Ramesh', 'रमेश', 'श्री रमेश'])('recognizes an explicit alias: %s', (name) => {
    expect(matchPerson(name, [dad, mom])).toMatchObject({ memberId: 'dad', ambiguous: false });
  });

  it('preserves Hindi combining marks during punctuation and honorific normalization', () => {
    expect(normalizePersonName('  श्रीमती सुनीता  ')).toBe('सुनीता');
    expect(matchPerson('Mrs. SUNITA KUMAR', [dad, mom]).memberId).toBe('mom');
  });

  it('matches token order and supported initials even without explicit aliases', () => {
    const family = [member('dad', 'Ramesh Kumar'), member('mom', 'Sunita Kumar')];
    expect(matchPerson('Kumar Ramesh', family).memberId).toBe('dad');
    expect(matchPerson('K Ramesh', family).memberId).toBe('dad');
    expect(matchPerson('Ramesh K.', family).memberId).toBe('dad');
  });

  it('handles conservative spelling variation in a full name', () => {
    expect(matchPerson('Ramesh Kumaar', [dad, mom]).memberId).toBe('dad');
  });

  it('recognizes a Hindi full name against its English spelling', () => {
    expect(matchPerson('रमेश कुमार', [member('dad', 'Ramesh Kumar'), mom]).memberId).toBe('dad');
    expect(matchPerson('सुनीता कुमार', [dad, member('mom', 'Sunita Kumar')]).memberId).toBe('mom');
  });

  it('does not assign an unknown first name, initials alone, or a surname mismatch', () => {
    const family = [member('dad', 'Ramesh Kumar'), mom];
    for (const name of ['Ramesh', 'R K', 'Ramesh Verma', 'Unknown Person', null]) {
      expect(matchPerson(name, family).memberId).toBeNull();
    }
  });

  it('keeps ambiguous household aliases unassigned', () => {
    const sibling = member('uncle', 'Rajesh Kumar', ['R Kumar']);
    expect(matchPerson('R Kumar', [member('dad', 'Ramesh Kumar', ['R Kumar']), sibling]))
      .toMatchObject({ memberId: null, ambiguous: true });
    expect(matchPerson('R. Kumar', [member('dad', 'Ramesh Kumar'), member('uncle', 'Rajesh Kumar')]))
      .toMatchObject({ memberId: null, ambiguous: true });
  });

  it('does not use vowel-insensitive phonetics between two Latin first names', () => {
    expect(matchPerson('Romesh', [member('dad', 'Ramesh')]).memberId).toBeNull();
  });

  it('honors a stricter configured threshold', () => {
    expect(matchPerson('Ramesh K', [member('dad', 'Ramesh Kumar')], { threshold: 0.95 }).memberId).toBeNull();
  });

  it('assigns floater members independently and flags unsupported names', () => {
    const result = new AssignmentService().assign('Ramesh Kumar', ['रमेश', 'Sunita Kumar', 'Sunita Kumar', 'Someone Else'], [dad, mom]);
    expect(result.memberId).toBe('dad');
    expect(result.coveredMemberIds).toEqual(['dad', 'mom']);
    expect(result.reviewReasons).toEqual(['covered_person_unassigned']);
  });

  it('flags a missing primary person while keeping supported covered people', () => {
    expect(new AssignmentService().assign(null, ['सुनीता'], [dad, mom])).toMatchObject({
      memberId: null, coveredMemberIds: ['mom'], reviewReasons: ['person_unassigned'],
    });
  });
});
