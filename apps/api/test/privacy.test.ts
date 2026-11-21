import { describe, expect, it } from 'vitest';
import { maskSensitiveText, redactSensitiveText } from '../src/common/privacy';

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

  it.each([
    ['12/AB/004321', '4321'],
    ['1234-ABCD-987654321', '4321'],
    ['ABCDE12345/AB/987654321', '4321'],
  ])('masks the entire alternating numeric/alphabetic policy %s', (identifier, last4) => {
    const source = `Policy number: ${identifier}`;
    expect(maskSensitiveText(source)).toBe(`Policy number: ••••${last4}`);
    expect(redactSensitiveText(source)).toBe(`Policy number: ••••${last4}`);
  });

  it.each([
    ['Policy number: 1234-ABCD', 'Policy number: ••••ABCD'],
    ['Policy no. 12345/AB', 'Policy no. ••••45AB'],
    ['Policy reference 1234_ABCD', 'Policy reference ••••ABCD'],
    ['पॉलिसी संख्या १२३४-ABCD', 'पॉलिसी संख्या ••••ABCD'],
  ])('masks a final alphabetic identifier segment after an explicit label: %s', (source, result) => {
    expect(redactSensitiveText(source)).toBe(result);
  });

  it('consumes a policy before masking PAN-shaped and Aadhaar-shaped subsegments', () => {
    expect(redactSensitiveText('Policy number: ABCDE1234F/AB/987654321')).toBe('Policy number: ••••4321');
    expect(redactSensitiveText('Policy number: 123456789012/AB/987654321')).toBe('Policy number: ••••4321');
  });

  it('keeps chunk redaction uncapped while metadata is capped at 500 characters', () => {
    const source = `${'Synthetic text '.repeat(60)}Policy number: 12/AB/004321`;
    expect(maskSensitiveText(source)).toHaveLength(500);
    expect(redactSensitiveText(source)).toBe(`${'Synthetic text '.repeat(60)}Policy number: ••••4321`);
  });

  it.each(['KA01AB1234', 'ka 01 ab 1234', 'KA-01-AB-1234', 'KA_01_AB_1234', 'KA–01–AB–1234', 'KA ०१ AB १२३४'])('masks the complete state registration %s in metadata and evidence', (registration) => {
    expect(maskSensitiveText(`RC_${registration}_scan.pdf`)).toBe('RC_••••1234_scan.pdf');
    expect(redactSensitiveText(`Vehicle registration: ${registration}\nValid till: 12/12/2026`))
      .toBe('Vehicle registration: ••••1234\nValid till: 12/12/2026');
  });

  it.each(['22BH1234AA', '22 BH 1234 AA', '22-BH-1234-AA', '२२_BH_१२३४_AA'])('masks the Bharat-series registration %s while preserving only four final characters', (registration) => {
    expect(redactSensitiveText(`वाहन ${registration}.png`)).toBe('वाहन ••••34AA.png');
  });

  it('masks every vehicle occurrence in a long chunk without altering dates or already masked suffixes', () => {
    const source = `Issued on 12 Nov 2026. ${'Synthetic evidence '.repeat(40)}KA01AB1234; 22 BH 1234 AA.`;
    const result = redactSensitiveText(source);
    expect(result).toBe(`Issued on 12 Nov 2026. ${'Synthetic evidence '.repeat(40)}••••1234; ••••34AA.`);
    expect(redactSensitiveText(result)).toBe(result);
    expect(redactSensitiveText('Vehicle ending 1234; पंजीकरण ••••34AA')).toBe('Vehicle ending 1234; पंजीकरण ••••34AA');
  });

  it('preserves ordinary renewal text, dates, file suffixes and already masked values', () => {
    const ordinary = 'Policy renewal due 21/11/2026';
    expect(maskSensitiveText(ordinary)).toBe(ordinary);
    expect(maskSensitiveText('Policy 21/11/2026.pdf')).toBe('Policy 21/11/2026.pdf');
    expect(redactSensitiveText('Policy 2026-11-21')).toBe('Policy 2026-11-21');
    const masked = 'Aadhaar •••• •••• 9012 PAN_••••••234F policy_••••6789_renewal.pdf';
    expect(maskSensitiveText(masked)).toBe(masked);
  });
});
