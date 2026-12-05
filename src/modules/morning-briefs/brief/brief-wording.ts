import { z } from 'zod';

import { DUE_SOON_DAYS, LEASE_ENDING_DAYS } from '../attention/attention.query';
import { attentionTotal } from '../attention/attention-items';
import { overflowLabel, templateHeadline, templateWhy } from '../attention/attention-wording';
import type { AttentionItem, PropertyAttention } from '../attention/attention.types';
import type { BriefItem, BriefOverflow } from './brief-content';
import { statesOnlyFacts, vocabularyOf } from './fact-check';

const MAX_HEADLINE_CHARS = 160;
const MAX_WHY_CHARS = 180;

export const briefWordingSchema = z.object({
  headline: z.string(),
  items: z.array(z.object({ key: z.string(), why: z.string() })).catch([]),
});

export type BriefWording = z.infer<typeof briefWordingSchema>;

export const BRIEF_WORDING_PROMPT = [
  'You write the morning brief in Leaseting, a property management app in the Philippines. Staff read it first thing to see what needs attention today at one property.',
  '',
  'You get the facts as JSON: the property, counts, and the items, each with a key, its title, its facts and a plain sentence saying why it is listed.',
  '',
  'Write:',
  '- headline: one sentence, at most 20 words, on what matters most today. Lead with the most pressing item or the biggest number. Plain and specific, like a good property manager talking to a colleague.',
  '- items: for every item, its key and one sentence, at most 16 words, on why it needs attention today.',
  '',
  'Rules:',
  '- State only what the facts say. Every number, amount, date and name you write must appear in the facts. Do not round amounts or invent totals.',
  "- Don't repeat the item's title: it is shown above your sentence. Don't name people or units in the item sentences.",
  "- Don't give times of day, don't promise anything and don't explain how the brief is made.",
  '- Amounts in pesos as ₱18,000.00 or ₱18,000. No emoji, no exclamation marks, no headings.',
  '- With no items, the headline says the property is clear today.',
  '',
  'Reply with JSON only: {"headline": "...", "items": [{"key": "...", "why": "..."}]}',
].join('\n');

/** The facts Kit writes from: no ids, nothing the brief does not show. */
export function briefFacts(attention: PropertyAttention): string {
  return JSON.stringify({
    property: attention.propertyName,
    date: attention.date,
    counts: attention.counts,
    items: attention.items.map((item) => ({
      key: item.key,
      title: item.title,
      facts: item.facts,
      plain: templateWhy(item.facts),
    })),
    moreNotListed: attention.overflow.map((overflow) => overflowLabel(overflow.kind, overflow.count)),
  });
}

export interface AppliedWording {
  headline: string;
  items: BriefItem[];
  overflow: BriefOverflow[];
  /** True when any sentence the brief shows is Kit's. */
  usedKit: boolean;
}

/**
 * The brief's wording: Kit's sentences where they state only the facts, the
 * template everywhere else. `wording` is null when the model call failed.
 */
export function applyWording(attention: PropertyAttention, wording: BriefWording | null): AppliedWording {
  const kitWhy = new Map((wording?.items ?? []).map((entry) => [entry.key, entry.why.trim()]));
  let usedKit = false;

  const items = attention.items.map((item): BriefItem => {
    const candidate = kitWhy.get(item.key);
    const accepted = candidate !== undefined && acceptsSentence(candidate, MAX_WHY_CHARS, itemVocabulary(item));
    usedKit ||= accepted;
    return {
      key: item.key,
      kind: item.kind,
      title: item.title,
      why: accepted ? candidate : templateWhy(item.facts),
      link: item.link,
      facts: item.facts,
    };
  });

  const kitHeadline = wording?.headline.trim() ?? '';
  const headlineAccepted = acceptsSentence(kitHeadline, MAX_HEADLINE_CHARS, headlineVocabulary(attention));
  usedKit ||= headlineAccepted;

  return {
    headline: headlineAccepted ? kitHeadline : templateHeadline(attention.propertyName, attention.counts),
    items,
    overflow: attention.overflow.map((overflow) => ({ ...overflow, label: overflowLabel(overflow.kind, overflow.count) })),
    usedKit,
  };
}

function acceptsSentence(text: string, maxChars: number, vocabulary: ReturnType<typeof vocabularyOf>): boolean {
  if (!text || text.length > maxChars || /[!\n#*_`]/.test(text)) return false;
  if ((text.match(/[.?]\s+\S/g) ?? []).length > 0) return false;
  return statesOnlyFacts(text, vocabulary);
}

type FactValue = string | number | boolean | null;

/** Every value an item's facts hold: what a sentence about it may state. */
function factValues(item: AttentionItem): FactValue[] {
  return Object.values<FactValue>(item.facts);
}

function itemVocabulary(item: AttentionItem): ReturnType<typeof vocabularyOf> {
  return vocabularyOf([item.title, ...factValues(item)]);
}

function headlineVocabulary(attention: PropertyAttention): ReturnType<typeof vocabularyOf> {
  const counts: Record<keyof PropertyAttention['counts'], FactValue> = attention.counts;
  return vocabularyOf([
    attention.propertyName,
    attention.date,
    DUE_SOON_DAYS,
    LEASE_ENDING_DAYS,
    ...Object.values(counts),
    attentionTotal(attention.counts),
    ...attention.overflow.map((overflow) => overflow.count),
    ...attention.items.flatMap((item) => [item.title, ...factValues(item)]),
  ]);
}
