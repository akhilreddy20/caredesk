import { describe, expect, it } from 'vitest';
import type { ExtractionOutput, FamilyMember } from '@caredesk/shared';
import { buildFamilyOverview, documentCoverage, indiaDate, type OverviewDocument } from './coverage';

const mom: FamilyMember = {
  id: 'mom', userId: 'household', name: 'Sunita Kumar', relation: 'mother',
  dateOfBirth: '1970-11-21', aliases: [], createdAt: '2026-01-01T00:00:00Z',
};
function document(fields: Partial<ExtractionOutput> = {}, options: Partial<OverviewDocument> = {}): OverviewDocument {
  return {
    id: 'policy', title: 'Policy', externalLink: 'https://drive.google.com/file/d/policy/view', sourceType: 'drive',
    status: 'done', memberId: 'mom', coveredMemberIds: [], current: true,
    fields: {
      doc_type: 'health_insurance', person_name: 'Sunita Kumar', provider: 'Star Health', reference_last4: '1234',
      amount: { value: 18000, currency: 'INR' }, issue_date: '2025-12-15', expiry_date: '2026-12-14',
      due_date: null, covered_persons: [], vehicle_reg: null, summary: 'Health insurance policy.', confidence: 0.98, evidence: [],
      ...fields,
    }, ...options,
  };
}

