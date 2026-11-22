import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PHASE2_DOC_TYPES, type ExtractionOutput } from '@caredesk/shared';
import { identifyProvider } from './provider-profiles';

type DocType = ExtractionOutput['doc_type'];
interface Keyword { type: DocType; weight: number; pattern: RegExp }
const KEYWORDS: readonly Keyword[] = [
  { type: 'premium_receipt', weight: 10, pattern: /^(?:subject\s*:\s*)?(?:premium\s+(?:payment\s+)?receipt\b|प्रीमियम\s+रसीद)/iu },
  { type: 'renewal_notice', weight: 10, pattern: /^(?:subject\s*:\s*)?(?:renewal\s+(?:notice|reminder)\b|(?:motor\s+)?premium\s+payment\s+reminder\b|नवीनीकरण\s+(?:सूचना|अनुस्मारक))/iu },
  { type: 'rc', weight: 6, pattern: /\b(?:registration certificate|rc book)\b|वाहन\s+पंजीकरण\s+प्रमाणपत्र/iu },
  { type: 'puc', weight: 6, pattern: /\b(?:pollution under control|puc certificate)\b|प्रदूषण\s+(?:नियंत्रण|प्रमाणपत्र)/iu },
  { type: 'driving_licence', weight: 6, pattern: /\bdriving\s+licen[cs]e\b|ड्राइविंग\s+लाइसेंस/iu },
  { type: 'rent_agreement', weight: 6, pattern: /\b(?:rent(?:al)?|lease)\s+agreement\b|किरायानामा|किराया\s+समझौता/iu },
  { type: 'property_tax', weight: 6, pattern: /\bproperty\s+tax\s+(?:receipt|bill|notice)\b|संपत्ति\s+कर/iu },
  { type: 'utility_bill', weight: 6, pattern: /\b(?:electricity|electric|gas|water|utility)\s+bill\b|बिजली\s+बिल|गैस\s+बिल/iu },
  { type: 'lab_report', weight: 6, pattern: /\b(?:lab(?:oratory)?\s+report|complete blood count|pathology\s+report)\b|जाँच\s+रिपोर्ट|जांच\s+रिपोर्ट/iu },
  { type: 'warranty', weight: 6, pattern: /\bwarranty\s+(?:certificate|card|terms|period)\b|^warranty$|वारंटी/iu },
  { type: 'health_insurance', weight: 6, pattern: /\bhealth\s+(?:insurance|policy|plan)\b|^product\s*:\s*[^\n]*\bhealth\b|स्वास्थ्य\s+बीमा/iu },
  { type: 'term_insurance', weight: 6, pattern: /\b(?:term|life)\s+(?:insurance|policy|plan)\b|जीवन\s+बीमा/iu },
  { type: 'motor_insurance', weight: 6, pattern: /\b(?:motor|car|vehicle|two[- ]wheeler)\s+(?:insurance|policy)\b|^product\s*:\s*private car package\b|मोटर\s+बीमा|वाहन\s+बीमा/iu },
  { type: 'identity', weight: 6, pattern: /^(?:aadhaar(?:\s+card)?|pan(?:\s+card)?|आधार(?:\s+कार्ड)?|पैन(?:\s+कार्ड)?)(?:\s*[:：]|\s*$)/iu },
  { type: 'health_insurance', weight: 1.5, pattern: /\bhospital(?:isation|ization)?\b|cashless|अस्पताल/iu },
  { type: 'motor_insurance', weight: 1.5, pattern: /own damage|third.party|वाहन\s+क्षति/iu },
  { type: 'utility_bill', weight: 1.5, pattern: /meter reading|units consumed|मीटर\s+रीडिंग/iu },
  { type: 'lab_report', weight: 1.5, pattern: /haemoglobin|hemoglobin|specimen collected|हीमोग्लोबिन/iu },
];

const tokens = (text: string) => (text.normalize('NFKC').toLocaleLowerCase('en-IN').match(/[\p{L}\p{M}]{2,}/gu) ?? []).slice(0, 6000);
interface TrainingSample { type: DocType; text: string }
interface LogisticClassifier { vocabulary: Map<string, number>; idf: Float64Array; weights: Float64Array[]; bias: Float64Array; samples: number }
let cached: LogisticClassifier | null = null;

function vector(text: string, vocabulary: Map<string, number>, idf: Float64Array): Map<number, number> {
  const counts = new Map<number, number>();
  for (const token of tokens(text)) { const index = vocabulary.get(token); if (index !== undefined) counts.set(index, (counts.get(index) ?? 0) + 1); }
  let norm = 0;
  for (const [index, count] of counts) { const value = (1 + Math.log(count)) * idf[index]!; counts.set(index, value); norm += value * value; }
  if (norm) for (const [index, value] of counts) counts.set(index, value / Math.sqrt(norm));
  return counts;
}
function probabilities(model: LogisticClassifier, row: Map<number, number>): number[] {
  const logits = model.weights.map((weight, i) => [...row].reduce((sum, [j, value]) => sum + weight[j]! * value, model.bias[i]!));
  const maximum = Math.max(...logits); const exponentials = logits.map((logit) => Math.exp(logit - maximum));
  const total = exponentials.reduce((sum, value) => sum + value, 0);
  return exponentials.map((value) => value / total);
}

