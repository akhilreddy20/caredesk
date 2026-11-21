import { describe, expect, it } from 'vitest';
import { normalizeVehicleRegistration, vehicleDisplayLast4, vehicleMatchIdentity } from '@caredesk/shared';
import { renderDraft } from '../drafts/draft-templates';

describe('private vehicle identities', () => {
  it('normalizes complete state and Bharat registrations, including Hindi digits', () => {
    expect(normalizeVehicleRegistration('ka ०१ ab १२३४')).toBe('KA01AB1234');
    expect(normalizeVehicleRegistration('22-BH-1234-AA')).toBe('22BH1234AA');
    expect(normalizeVehicleRegistration('1234')).toBeNull();
  });
  it('never matches suffix-only records or mistakes a malformed key for an identity', () => {
    expect(vehicleMatchIdentity({ vehicle_reg: '1234' })).toBeNull();
    expect(vehicleMatchIdentity({ vehicle_reg: '1234', vehicle_match_key: 'made-up' })).toBeNull();
    expect(vehicleMatchIdentity({ vehicle_reg: '1234', vehicle_match_key: 'a'.repeat(64) })).toBe(`key:${'a'.repeat(64)}`);
  });
  it('keeps colliding suffixes distinct and shows only their last four', () => {
    expect(vehicleMatchIdentity({ vehicle_reg: 'KA01AB1234' })).not.toBe(vehicleMatchIdentity({ vehicle_reg: 'MH02CD1234' }));
    expect(vehicleDisplayLast4('KA01AB1234')).toBe('1234');
    expect(vehicleDisplayLast4('22BH1234AA')).toBe('34AA');
  });
  it('keeps full registrations out of both draft languages and their literal-value metadata', () => {
    for (const language of ['en', 'hi'] as const) {
      const draft = renderDraft({ facts: { docType: 'motor_insurance', holder: null, provider: null,
        providerContact: null, policyLast4: null, expiryDate: null, dueDate: null,
        lastPremium: null, paymentAmount: null, vehicleLast4: 'KA01AB1234' },
        sources: [], fieldSources: {}, warnings: [] }, 'checklist', language);
      expect(JSON.stringify(draft)).not.toContain('KA01AB1234');
      expect(draft.text).toContain('1234');
    }
  });
});
