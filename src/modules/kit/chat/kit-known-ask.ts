import { greetingName } from '../../../common/utils/greeting-name.util';
import { MORE_KIND, attentionDataset } from '../data/attention.dataset';
import type { DatasetResult, DatasetRow } from '../data/dataset.types';
import { residentPlace } from '../residents/resident-label.util';
import type { KitResident } from '../residents/resident-lookup';

const INLINE_RECORD_LIMIT = 5;

export type ReplyLanguage = 'english' | 'taglish';

const TAGALOG_WORDS =
  /\b(?:ako|ano|ang|ba|bakante|bayad|gumawa|hindi|kailan|kanino|ko|magkano|mayroon|mga|mo|natin|ngayon|niya|paki|po|pwede|sa|sino|utang|wala|yung)\b/i;
/**
 * Which AI runs Kit. Asked about Kit itself, never a car or appliance model:
 * "what model is parked in slot 4" is a records question.
 */
const MODEL_QUESTION =
  /\b(?:ai\s+model|language\s+model|llm|underlying\s+model|chatgpt|deepseek|openai|anthropic|gemini)\b|\b(?:what|which)\s+model\s+(?:are\s+you|is\s+(?:this|kit|powering\s+(?:you|kit))|do\s+you\s+(?:use|run\s+on)|powers?\s+(?:you|kit))\b|\b(?:are\s+you|is\s+kit)\s+powered\s+by\b|\bmodel\s+(?:ang\s+)?ginagamit\b/i;
