import { DOC_TYPES, EXPIRING_DOC_TYPES, vehicleDisplayLast4, vehicleMatchIdentity, type DocType, type ExtractionOutput, type FamilyMember, type ItemStatus } from '@caredesk/shared';

export type CoverageStatus = 'active' | 'expired' | 'review' | 'missing';
export interface OverviewDocument {
  id: string;
  title: string;
  externalLink: string;
  sourceType: 'drive' | 'gmail';
  status: ItemStatus;
  fields: ExtractionOutput;
  memberId: string | null;
  coveredMemberIds: string[];
  current: boolean;
}

export function indiaDate(now = new Date()): string {
  const parts = new Intl.DateTimeFormat('en', {
    timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(now);
  const part = (type: string) => parts.find((entry) => entry.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')}`;
}

export function documentCoverage(doc: OverviewDocument, today: string): Exclude<CoverageStatus, 'missing'> {
  const { fields } = doc;
  const start = fields.coverage_start_date ?? fields.issue_date;
  if (!doc.current || doc.status !== 'done' || fields.confidence < 0.7
    || (EXPIRING_DOC_TYPES.includes(fields.doc_type) && !fields.expiry_date)
    || (start && start > today)) return 'review';
  return fields.expiry_date && fields.expiry_date < today ? 'expired' : 'active';
}

function coverage(docs: OverviewDocument[], today: string, incomplete = false): CoverageStatus {
  const statuses = docs.map((doc) => documentCoverage(doc, today));
  if (statuses.includes('active')) return 'active';
  if (incomplete) return 'review';
  if (statuses.includes('review')) return 'review';
  if (statuses.includes('expired')) return 'expired';
  return 'missing';
}

function ageAtLeast40(dateOfBirth: string | null, today: string): boolean {
  if (!dateOfBirth) return false;
  const anniversary = `${Number(dateOfBirth.slice(0, 4)) + 40}${dateOfBirth.slice(4)}`;
  return anniversary <= today;
}

function vehicleGroupStatus(values: CoverageStatus[]): CoverageStatus {
  // A policy for one registration never hides a gap for another family vehicle.
  if (values.includes('missing')) return 'missing';
  if (values.includes('expired')) return 'expired';
  if (values.includes('review')) return 'review';
  return 'active';
}

export function buildFamilyOverview(member: FamilyMember, input: OverviewDocument[], today = indiaDate(), incomplete = false) {
  const docs = input.filter((doc) => doc.memberId === member.id || doc.coveredMemberIds.includes(member.id))
    .sort((left, right) => left.id.localeCompare(right.id));
  const vehicles = new Map<string, string>();
  for (const doc of docs) {
    if (doc.fields.doc_type !== 'rc' || !doc.current || doc.status !== 'done' || doc.fields.confidence < 0.7) continue;
    const identity = vehicleMatchIdentity(doc.fields);
    const last4 = vehicleDisplayLast4(doc.fields.vehicle_reg);
    if (identity && last4) vehicles.set(identity, last4);
  }
  const vehicleCoverage = [...vehicles.entries()].sort(([left], [right]) => left.localeCompare(right)).map(([identity, vehicleReg]) => ({
    vehicleReg,
    motorInsurance: coverage(docs.filter((doc) => doc.fields.doc_type === 'motor_insurance' && vehicleMatchIdentity(doc.fields) === identity), today, incomplete),
    puc: coverage(docs.filter((doc) => doc.fields.doc_type === 'puc' && vehicleMatchIdentity(doc.fields) === identity), today, incomplete),
  }));
  return {
    member, asOf: today, vehicleCoverage, coverageComplete: !incomplete,
    coverageNote: incomplete ? 'Some connected records still need processing or review. Missing coverage has not been established.' : null,
    groups: DOC_TYPES.map((docType: DocType) => {
      const group = docs.filter((doc) => doc.fields.doc_type === docType);
      const required = docType === 'health_insurance' ? ageAtLeast40(member.dateOfBirth, today)
        : (docType === 'motor_insurance' || docType === 'puc') && vehicles.size > 0;
      let coverageStatus = coverage(group, today, incomplete);
      if (vehicleCoverage.length && docType === 'motor_insurance') coverageStatus = vehicleGroupStatus(vehicleCoverage.map((vehicle) => vehicle.motorInsurance));
      if (vehicleCoverage.length && docType === 'puc') coverageStatus = vehicleGroupStatus(vehicleCoverage.map((vehicle) => vehicle.puc));
      return {
        docType, required, coverageStatus,
        documents: group.map((doc) => ({
          id: doc.id, title: doc.title, externalLink: doc.externalLink, sourceType: doc.sourceType,
          status: doc.status, current: doc.current, coverageStatus: documentCoverage(doc, today),
          memberId: doc.memberId, coveredMemberIds: doc.coveredMemberIds,
          expiryDate: doc.fields.expiry_date, issueDate: doc.fields.issue_date,
          coverageStartDate: doc.fields.coverage_start_date ?? null,
          summary: doc.fields.summary, confidence: doc.fields.confidence,
        })),
      };
    }),
  };
}
