/**
 * External wording may select only these authored variants. Numeric/placeholder
 * equality alone cannot detect an invented claim such as "the premium is paid".
 * All fact-bearing lines and requests retain their original meaning here.
 */
export function approvedWordingVariants(text: string, language: 'en' | 'hi'): string[] {
  const formal = language === 'en'
    ? text.replace(/^Hello,/u, 'Dear team,')
      .replace('Please confirm the renewal requirements for', 'Kindly confirm the renewal requirements for')
      .replace(/Thank you\.$/u, 'Thank you for your help.')
      .replace(/^Paperwork checklist/u, 'Document review checklist')
    : text.replace(/^नमस्ते/u, 'नमस्कार')
      .replace(/धन्यवाद।$/u, 'आपकी मदद के लिए धन्यवाद।')
      .replace(/^दस्तावेज़ जाँच सूची/u, 'दस्तावेज़ समीक्षा सूची');
  const friendly = language === 'en'
    ? text.replace(/^Hi /u, 'Hello ')
      .replace('I am checking our paperwork.', 'I am reviewing our paperwork.')
      .replace('Please let me know if you have a newer document or receipt.', 'Could you let me know if you have a newer document or receipt?')
    : text.replace(/^नमस्ते/u, 'नमस्कार');
  return [...new Set([text.trim(), formal.trim(), friendly.trim()])];
}

export const WORDING_POLICY = `You may return the original text unchanged or choose exactly one of these authored variants, without any other edits:
Formal English: change the initial "Hello," to "Dear team,"; change "Please confirm the renewal requirements for" to "Kindly confirm the renewal requirements for"; change the final "Thank you." to "Thank you for your help."; change the initial "Paperwork checklist" to "Document review checklist". Apply all applicable changes in this group.
Friendly English: change initial "Hi " to "Hello "; change "I am checking our paperwork." to "I am reviewing our paperwork."; change "Please let me know if you have a newer document or receipt." to "Could you let me know if you have a newer document or receipt?". Apply all applicable changes in this group.
Formal Hindi: change initial "नमस्ते" to "नमस्कार"; change final "धन्यवाद।" to "आपकी मदद के लिए धन्यवाद।"; change initial "दस्तावेज़ जाँच सूची" to "दस्तावेज़ समीक्षा सूची". Apply all applicable changes in this group.
Friendly Hindi: change initial "नमस्ते" to "नमस्कार" only.
Never combine formal and friendly groups. All other wording, punctuation, line breaks, placeholders, facts and instructions must stay exactly as supplied. These restrictions prevent new factual claims.`;
