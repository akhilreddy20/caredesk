import type { LearnedFieldRule } from '@caredesk/shared';
import { redactSensitiveText } from '../common/privacy';
import { escapePattern, identifyProvider } from './provider-profiles';

/** Mask custom identifier anchors before any short excerpt/chunk is retained. */
export function redactRuleSource(text: string, sender?: string, rules: readonly LearnedFieldRule[] = []): string {
  const profile = identifyProvider(text, sender).profile;
  const labels = [...new Set([
    'Policy number', 'Policy no.', 'Policy reference', 'Licence number', 'License number', 'DL number', 'Account number',
    'Aadhaar number', 'PAN number', 'पॉलिसी संख्या', 'पॉलिसी नंबर', 'आधार संख्या', 'पैन नंबर',
    ...(profile?.anchors.reference_last4 ?? []),
    ...rules.filter((rule) => rule.field === 'reference_last4').map((rule) => rule.label),
  ])];
  const pattern = new RegExp(`^(\\s*(?:${labels.sort((a, b) => b.length - a.length).map(escapePattern).join('|')})(?=\\s|[:：#]|$)\\s*[:：#]?\\s*)(.*)$`, 'iu');
  const mask = (value: string): string => /\p{N}/u.test(value)
    ? `••••${Array.from(value.replace(/[^\p{L}\p{N}]/gu, '')).slice(-4).join('')}` : value;
  let nextLine = false;
  const local = text.split('\n').map((line) => {
    if (nextLine) { nextLine = false; if (!/[:：]/u.test(line)) return mask(line); }
    const match = pattern.exec(line);
    if (!match) return line;
    if (!match[2]?.trim()) nextLine = true;
    return match[1] + mask(match[2] ?? '');
  }).join('\n');
  return redactSensitiveText(local);
}
