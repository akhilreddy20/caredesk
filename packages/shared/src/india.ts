/** Explicit Indian date/amount parsing. Relative or incomplete values are never inferred. */
export function normalizeIndianDigits(value: string): string {
  return value.replace(/[०-९]/g, (digit) => String(digit.charCodeAt(0) - 0x0966));
}

const MONTHS: Record<string, number> = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4,
  may: 5, jun: 6, june: 6, jul: 7, july: 7, aug: 8, august: 8, sep: 9, sept: 9,
  september: 9, oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12,
  'जनवरी': 1, 'फरवरी': 2, 'फ़रवरी': 2, 'मार्च': 3, 'अप्रैल': 4, 'मई': 5, 'जून': 6,
  'जुलाई': 7, 'अगस्त': 8, 'सितंबर': 9, 'सितम्बर': 9, 'अक्टूबर': 10,
  'नवंबर': 11, 'नवम्बर': 11, 'दिसंबर': 12, 'दिसम्बर': 12,
};

function calendarDate(year: number, month: number, day: number): string | null {
  if (year < 1000 || year > 9999 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const value = new Date(Date.UTC(year, month - 1, day));
  if (value.getUTCFullYear() !== year || value.getUTCMonth() + 1 !== month || value.getUTCDate() !== day) return null;
  return value.toISOString().slice(0, 10);
}

export function parseIndianDate(input: string): string | null {
  const value = normalizeIndianDigits(input).normalize('NFKC').trim()
    .replace(/(\d)(st|nd|rd|th)\b/gi, '$1').replace(/,/g, '').replace(/\s+/g, ' ');
  let match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (match) return calendarDate(Number(match[1]), Number(match[2]), Number(match[3]));
  match = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(value);
  if (match) return calendarDate(Number(match[3]), Number(match[2]), Number(match[1]));
  match = /^(\d{1,2})[\s-]+([\p{L}\p{M}]+)\.?[\s-]+(\d{4})$/u.exec(value);
  if (match) {
    const month = MONTHS[match[2]!.toLocaleLowerCase('en-IN')];
    return month ? calendarDate(Number(match[3]), month, Number(match[1])) : null;
  }
  return null;
}

export function findIndianDates(text: string): string[] {
  const value = normalizeIndianDigits(text).normalize('NFKC');
  const candidates = value.match(/\b\d{4}-\d{2}-\d{2}\b|\b\d{1,2}[/.-]\d{1,2}[/.-]\d{4}\b|\b\d{1,2}(?:st|nd|rd|th)?[\s-]+[\p{L}\p{M}]+\.?,?[\s-]+\d{4}\b/giu) ?? [];
  return [...new Set(candidates.map(parseIndianDate).filter((date): date is string => date !== null))];
}

export function parseIndianAmount(input: string): { value: number; currency: string } | null {
  let text = normalizeIndianDigits(input).normalize('NFKC').trim();
  if (!text || /[-−]\s*\d/u.test(text)) return null;
  const explicitCurrency = /\b(INR|USD|EUR|GBP)\b/i.exec(text)?.[1]?.toUpperCase();
  const currency = explicitCurrency ?? 'INR';
  text = text.replace(/₹|\b(?:INR|USD|EUR|GBP|Rs\.?)\s*|(?:रुपये|रूपये|रु\.?)/giu, '')
    .replace(/\/-\s*$/, '').replace(/,/g, '').trim();
  const factor = (unit: string) => /^(?:crores?|करोड़|करोड)$/iu.test(unit) ? 10_000_000 : 100_000;
  const units = [...text.matchAll(/(\d+(?:\.\d+)?)\s*(crores?|lakhs?|lacs?|लाख|करोड़|करोड)/giu)];
  let amount: number;
  if (units.length) {
    const rest = text.replace(/(\d+(?:\.\d+)?)\s*(crores?|lakhs?|lacs?|लाख|करोड़|करोड)/giu, '').trim();
    if (rest) return null;
    amount = units.reduce((sum, match) => sum + Number(match[1]) * factor(match[2]!), 0);
  } else {
    if (!/^\d+(?:\.\d{1,2})?$/.test(text)) return null;
    amount = Number(text);
  }
  if (!Number.isFinite(amount) || amount < 0 || amount > 9_999_999_999_999_999) return null;
  return { value: Math.round((amount + Number.EPSILON) * 100) / 100, currency };
}