const IDENTITY_QUESTION =
  /\b(?:who\s+(?:created|made|built|developed|manages?|owns?)\s+you|who\s+are\s+you(?=\s*[?.!]*\s*$)|what(?:'s|\s+is)\s+(?:the\s+)?company\s+name|your\s+(?:creator|company)|sino\s+(?:ang\s+)?(?:gumawa|nag-?build|developer)|anong\s+(?:pangalan\s+ng\s+)?company)\b/i;
/** Asking how to reach support: Kit may then point to Icarus.Automation. */
const SUPPORT_QUESTION =
  /\b(?:support|customer\s+service|help\s*desk|contact\s+(?:you|someone|icarus|the\s+team)|talk\s+to\s+(?:a\s+)?(?:person|human|someone)|report\s+(?:a\s+)?(?:bug|problem|issue)|icarus)\b/i;

export function replyLanguage(content: string): ReplyLanguage {
  return TAGALOG_WORDS.test(content) ? 'taglish' : 'english';
}

/** True when the user asks how to reach support, the one case Kit names Icarus.Automation unprompted by failures. */
export function asksForSupport(content: string): boolean {
  return SUPPORT_QUESTION.test(content);
}

/** Replies that need no lookup. `[1]` cites Kit's maker's website, the first fixed source, which is also where support is. */
export function knownStaticReply(content: string): string | null {
  const language = replyLanguage(content);
  if (MODEL_QUESTION.test(content)) {
    return language === 'taglish'
      ? `Binuo at pinamamahalaan ako ng Icarus.Automation, at maaabot mo sila para sa support sa kanilang website.[1] Hindi ko pinapangalanan ang underlying AI model o vendor.`
      : `I'm built and managed by Icarus.Automation, and you can reach them for support through their website.[1] I don't name the underlying AI model or vendor.`;
  }
  if (!IDENTITY_QUESTION.test(content)) return null;
  return language === 'taglish'
    ? `Ako si Kit, ang assistant sa loob ng Leaseting. Ginawa ako ng Icarus.Automation, isang Philippine software and automation company. Maaabot mo sila para sa support sa kanilang website.[1]`
    : `I'm Kit, the assistant inside Leaseting. I was built by Icarus.Automation, a Philippine software and automation company. You can reach them for support through their website.[1]`;
}

export function offTopicReply(language: ReplyLanguage): string {
  return language === 'taglish'
    ? 'Hindi iyon sakop ng property work ko, pero tutulungan kita sa Leaseting. Pwede akong tumingin sa tenants, units, leases, bills at reports, o gumawa ng property notice o message.'
    : "That isn't part of the property work I cover, but I'm happy to help with Leaseting. I can look into tenants, units, leases, bills and reports, or help draft a property notice or message.";
}

/** A failed lookup: how many this conversation has had, this one included, and what failed. */
export interface LookupFailure {
  failures: number;
  /** The dataset's title, when one was being read. */
  dataset?: string;
}

/** Failures before Kit stops suggesting a retry and points to support instead. */
export const SUPPORT_AFTER_FAILURES = 2;

function failedRecords(dataset: string | undefined, language: ReplyLanguage): string {
  if (!dataset) return language === 'taglish' ? 'ang records mo' : 'your records';
  if (dataset === attentionDataset.title) return language === 'taglish' ? 'ang listahan ngayon' : "today's list";
  return language === 'taglish' ? `ang ${dataset.toLowerCase()}` : `your ${dataset.toLowerCase()}`;
}

/**
 * What Kit says when a lookup fails: that it failed, in plain words, and one
 * next step. The first failure asks for a retry. After that, the next step is
 * Icarus.Automation support, cited as [1]: the turn lists its website first.
 */
export function unavailableReply(language: ReplyLanguage, failure: LookupFailure = { failures: 1 }): string {
  const records = failedRecords(failure.dataset, language);
  if (failure.failures >= SUPPORT_AFTER_FAILURES) {
    return language === 'taglish'
      ? `Hindi ko pa rin ma-load ${records}, kaya hindi ako manghuhula ng pangalan o amount. Kung tuloy-tuloy ito, matutulungan ka ng Icarus.Automation support.[1]`
      : `I still can't load ${records}, so I won't guess at names or amounts. If this keeps happening, Icarus.Automation support can sort it out.[1]`;
  }
  return language === 'taglish'
    ? `Hindi ko ma-load ${records} ngayon, kaya hindi ako manghuhula ng pangalan o amount. Subukan mo ulit sa loob ng isang minuto.`
    : `I couldn't load ${records} just now, so I won't guess at names or amounts. Try asking again in a minute.`;
}

export function noMatchReply(search: string, language: ReplyLanguage): string {
  return language === 'taglish'
    ? `Wala akong nakitang tenant na tumutugma sa “${search}” sa records mo. Pakicheck ang exact name sa Tenants screen, tapos hahanapin ko ulit.`
    : `I couldn't find a tenant matching “${search}” in your records. Check the exact name on the Tenants screen and I'll look again.`;
}

/** Kit's answer when a typed name fits more than one tenant: it lists them and asks. */
export function ambiguousReply(
  search: string,
  candidates: readonly KitResident[],
  language: ReplyLanguage,
): string {
  const shown = candidates
    .slice(0, INLINE_RECORD_LIMIT)
    .map((candidate) => `- **${candidate.name}**, ${residentPlace(candidate)}`);
  const hidden = candidates.length - shown.length;
  if (hidden > 0) shown.push(language === 'taglish' ? `- at ${hidden} pa` : `- and ${hidden} more`);

  return language === 'taglish'
    ? [
        `${candidates.length} tenant ang tumutugma sa “${search}”:`,
        shown.join('\n'),
        'Sino rito ang tinutukoy mo? I-type ang @ at piliin siya sa listahan para tamang record ang gamitin ko.',
      ].join('\n\n')
    : [
        `${candidates.length} tenants match “${search}”:`,
        shown.join('\n'),
        'Which one do you mean? Type @ and pick them from the list, so I use the right record.',
      ].join('\n\n');
}

/** "Hey, Ace." for Ace Gabriel; a role account such as Leaseting Admin keeps its whole name. */
export function openingGreeting(name: string): string {
  const greeted = greetingName(name);
  return greeted ? `Hey, ${greeted}.\n\n` : 'Hey there.\n\n';
}

/**
 * Today's attention list, item for item as the morning brief lists it, one
 * numbered list per property. A property with nothing listed says it is clear.
 */
export function attentionReply(result: DatasetResult, language: ReplyLanguage): string {
  const properties = new Map<string, DatasetRow[]>();
  for (const row of result.rows) {
    const name = textValue(row, 'propertyName');
    properties.set(name, [...(properties.get(name) ?? []), row]);
  }
  // A clear property's row has no item; an overflow row counts what is not listed.
  const isListed = (row: DatasetRow) => Boolean(row.item) && row.kind !== MORE_KIND;
  if (!result.rows.some(isListed)) {
    return language === 'taglish'
      ? 'Walang kailangang asikasuhin ngayon sa mga property mo.'
      : 'Nothing needs your attention today across your properties.';
  }

  const intro =
    language === 'taglish'
      ? 'Ito ang kailangang asikasuhin ngayon, kapareho ng morning brief sa Dashboard:'
      : "Here's what needs attention today, the same list as the morning brief on the Dashboard:";
  const sections = [...properties].map(([propertyName, rows]) => {
    const items = rows.filter(isListed);
    if (items.length === 0) {
      return `**${propertyName}**\n${language === 'taglish' ? 'Walang kailangang asikasuhin ngayon.' : 'Nothing needs attention today.'}`;
    }
    const lines = items.map((row, index) => `${index + 1}. **${textValue(row, 'item')}:** ${textValue(row, 'why')}`);
    const more = rows.filter((row) => row.kind === MORE_KIND).map((row) => textValue(row, 'item'));
    const tail = more.length > 0 ? [`${language === 'taglish' ? 'Dagdag pa' : 'Plus'} ${more.join(', ')}.`] : [];
    return [`**${propertyName}**`, ...lines, ...tail].join('\n');
  });
  // The chat read stops at its row limit; say so rather than pass a cut list off as the whole brief.
  const cut = result.truncated
    ? [
        language === 'taglish'
          ? 'May iba pa: buksan ang morning brief sa Dashboard para sa buong listahan.'
          : 'There is more: open the morning brief on the Dashboard for the full list.',
      ]
    : [];
  return [intro, ...sections, ...cut].join('\n\n');
}

function textValue(row: DatasetRow, key: string): string {
  const value = row[key];
  return value === null || value === undefined || value === '' ? 'Not recorded' : String(value);
}
