import { describe, expect, it } from 'vitest';
import { maskSensitiveText } from '../src/common/privacy';

describe('metadata identifier masking regressions', () => {
  it('masks Aadhaar with repeated whitespace, underscores and Unicode dashes', () => {
    for (const identifier of ['123456789012', '1234  5678  9012', '1234\t5678\n9012', '1234__5678__9012', '1234–5678–9012']) {
      expect(maskSensitiveText(`Aadhaar ${identifier}.pdf`)).toBe('Aadhaar •••• •••• 9012.pdf');
    }
  });

  it('preserves only the final four Devanagari Aadhaar digits', () => {
    expect(maskSensitiveText('आधार १२३४  ५६७८  ९०१२.pdf')).toBe('आधार •••• •••• ९०१२.pdf');
    expect(maskSensitiveText('आधार_१२३४_५६७८_९०१२.png')).toBe('आधार_•••• •••• ९०१२.png');
  });

  it('recognizes PAN filename boundaries and an immediately attached PAN label', () => {
    expect(maskSensitiveText('PAN_ABCDE1234F_scan.pdf')).toBe('PAN_••••••234F_scan.pdf');
    expect(maskSensitiveText('PANABCDE1234F.pdf')).toBe('PAN••••••234F.pdf');
    expect(maskSensitiveText('abcde1234f.png')).toBe('••••••234f.png');
  });

  it('masks spaced policy groups and retains the identifier last four before a filename suffix', () => {
    expect(maskSensitiveText('Policy no. 1234 5678.pdf')).toBe('Policy no. ••••5678.pdf');
    expect(maskSensitiveText('policy_123456789_renewal.pdf')).toBe('policy_••••6789_renewal.pdf');
    expect(maskSensitiveText('Policy number: LIC-123456789.pdf')).toBe('Policy number: ••••6789.pdf');
    expect(maskSensitiveText('पॉलिसी संख्या १२३४ ५६७८.pdf')).toBe('पॉलिसी संख्या ••••५६७८.pdf');
  });

  it('preserves ordinary renewal text, dates, file suffixes and already masked values', () => {
    const ordinary = 'Policy renewal due 21/11/2026';
    expect(maskSensitiveText(ordinary)).toBe(ordinary);
    expect(maskSensitiveText('Policy 21/11/2026.pdf')).toBe('Policy 21/11/2026.pdf');
    const masked = 'Aadhaar •••• •••• 9012 PAN_••••••234F policy_••••6789_renewal.pdf';
    expect(maskSensitiveText(masked)).toBe(masked);
  });
});