/** Small deterministic multinomial logistic regression; training corpus is separate from evaluation fixtures. */
export function trainLocalClassifier(samples?: TrainingSample[]): LogisticClassifier {
  if (!samples && cached) return cached;
  const loaded: unknown = samples ?? JSON.parse(readFileSync(resolve(__dirname, '../../../../fixtures/classifier-training.json'), 'utf8'));
  if (!Array.isArray(loaded) || loaded.length < PHASE2_DOC_TYPES.length || loaded.length > 500 || loaded.some((sample) =>
    !sample || !PHASE2_DOC_TYPES.includes(sample.type) || typeof sample.text !== 'string' || sample.text.length > 2000)) throw new Error('Invalid local classifier training data');
  const data = loaded as TrainingSample[];
  const frequencies = new Map<string, number>();
  for (const sample of data) for (const token of new Set(tokens(sample.text))) frequencies.set(token, (frequencies.get(token) ?? 0) + 1);
  const vocabulary = new Map([...frequencies.keys()].sort().slice(0, 4000).map((token, i) => [token, i]));
  const idf = Float64Array.from([...vocabulary.keys()].map((token) => Math.log((data.length + 1) / (frequencies.get(token)! + 1)) + 1));
  const model: LogisticClassifier = { vocabulary, idf, weights: PHASE2_DOC_TYPES.map(() => new Float64Array(vocabulary.size)), bias: new Float64Array(PHASE2_DOC_TYPES.length), samples: data.length };
  const rows = data.map((sample) => ({ vector: vector(sample.text, vocabulary, idf), label: PHASE2_DOC_TYPES.indexOf(sample.type) }));
  for (let epoch = 0; epoch < 180; epoch++) {
    for (const row of rows) {
      const predicted = probabilities(model, row.vector);
      for (let i = 0; i < model.weights.length; i++) {
        const error = predicted[i]! - (i === row.label ? 1 : 0);
        model.bias[i] = model.bias[i]! - 0.18 * error;
        for (const [j, value] of row.vector) model.weights[i]![j] = model.weights[i]![j]! - 0.18 * (error * value + 0.001 * model.weights[i]![j]!);
      }
    }
  }
  if (!samples) cached = model;
  return model;
}

export function logisticPrediction(text: string): { type: DocType; confidence: number; margin: number; matchedTerms: number } {
  const model = trainLocalClassifier(); const row = vector(text, model.vocabulary, model.idf);
  const ordered = probabilities(model, row).map((confidence, index) => ({ type: PHASE2_DOC_TYPES[index]!, confidence })).sort((a, b) => b.confidence - a.confidence);
  return { ...ordered[0]!, margin: ordered[0]!.confidence - ordered[1]!.confidence, matchedTerms: row.size };
}

export interface Classification {
  type: DocType; confidence: number; quote?: string; method: 'keywords' | 'sender_keywords' | 'tfidf_logistic' | 'uncertain';
  reasons: string[]; scores: Partial<Record<DocType, number>>;
}
export function classifyDocument(text: string, sender?: string, threshold = 0.7, options: { providerProfiles?: boolean } = {}): Classification {
  const lines = text.split(/\r?\n|[;|]/u).map((line) => line.trim()).filter(Boolean);
  const scores: Partial<Record<DocType, number>> = {};
  const strong = new Map<DocType, string>(); const quotes = new Map<DocType, string>();
  for (const rule of KEYWORDS) {
    const quote = lines.find((line) => rule.pattern.test(line));
    if (!quote) continue;
    scores[rule.type] = (scores[rule.type] ?? 0) + rule.weight;
    quotes.set(rule.type, quote);
    if (rule.weight >= 6) strong.set(rule.type, quote);
  }
  const profile = options.providerProfiles === false ? { profile: null, source: null } : identifyProvider(text, sender);
  if (profile.source === 'sender' && profile.profile) for (const type of profile.profile.documentTypes) scores[type] = (scores[type] ?? 0) + 0.5;
  const uncertain = (reason: string): Classification => ({ type: 'other', confidence: 0.35, method: 'uncertain', reasons: [reason], scores });
  const receipt = strong.has('premium_receipt'), notice = strong.has('renewal_notice');
  if (receipt && notice) return uncertain('ambiguous_doc_type');
  // A clearly headed notice/receipt may mention the underlying health/motor product.
  const documentHeader = receipt ? 'premium_receipt' : notice ? 'renewal_notice' : null;
  if (documentHeader) return 0.97 >= threshold
    ? { type: documentHeader, confidence: 0.97, quote: strong.get(documentHeader), method: 'keywords', reasons: [], scores }
    : uncertain('low_classification_confidence');
  if (strong.size > 1) return uncertain('ambiguous_doc_type');
  if (strong.size === 1) {
    const type = [...strong.keys()][0]!; const confidence = 0.95;
    return confidence >= threshold ? { type, confidence, quote: strong.get(type), method: profile.source === 'sender' ? 'sender_keywords' : 'keywords', reasons: [], scores } : uncertain('low_classification_confidence');
  }
  let prediction: ReturnType<typeof logisticPrediction>;
  try { prediction = logisticPrediction(text); }
  catch { return uncertain('local_classifier_unavailable'); }
  // A sender alone is never a classification. Require multiple source terms and
  // a separated, high-confidence statistical prediction for the tie-breaker.
  if (prediction.type !== 'other' && prediction.matchedTerms >= 3 && Math.min(0.85, prediction.confidence) >= threshold && prediction.margin >= 0.25) {
    const ranked = Object.entries(scores).sort((a, b) => b[1] - a[1]);
    if (ranked.length && ranked[0]![1] >= 2 && ranked[0]![0] !== prediction.type) return uncertain('ambiguous_doc_type');
    return { type: prediction.type, confidence: Math.min(0.85, prediction.confidence), quote: quotes.get(prediction.type) ?? lines.find((line) => tokens(line).length >= 3),
      method: 'tfidf_logistic', reasons: [], scores };
  }
  return uncertain('unsupported_document_type');
}
