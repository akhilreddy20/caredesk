import { createHash } from 'node:crypto';
import { renderTemplate, type ActionCandidate, type ActionText } from './action-rules';

export interface ActionTranslation {
  en: ActionText;
  hi: ActionText;
  fingerprint: string;
  status: 'template';
}

export function actionFingerprint(candidate: ActionCandidate): string {
  return createHash('sha256').update(JSON.stringify({
    version: 2, mode: 'fixed-templates', kind: candidate.kind,
    templates: candidate.templates, facts: candidate.facts,
  })).digest('hex');
}

/** Both languages are authored in the rule definitions and rendered locally. */
export function renderActionText(candidate: ActionCandidate): ActionTranslation {
  const render = (language: 'en' | 'hi'): ActionText => ({
    title: renderTemplate(candidate.templates[language].title, candidate.facts[language]),
    detail: renderTemplate(candidate.templates[language].detail, candidate.facts[language]),
    suggestedNextStep: renderTemplate(candidate.templates[language].suggestedNextStep, candidate.facts[language]),
  });
  return { en: render('en'), hi: render('hi'), fingerprint: actionFingerprint(candidate), status: 'template' };
}

/** Legacy cached prose is never served by the model-free application. */
export const LEGACY_ACTION_TEXT: { en: ActionText; hi: ActionText } = {
  en: {
    title: 'Review this paperwork alert',
    detail: 'This saved alert needs to be refreshed from the connected records.',
    suggestedNextStep: 'Review outstanding documents, then sync to refresh the alert details.',
  },
  hi: {
    title: 'इस दस्तावेज़ सूचना की जाँच करें',
    detail: 'इस सहेजी गई सूचना को जुड़े रिकॉर्ड से फिर से तैयार करना है।',
    suggestedNextStep: 'बाकी दस्तावेज़ों की जाँच करें, फिर सूचना का विवरण ताज़ा करने के लिए सिंक करें।',
  },
};
