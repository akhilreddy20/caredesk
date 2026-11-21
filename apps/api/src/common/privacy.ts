const aadhaarPattern = /(?<!\p{Nd})\p{Nd}{4}[\s_\p{Pd}]*\p{Nd}{4}[\s_\p{Pd}]*\p{Nd}{4}(?!\p{Nd})/gu;
const panWithLabelPattern = /((?<![\p{L}\p{N}])PAN[\s_:=-]*)([a-z]{5}\p{Nd}{4}[a-z])(?![\p{L}\p{N}])/giu;
const panPattern = /(?<![\p{L}\p{N}])[a-z]{5}\p{Nd}{4}[a-z](?![\p{L}\p{N}])/giu;

// Only an immediately labelled identifier is treated as a policy number. Numeric
// groups may contain spaces, underscores, slashes or dashes. A filename suffix
// such as `_renewal` is not part of the number because its next segment has no digit.
const policyPattern = /((?<![\p{L}\p{M}\p{N}])(?:policy|pol\.?|पॉलिसी|बीमा)(?![\p{L}\p{M}])[\s_:\p{Pd}#=]*(?:(?:number|no\.?|ref(?:erence)?\.?|संख्या|नंबर)[\s_:\p{Pd}#=]*)?)((?:[a-z]+[_/\p{Pd}])*[a-z]*\p{Nd}[a-z\p{Nd}]*(?:[_/\p{Pd}]+\p{Nd}[a-z\p{Nd}]*|[ \t]+\p{Nd}+)*)/giu;

function lastFour(value: string): string { return Array.from(value).slice(-4).join(''); }

/** Pattern-based metadata protection; it cannot infer arbitrary opaque identifiers. */
export function maskSensitiveText(value: string): string {
  return value
    .replace(aadhaarPattern, (match) => `•••• •••• ${lastFour(match.replace(/[^\p{Nd}]/gu, ''))}`)
    .replace(panWithLabelPattern, (_match: string, prefix: string, identifier: string) => `${prefix}••••••${lastFour(identifier)}`)
    .replace(panPattern, (match) => `••••••${lastFour(match)}`)
    .replace(policyPattern, (match: string, prefix: string, identifier: string) => {
      // Preserve ordinary dates instead of interpreting them as identifiers.
      if (/^\p{Nd}{1,2}[/\p{Pd}]\p{Nd}{1,2}[/\p{Pd}]\p{Nd}{2,4}$/u.test(identifier)) return match;
      const compact = identifier.replace(/[\s_/\p{Pd}]/gu, '');
      if (Array.from(compact).length <= 4) return match;
      return `${prefix}••••${lastFour(compact)}`;
    })
    .slice(0, 500);
}