describe('family coverage overview', () => {
  it('uses the Indian calendar date around the UTC day boundary', () => {
    expect(indiaDate(new Date('2026-11-20T20:00:00Z'))).toBe('2026-11-21');
    expect(indiaDate(new Date('2026-11-20T18:29:00Z'))).toBe('2026-11-20');
  });

  it('counts coverage from another member’s family floater', () => {
    const overview = buildFamilyOverview(mom, [document({}, { memberId: 'dad', coveredMemberIds: ['dad', 'mom'] })], '2026-11-21');
    expect(overview.groups.find((group) => group.docType === 'health_insurance')).toMatchObject({
      coverageStatus: 'active', required: true, documents: [expect.objectContaining({ id: 'policy' })],
    });
  });

  it('does not count another person’s individual policy', () => {
    const overview = buildFamilyOverview(mom, [document({}, { memberId: 'dad' })], '2026-11-21');
    expect(overview.groups.find((group) => group.docType === 'health_insurance')).toMatchObject({
      coverageStatus: 'missing', required: true, documents: [],
    });
  });

  it('marks missing health coverage as required starting at age forty', () => {
    expect(buildFamilyOverview({ ...mom, dateOfBirth: '1986-11-21' }, [], '2026-11-21').groups[0]?.required).toBe(true);
    expect(buildFamilyOverview({ ...mom, dateOfBirth: '1986-11-22' }, [], '2026-11-21').groups[0]?.required).toBe(false);
    expect(buildFamilyOverview({ ...mom, dateOfBirth: null }, [], '2026-11-21').groups[0]?.required).toBe(false);
  });

  it('treats the expiry day as active and only earlier dates as expired', () => {
    expect(documentCoverage(document({ expiry_date: '2026-11-21' }), '2026-11-21')).toBe('active');
    expect(documentCoverage(document({ expiry_date: '2026-11-20' }), '2026-11-21')).toBe('expired');
  });

  it('uses explicit coverage start rather than issuance to determine whether cover has begun', () => {
    const future = document({ issue_date: '2026-11-15', coverage_start_date: '2027-01-01', expiry_date: '2027-12-31' });
    expect(documentCoverage(future, '2026-11-21')).toBe('review');
    expect(documentCoverage(future, '2027-01-01')).toBe('active');
    expect(documentCoverage(document({ issue_date: '2026-12-01', coverage_start_date: '2026-11-01' }), '2026-11-21')).toBe('active');
  });

  it('requires review for absent expiry, uncertain scans, and obsolete source revisions', () => {
    for (const doc of [document({ expiry_date: null }), document({ confidence: 0.69 }),
      document({}, { current: false }), document({}, { status: 'needs_review' }),
      document({}, { status: 'failed' }), document({ issue_date: '2026-11-22' })]) {
      expect(documentCoverage(doc, '2026-11-21')).toBe('review');
    }
  });

  it('lets a current policy supersede an expired one in the same document group', () => {
    const overview = buildFamilyOverview(mom, [document({ expiry_date: '2025-11-21' }, { id: 'old' }), document()], '2026-11-21');
    expect(overview.groups.find((group) => group.docType === 'health_insurance')?.coverageStatus).toBe('active');
  });

  it('shows a gap for each uncovered vehicle even when another vehicle is insured', () => {
    const overview = buildFamilyOverview(mom, [
      document({ doc_type: 'rc', vehicle_reg: 'KA 01 AB 1234' }, { id: 'rc-a' }),
      document({ doc_type: 'rc', vehicle_reg: 'KA02CD5678' }, { id: 'rc-b' }),
      document({ doc_type: 'motor_insurance', vehicle_reg: 'KA01AB1234' }, { id: 'motor-a' }),
      document({ doc_type: 'puc', vehicle_reg: 'KA 01 AB 1234' }, { id: 'puc-a' }),
    ], '2026-11-21');
    expect(overview.vehicleCoverage).toEqual([
      { vehicleReg: '1234', motorInsurance: 'active', puc: 'active' },
      { vehicleReg: '5678', motorInsurance: 'missing', puc: 'missing' },
    ]);
    expect(overview.groups.find((group) => group.docType === 'motor_insurance')).toMatchObject({ required: true, coverageStatus: 'missing' });
    expect(overview.groups.find((group) => group.docType === 'puc')).toMatchObject({ required: true, coverageStatus: 'missing' });
  });

  it('does not combine coverage for two private vehicle keys with the same visible suffix', () => {
    const first = { vehicle_reg: '1234', vehicle_match_key: 'a'.repeat(64) };
    const second = { vehicle_reg: '1234', vehicle_match_key: 'b'.repeat(64) };
    const overview = buildFamilyOverview(mom, [
      document({ ...first, doc_type: 'rc' }, { id: 'rc-a' }),
      document({ ...second, doc_type: 'rc' }, { id: 'rc-b' }),
      document({ ...first, doc_type: 'motor_insurance' }, { id: 'motor-a' }),
      document({ ...first, doc_type: 'puc' }, { id: 'puc-a' }),
    ], '2026-11-21');
    expect(overview.vehicleCoverage).toEqual([
      { vehicleReg: '1234', motorInsurance: 'active', puc: 'active' },
      { vehicleReg: '1234', motorInsurance: 'missing', puc: 'missing' },
    ]);
    expect(overview.groups.find((group) => group.docType === 'motor_insurance')?.coverageStatus).toBe('missing');
    expect(JSON.stringify(overview)).not.toContain(first.vehicle_match_key);
    expect(JSON.stringify(overview)).not.toContain(second.vehicle_match_key);
  });

  it('does not infer vehicle identity from an unkeyed suffix', () => {
    const overview = buildFamilyOverview(mom, [document({ doc_type: 'rc', vehicle_reg: '1234' })], '2026-11-21');
    expect(overview.vehicleCoverage).toEqual([]);
    expect(overview.groups.find((group) => group.docType === 'motor_insurance')?.required).toBe(false);
  });

  it('marks unresolved inventory as review instead of claiming missing or expired coverage', () => {
    const incomplete = buildFamilyOverview(mom, [document({ expiry_date: '2025-11-21' })], '2026-11-21', true);
    expect(incomplete).toMatchObject({ coverageComplete: false, coverageNote: expect.stringContaining('review') });
    expect(incomplete.groups.find((group) => group.docType === 'health_insurance')?.coverageStatus).toBe('review');
    const active = buildFamilyOverview(mom, [document()], '2026-11-21', true);
    expect(active.groups.find((group) => group.docType === 'health_insurance')?.coverageStatus).toBe('active');
    const empty = buildFamilyOverview(mom, [], '2026-11-21', true);
    expect(empty.groups.find((group) => group.docType === 'health_insurance')?.coverageStatus).toBe('review');
  });

  it('defers absent vehicle coverage when an unreadable connected item might contain it', () => {
    const overview = buildFamilyOverview(mom, [document({ doc_type: 'rc', vehicle_reg: 'KA01AB1234' })], '2026-11-21', true);
    expect(overview.vehicleCoverage).toEqual([{ vehicleReg: '1234', motorInsurance: 'review', puc: 'review' }]);
  });

  it('does not declare required vehicle coverage from an uncertain RC extraction', () => {
    const overview = buildFamilyOverview(mom, [document({ doc_type: 'rc', vehicle_reg: 'KA01AB1234' }, { status: 'needs_review' })], '2026-11-21');
    expect(overview.vehicleCoverage).toEqual([]);
    expect(overview.groups.find((group) => group.docType === 'motor_insurance')?.required).toBe(false);
  });
});
