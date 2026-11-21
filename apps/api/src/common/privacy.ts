import { normalizeVehicleRegistration, vehicleDisplayLast4 } from '@caredesk/shared';

const aadhaarPattern = /(?<!\p{Nd})\p{Nd}{4}[\s_\p{Pd}]*\p{Nd}{4}[\s_\p{Pd}]*\p{Nd}{4}(?!\p{Nd})/gu;
const panWithLabelPattern = /((?<![\p{L}\p{N}])PAN[\s_:=-]*)([a-z]{5}\p{Nd}{4}[a-z])(?![\p{L}\p{N}])/giu;
const panPattern = /(?<![\p{L}\p{N}])[a-z]{5}\p{Nd}{4}[a-z](?![\p{L}\p{N}])/giu;
// A recognized state/UT prefix avoids interpreting ordinary dates such as
// "on 12 Nov 2026" as registrations. Include historical prefixes in old RCs.
const vehicleRegistrationPattern = /(?<![\p{L}\p{M}\p{N}])(?:\p{Nd}{2}[\s_\p{Pd}]*BH[\s_\p{Pd}]*\p{Nd}{4}[\s_\p{Pd}]*[a-z]{1,2}|(?:AN|AP|AR|AS|BR|CG|CH|DD|DL|DN|GA|GJ|HP|HR|JH|JK|KA|KL|LA|LD|MH|ML|MN|MP|MZ|NL|OD|OR|PB|PY|RJ|SK|TG|TN|TR|TS|UA|UK|UP|WB)[\s_\p{Pd}]*\p{Nd}{1,2}[\s_\p{Pd}]*[a-z]{1,3}[\s_\p{Pd}]*\p{Nd}{1,4})(?![\p{L}\p{M}\p{N}])/giu;

// Only an immediately labelled identifier is treated as a policy number.
// Numeric segments may be separated by alphabetic segments (12/AB/004321).
// A final alphabetic filename suffix such as `_renewal` stays outside the match.
// An explicit number/no/reference label makes a terminal alphabetic segment
// part of the identifier. Bare filename labels keep their suffix-aware grammar.
const explicitPolicyPattern = /((?<![\p{L}\p{M}\p{N}])(?:policy|pol\.?|पॉलिसी|बीमा)(?![\p{L}\p{M}])[\s_:\p{Pd}#=]*(?:number|no\.?|ref(?:erence)?\.?|संख्या|नंबर)[\s_:\p{Pd}#=]*)((?=[a-z\p{Nd}_/\p{Pd}]*\p{Nd})[a-z\p{Nd}]+(?:[_/\p{Pd}]+[a-z\p{Nd}]+)*(?:[ \t]+\p{Nd}+)*)/giu;
const policyPattern = /((?<![\p{L}\p{M}\p{N}])(?:policy|pol\.?|पॉलिसी|बीमा)(?![\p{L}\p{M}])[\s_:\p{Pd}#=]*(?:(?:number|no\.?|ref(?:erence)?\.?|संख्या|नंबर)[\s_:\p{Pd}#=]*)?)((?:[a-z]+[_/\p{Pd}])*[a-z]*\p{Nd}[a-z\p{Nd}]*(?:[_/\p{Pd}]+(?:[a-z]+[_/\p{Pd}]+)*[a-z]*\p{Nd}[a-z\p{Nd}]*|[ \t]+\p{Nd}+)*)/giu;

function lastFour(value: string): string { return Array.from(value).slice(-4).join(''); }

function maskPolicy(match: string, prefix: string, identifier: string): string {
  // Preserve ordinary dates instead of interpreting them as identifiers.
  if (/^(?:\p{Nd}{1,2}[/\p{Pd}]\p{Nd}{1,2}[/\p{Pd}]\p{Nd}{2,4}|\p{Nd}{4}-\p{Nd}{2}-\p{Nd}{2})$/u.test(identifier)) return match;
  const compact = identifier.replace(/[\s_/\p{Pd}]/gu, '');
  if (Array.from(compact).length <= 4) return match;
  return `${prefix}••••${lastFour(compact)}`;
}

/** Pattern-based metadata protection; it cannot infer arbitrary opaque identifiers. */
export function redactSensitiveText(value: string): string {
  return value
    // Consume the entire policy first. A PAN-shaped or twelve-digit segment
    // must not be masked separately and leave the rest of a policy exposed.
    .replace(explicitPolicyPattern, maskPolicy)
    .replace(policyPattern, maskPolicy)
    .replace(vehicleRegistrationPattern, (match) => normalizeVehicleRegistration(match.replace(/_/g, ''))
      ? `••••${vehicleDisplayLast4(match)}` : match)
    .replace(aadhaarPattern, (match) => `•••• •••• ${lastFour(match.replace(/[^\p{Nd}]/gu, ''))}`)
    .replace(panWithLabelPattern, (_match: string, prefix: string, identifier: string) => `${prefix}••••••${lastFour(identifier)}`)
    .replace(panPattern, (match) => `••••••${lastFour(match)}`);
}

/** Metadata is intentionally shorter than document chunks and email excerpts. */
export function maskSensitiveText(value: string): string {
  return redactSensitiveText(value).slice(0, 500);
}
