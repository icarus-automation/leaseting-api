import type { ChatMessage } from '../../../core/ai/ai.types';
import { greetingName } from '../../../common/utils/greeting-name.util';
import { ATTENTION_DATASET_ID, MORE_KIND, attentionDataset } from '../data/attention.dataset';
import type { DataPlan } from '../data/data-plan';
import { formatValue } from '../data/dataset-format.util';
import type { DatasetResult, DatasetRow } from '../data/dataset.types';
import type { ParkingPeriod } from '../data/parking/parking-window';
import { readHorizonDays } from '../query/date-phrase.util';
import { MONTH_NAME_PATTERN } from '../query/month-names.const';
import { residentPlace } from '../residents/resident-label.util';
import type { KitResident } from '../residents/resident-lookup';

const DEFAULT_EXPIRY_DAYS = 90;
const MAX_EXPIRY_DAYS = 3_650;
const INLINE_RECORD_LIMIT = 5;

export type ReplyLanguage = 'english' | 'taglish';

export type KnownDataIntent =
  | { kind: 'due_bills'; overdueOnly: boolean }
  | { kind: 'on_time_payers' }
  | { kind: 'outstanding_balance' }
  | { kind: 'resident_account'; search: string }
  | { kind: 'expiring_leases'; withinDays: number }
  | { kind: 'vacant_units' }
  | { kind: 'parking_income'; period: ParkingPeriod }
  | { kind: 'attention' };

export interface KnownDataAsk {
  intent: KnownDataIntent;
  plan: DataPlan;
  language: ReplyLanguage;
}

const TAGALOG_WORDS =
  /\b(?:ako|ano|ang|ba|bakante|bayad|gumawa|hindi|kailan|kanino|ko|magkano|mayroon|mga|mo|natin|ngayon|niya|paki|po|pwede|sa|sino|utang|wala|yung)\b/i;
const RECORD_FOLLOW_UP =
  /^(?:base|based)\s+(?:sa|on)\s+(?:the\s+)?system|^(?:from|galing sa)\s+(?:the\s+)?(?:records|system)/i;
const MODEL_QUESTION =
  /\b(?:ai\s+model|language\s+model|llm|underlying\s+model|model\s+(?:are|is|powers?|ginagamit)|powered\s+by|chatgpt|deepseek|openai|anthropic|gemini)\b/i;
const IDENTITY_QUESTION =
  /\b(?:who\s+(?:created|made|built|developed|manages?|owns?)\s+you|who\s+are\s+you|what(?:'s|\s+is)\s+(?:the\s+)?company\s+name|your\s+(?:creator|company)|sino\s+(?:ang\s+)?(?:gumawa|nag-?build|developer)|anong\s+(?:pangalan\s+ng\s+)?company)\b/i;
/** "How do I…", "where is…": a question about using the app, which the router sends to the guides. */
const HOW_TO_QUESTION =
  /^\s*(?:how\s+(?:do|can|should|would)\s+(?:i|we|you)\b|how\s+to\b|where\s+(?:do|can|is|are)\b|what\s+does\b|paano\b|saan\b)/i;
const DOCUMENT_REQUEST =
  /\b(?:build|create|document|download|excel|export|file|make|pdf|spreadsheet|xlsx)\b/i;
/**
 * Writing for the user: a draft, a rewrite, a message to send. Those need the
 * model, even when they name a late tenant or a bill.
 */
const WRITING_REQUEST =
  /\b(?:draft|write|compose|rewrite|re-?word|rephrase|paraphrase|polish|proofread|translate|template|letter|message|reminder|notice|e-?mail|sms|text|memo|announcement|reply|polite(?:ly)?|friendly|firm(?:ly)?|gentle|gently|isulat|sulatan|paalala|mensahe)\b/i;

/**
 * "What's urgent today?", "what needs my attention", "ano ang dapat kong asikasuhin": today's
 * priorities, answered from the same attention query as the Dashboard's morning brief.
 */
const ATTENTION_QUESTION =
  /\b(?:urgent|urgently|priorit(?:y|ies|ise|ize)|needs?\s+(?:my\s+|your\s+|our\s+)?attention|attention\s+today|look\s+out\s+for|watch\s+out\s+for|worry\s+about|on\s+my\s+plate|morning\s+brief|today['’]?s\s+brief|what\s+should\s+(?:i|we)\s+(?:look\s+at|focus\s+on|check|handle|do)\s+(?:first|today)|asikasuhin|dapat\s+kong\s+(?:tingnan|unahin|asikasuhin)|kailangan\s+kong\s+(?:tingnan|unahin|asikasuhin))\b/i;

/** Asking how to reach support: Kit may then point to Icarus.Automation. */
const SUPPORT_QUESTION =
  /\b(?:support|customer\s+service|help\s*desk|contact\s+(?:you|someone|icarus|the\s+team)|talk\s+to\s+(?:a\s+)?(?:person|human|someone)|report\s+(?:a\s+)?(?:bug|problem|issue)|icarus)\b/i;

/** "Parking income today", "magkano ang kinita ng parking": the money the gate and the passes took. */
const PARKING_MONEY =
  /\b(?:income|revenue|collect(?:ed|ions?)?|earn(?:ed|ings?)?|made|sales?|kita|kinita|benta|nakolekta)\b/i;
const PARKING_PERIOD_WORDS: readonly [RegExp, ParkingPeriod][] = [
  [/\b(?:yesterday|kahapon)\b/i, 'yesterday'],
  [/\bthis\s+week\b|\bngayong\s+linggo\b/i, 'this_week'],
  [/\bthis\s+month\b|\bngayong\s+buwan\b/i, 'this_month'],
  [/\b(?:today|ngayon|so\s+far)\b/i, 'today'],
];
/** Any other time phrase: a range only the router can read. */
const OTHER_PERIOD = new RegExp(
  String.raw`\b(?:last|past|previous|next|since|between|from)\b|\b(?:days?|weeks?|months?|years?)\b|\d|${MONTH_NAME_PATTERN.source}`,
  'i',
);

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

export function knownDataAsk(content: string, history: ChatMessage[]): KnownDataAsk | null {
  const direct = detectKnownDataAsk(content);
  if (direct) return direct;
  if (!RECORD_FOLLOW_UP.test(content.trim())) return null;

  for (let index = history.length - 1; index >= 0; index -= 1) {
    const message = history[index];
    if (message.role !== 'user') continue;
    const previous = detectKnownDataAsk(message.content);
    if (previous) return { ...previous, language: replyLanguage(content) };
  }
  return null;
}

export function renderKnownDataReply(
  intent: KnownDataIntent,
  result: DatasetResult,
  language: ReplyLanguage,
): string {
  switch (intent.kind) {
    case 'due_bills':
      return dueBillsReply(result, intent.overdueOnly, language);
    case 'on_time_payers':
      return onTimePayersReply(result, language);
    case 'outstanding_balance':
      return outstandingBalanceReply(result, language);
    case 'resident_account':
      return residentAccountReply(result, intent.search, language);
    case 'expiring_leases':
      return expiringLeasesReply(result, intent.withinDays, language);
    case 'vacant_units':
      return vacantUnitsReply(result, language);
    case 'parking_income':
      return parkingIncomeReply(result, intent.period, language);
    case 'attention':
      return attentionReply(result, language);
  }
}

/**
 * The rows a canned reply states, so its chips are only records it used. The
 * due-bills reply totals every row; the lists show their first few.
 */
export function knownReplyRows(intent: KnownDataIntent, result: DatasetResult): DatasetRow[] {
  switch (intent.kind) {
    case 'due_bills':
    case 'outstanding_balance':
    case 'parking_income':
    case 'attention':
      return result.rows;
    case 'resident_account': {
      const payments = result.rows.filter(isPaymentRow).slice(0, INLINE_RECORD_LIMIT);
      return result.rows[0] ? [result.rows[0], ...payments.filter((row) => row !== result.rows[0])] : [];
    }
    case 'on_time_payers':
    case 'expiring_leases':
    case 'vacant_units':
      return result.rows.slice(0, INLINE_RECORD_LIMIT);
  }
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

function detectKnownDataAsk(content: string): KnownDataAsk | null {
  const language = replyLanguage(content);
  const normalized = content.trim();
  // Shortcuts take plain lookups only: files, how-tos and writing go to the router.
  if (DOCUMENT_REQUEST.test(normalized) || HOW_TO_QUESTION.test(normalized) || WRITING_REQUEST.test(normalized)) {
    return null;
  }
  const lower = normalized.toLocaleLowerCase();

  if (/\bparking\b/i.test(normalized) && PARKING_MONEY.test(normalized)) {
    const period = readParkingPeriod(normalized);
    if (!period) return null;
    return {
      language,
      intent: { kind: 'parking_income', period },
      plan: { topic: 'in_scope', shape: null, dataset: 'parking_summary', params: { period } },
    };
  }

  const residentName = extractResidentName(normalized);
  const asksResidentAccount =
    /\b(?:balance|payment\s+history|payments?|account|ledger|bayad|utang)\b/i.test(normalized) &&
    /\b(?:balance|payment\s+history|history|ledger|utang)\b/i.test(normalized);
  if (residentName && asksResidentAccount) {
    return {
      language,
      intent: { kind: 'resident_account', search: residentName },
      plan: {
        topic: 'in_scope',
        shape: null,
        dataset: 'resident_account',
        params: { search: residentName },
      },
    };
  }

  if (
    /\b(?:who|which\s+(?:residents?|tenants?)|sino)\b/i.test(normalized) &&
    (/(?:pay|pays|paying|paid|nagbabayad)\s+(?:nang\s+)?(?:on\s+time|early|maaga)/i.test(normalized) ||
      /(?:on\s+time|maaga)\s+(?:magbayad|bayad|payer)/i.test(normalized))
  ) {
    return {
      language,
      intent: { kind: 'on_time_payers' },
      plan: { topic: 'in_scope', shape: null, dataset: 'on_time_payers', params: {} },
    };
  }

  if (
    /\b(?:outstanding|unpaid|open|natitirang|kabuuang)\b/i.test(normalized) &&
    /\b(?:total|balance|how\s+much|magkano|amount|halaga)\b/i.test(normalized)
  ) {
    return {
      language,
      intent: { kind: 'outstanding_balance' },
      plan: { topic: 'in_scope', shape: null, dataset: 'outstanding_balance', params: {} },
    };
  }

  if (
    /\b(?:bill|bills|resident|residents|tenant|tenants|who|sino|kanino)\b/i.test(normalized) &&
    /\b(?:due|overdue|past\s+due|late|delinquent|utang)\b/i.test(normalized)
  ) {
    const hasOverdue = /\b(?:overdue|past\s+due|late|delinquent)\b/i.test(normalized);
    const combinesDueAndOverdue = /\bdue\s+(?:or|and|o|at)\s+overdue\b/i.test(normalized);
    const overdueOnly = hasOverdue && !combinesDueAndOverdue && !/\bdue\s+bills?\b/i.test(lower);
    return {
      language,
      intent: { kind: 'due_bills', overdueOnly },
      plan: {
        topic: 'in_scope',
        shape: null,
        dataset: 'unpaid_bills',
        params: overdueOnly ? { overdueOnly: true } : { minDaysOverdue: 0 },
      },
    };
  }

  if (
    /\b(?:lease|leases|contract|contracts|renewal|renewals|kontrata)\b/i.test(normalized) &&
    /\b(?:expir|ending|ends|renewal|soon|malapit|matatapos)\w*/i.test(normalized)
  ) {
    const withinDays = readHorizonDays(normalized, MAX_EXPIRY_DAYS) ?? DEFAULT_EXPIRY_DAYS;
    return {
      language,
      intent: { kind: 'expiring_leases', withinDays },
      plan: {
        topic: 'in_scope',
        shape: null,
        dataset: 'leases',
        params: { status: 'active', withinDays },
      },
    };
  }

  if (ATTENTION_QUESTION.test(normalized)) {
    return {
      language,
      intent: { kind: 'attention' },
      plan: { topic: 'in_scope', shape: null, dataset: ATTENTION_DATASET_ID, params: {} },
    };
  }

  if (
    /\b(?:unit|units|room|rooms|apartment|apartments)\b/i.test(normalized) &&
    /\b(?:vacant|empty|available|unoccupied|bakante|walang\s+(?:resident|tenant))\b/i.test(normalized)
  ) {
    return {
      language,
      intent: { kind: 'vacant_units' },
      plan: {
        topic: 'in_scope',
        shape: null,
        dataset: 'units',
        params: { scope: 'active', occupancy: 'vacant' },
      },
    };
  }

  return null;
}

/** Today when no time is named; null for any range but the four Kit reads itself. */
function readParkingPeriod(content: string): ParkingPeriod | null {
  let rest = content;
  const found: ParkingPeriod[] = [];
  for (const [pattern, period] of PARKING_PERIOD_WORDS) {
    if (!pattern.test(rest)) continue;
    found.push(period);
    rest = rest.replace(pattern, ' ');
  }
  if (found.length > 1 || OTHER_PERIOD.test(rest)) return null;
  return found[0] ?? 'today';
}

function extractResidentName(content: string): string | null {
  const possessive = /^(?:(?:what(?:'s|\s+is)|show\s+me|tell\s+me|check)\s+)?([\p{L}][\p{L} .'-]{1,79}?)(?:'s|’s)\s+(?:balance|payment\s+history|account|ledger)\b/iu.exec(
    content,
  );
  if (possessive) return cleanResidentName(possessive[1]);

  const afterPreposition = /\b(?:for|of|ni|kay)\s+(?:(?:resident|tenant)\s+)?([\p{L}][\p{L} .'-]{1,79}?)(?=\s+(?:at|and)\b|[?.!]|$)/iu.exec(
    content,
  );
  return afterPreposition ? cleanResidentName(afterPreposition[1]) : null;
}

function cleanResidentName(value: string): string | null {
  const cleaned = value.trim().replace(/\s+/g, ' ').replace(/^(?:the\s+)?(?:resident|tenant)\s+/i, '');
  return cleaned.length > 0 && cleaned.length <= 80 ? cleaned : null;
}

function dueBillsReply(
  result: DatasetResult,
  overdueOnly: boolean,
  language: ReplyLanguage,
): string {
  if (result.rows.length === 0) {
    if (language === 'taglish') {
      return overdueOnly
        ? 'Walang overdue bill sa live records ngayon.'
        : 'Walang due o overdue bill sa live records ngayon.';
    }
    return overdueOnly
      ? 'There are no overdue bills in the live records right now.'
      : 'There are no due or overdue bills in the live records right now.';
  }

  const residents = summarizeDueResidents(result.rows);
  const exactTotal = result.truncated
    ? null
    : result.rows.reduce((total, row) => total + numberValue(row, 'balance'), 0);
  const scope = overdueOnly ? 'overdue' : 'due or overdue';
  const intro = result.truncated
    ? language === 'taglish'
      ? `Ang unang ${result.rows.length} ${scope} bills ay para sa hindi bababa sa ${residents.length} tenant${residents.length === 1 ? '' : 's'}:`
      : `The first ${result.rows.length} ${scope} bills involve at least ${residents.length} tenant${residents.length === 1 ? '' : 's'}:`
    : language === 'taglish'
      ? `May ${residents.length} tenant${residents.length === 1 ? '' : 's'} na may ${result.rows.length} ${scope} bill${result.rows.length === 1 ? '' : 's'} na may total na ${money(exactTotal ?? 0)}:`
      : `${residents.length} tenant${residents.length === 1 ? '' : 's'} ${residents.length === 1 ? 'has' : 'have'} ${result.rows.length} ${scope} bill${result.rows.length === 1 ? '' : 's'} totaling ${money(exactTotal ?? 0)}:`;

  const lines = residents.map((resident) => {
    const timing = resident.maxDaysOverdue === 0
      ? 'due today'
      : `${resident.maxDaysOverdue} days overdue`;
    const units = [...resident.unitNos].sort();
    const unitLabel = units.length === 1 ? `Unit ${units[0]}` : `Units ${units.join(', ')}`;
    return `- **${resident.residentName}, ${unitLabel}:** ${resident.billCount} bill${resident.billCount === 1 ? '' : 's'}, ${money(resident.balance)} outstanding; oldest due ${dateValue(resident.oldestBill, 'dueDate')} (${timing})`;
  });
  if (result.truncated || result.rows.length > INLINE_RECORD_LIMIT) {
    lines.push(
      language === 'taglish'
        ? 'Pwede kong i-export sa Excel ang buong bill list.'
        : 'I can export the full bill list to Excel.',
    );
  }
  return [intro, ...lines].join('\n');
}

interface DueResidentSummary {
  residentName: string;
  unitNos: Set<string>;
  billCount: number;
  balance: number;
  oldestBill: DatasetRow;
  maxDaysOverdue: number;
}

function summarizeDueResidents(rows: DatasetRow[]): DueResidentSummary[] {
  const residents = new Map<string, DueResidentSummary>();
  for (const row of rows) {
    const residentName = textValue(row, 'residentName');
    const daysOverdue = numberValue(row, 'daysOverdue');
    const summary = residents.get(residentName) ?? {
      residentName,
      unitNos: new Set<string>(),
      billCount: 0,
      balance: 0,
      oldestBill: row,
      maxDaysOverdue: Number.NEGATIVE_INFINITY,
    };
    summary.unitNos.add(textValue(row, 'unitNo'));
    summary.billCount += 1;
    summary.balance += numberValue(row, 'balance');
    if (daysOverdue > summary.maxDaysOverdue) {
      summary.oldestBill = row;
      summary.maxDaysOverdue = daysOverdue;
    }
    residents.set(residentName, summary);
  }
  return [...residents.values()];
}

function onTimePayersReply(result: DatasetResult, language: ReplyLanguage): string {
  const definition = language === 'taglish'
    ? 'Ang “pays on time” dito ay fully paid on or before the due date ang bawat bill sa bawat isa sa huling 3 buwan.'
    : '“Pays on time” means every bill in each of the last 3 months was fully paid on or before its due date.';
  if (result.rows.length === 0) {
    return language === 'taglish'
      ? `${definition} Walang tenant na pasok sa definition na iyon ngayon.`
      : `${definition} No tenant meets that definition right now.`;
  }

  const intro = language === 'taglish'
    ? `${definition} ${result.rows.length}${result.truncated ? '+' : ''} tenant${result.rows.length === 1 ? '' : 's'} ang pasok:`
    : `${definition} ${result.rows.length}${result.truncated ? '+' : ''} tenant${result.rows.length === 1 ? '' : 's'} meet${result.rows.length === 1 ? 's' : ''} it:`;
  const lines = result.rows.slice(0, INLINE_RECORD_LIMIT).map(
    (row) =>
      `- **${textValue(row, 'residentName')}, Unit ${textValue(row, 'unitNo')}:** ${numberValue(row, 'billsReviewed')} bills totaling ${money(numberValue(row, 'amountPaid'))}; latest bill due ${dateValue(row, 'latestDueDate')} and paid ${dateValue(row, 'latestPaidOn')}`,
  );
  if (result.truncated || result.rows.length > INLINE_RECORD_LIMIT) {
    lines.push(language === 'taglish' ? 'Pwede kong i-export ang buong listahan.' : 'I can export the full list.');
  }
  return [intro, ...lines].join('\n');
}

const PARKING_WHEN: Record<ReplyLanguage, Record<ParkingPeriod, string>> = {
  english: { today: 'today', yesterday: 'yesterday', this_week: 'this week', this_month: 'this month', custom: '' },
  taglish: {
    today: 'ngayong araw',
    yesterday: 'kahapon',
    this_week: 'ngayong linggo',
    this_month: 'ngayong buwan',
    custom: '',
  },
};

/**
 * Parking money in Parking Overview's own terms: Collected is the paid exit
 * fees, so today's figure is its "Collected today". Pass payments are said
 * apart, because that card leaves them out.
 */
function parkingIncomeReply(result: DatasetResult, period: ParkingPeriod, language: ReplyLanguage): string {
  const row = result.rows[0];
  const when = PARKING_WHEN[language][period] || `for ${textValue(row ?? {}, 'period')}`;
  const isToday = period === 'today';
  const exits = row ? numberValue(row, 'paidExits') : 0;
  const collected = money(row ? numberValue(row, 'collected') : 0);
  const plural = exits === 1 ? '' : 's';

  const gate =
    language === 'taglish'
      ? exits === 0
        ? `Wala pang paid exit ${when}, kaya ${collected} pa ang na-collect ng parking.`
        : `Naka-collect ang parking ng **${collected}** ${when} sa mga property mo, mula sa ${exits} paid exit${plural}, cash at non-cash.`
      : exits === 0
        ? `No vehicle has paid at the gate ${when}, so parking has collected ${collected}.`
        : `Parking collected **${collected}** ${when} across your properties, from ${exits} paid exit${plural}, cash and non-cash.`;
  const overview = !isToday
    ? ''
    : language === 'taglish'
      ? ' Ito ang Collected today sa Parking Overview.'
      : " That's the Collected today figure on Parking Overview.";
  return `${gate}${overview}${row ? passPaymentsLine(row, isToday, language) : ''}`;
}

function passPaymentsLine(row: DatasetRow, isToday: boolean, language: ReplyLanguage): string {
  const count = numberValue(row, 'passPaymentCount');
  const refunds = numberValue(row, 'passRefunds');
  if (count === 0 && refunds === 0) return '';

  const plural = count === 1 ? '' : 's';
  const leftOut = isToday ? 'Collected today' : language === 'taglish' ? 'figure na iyan' : 'that figure';
  if (language === 'taglish') {
    const less = refunds > 0 ? `, bawas ang ${money(refunds)} na refund` : '';
    return count === 0
      ? ` May ${money(refunds)} na pass refund din, na hindi kasama sa ${leftOut}.`
      : ` Hiwalay pa ang ${money(numberValue(row, 'passPayments'))} mula sa ${count} monthly pass payment${plural}${less}, na hindi kasama sa ${leftOut}.`;
  }
  const less = refunds > 0 ? `, less ${money(refunds)} in refunds` : '';
  return count === 0
    ? ` Pass refunds of ${money(refunds)} were recorded too, which ${leftOut} leaves out.`
    : ` Monthly pass payments add ${money(numberValue(row, 'passPayments'))} from ${count} payment${plural}${less}, which ${leftOut} leaves out.`;
}

function outstandingBalanceReply(result: DatasetResult, language: ReplyLanguage): string {
  const row = result.rows[0];
  if (!row) {
    return language === 'taglish'
      ? 'Walang open bill sa live records ngayon, kaya wala kang outstanding balance.'
      : 'There are no open bills in the live records right now, so nothing is outstanding.';
  }
  const balance = money(numberValue(row, 'balance'));
  const billCount = numberValue(row, 'billCount');
  const residentCount = numberValue(row, 'residentCount');
  const asOf = dateValue(row, 'asOf');
  const oldest = row.oldestDueDate instanceof Date
    ? language === 'taglish'
      ? ` Ang pinakamatandang open bill ay due noong ${dateValue(row, 'oldestDueDate')} (${numberValue(row, 'oldestDaysOverdue')} days overdue).`
      : ` The oldest open bill was due ${dateValue(row, 'oldestDueDate')} (${numberValue(row, 'oldestDaysOverdue')} days overdue).`
    : '';
  return language === 'taglish'
    ? `Ang total outstanding balance ay **${balance}** across ${billCount} open bill${billCount === 1 ? '' : 's'} para sa ${residentCount} tenant${residentCount === 1 ? '' : 's'}, as of ${asOf}.${oldest}`
    : `The total outstanding balance is **${balance}** across ${billCount} open bill${billCount === 1 ? '' : 's'} for ${residentCount} tenant${residentCount === 1 ? '' : 's'}, as of ${asOf}.${oldest}`;
}

function residentAccountReply(
  result: DatasetResult,
  search: string,
  language: ReplyLanguage,
): string {
  const row = result.rows[0];
  if (!row) return noMatchReply(search, language);
  const residentName = textValue(row, 'residentName');
  const unitNo = textValue(row, 'unitNo');
  const balance = money(numberValue(row, 'currentBalance'));
  const balanceAsOf = dateValue(row, 'balanceAsOf');
  const intro = language === 'taglish'
    ? `Ang current balance ni **${residentName}**, Unit ${unitNo}, ay **${balance}** as of ${balanceAsOf}.`
    : `**${residentName}**, Unit ${unitNo}, has a current balance of **${balance}** as of ${balanceAsOf}.`;
  const payments = result.rows.filter(isPaymentRow);
  if (payments.length === 0) {
    return language === 'taglish'
      ? `${intro} Wala pang confirmed payment history sa records.`
      : `${intro} There is no confirmed payment history on record yet.`;
  }

  const label = language === 'taglish' ? 'Pinakahuling payments:' : 'Most recent payments:';
  const lines = payments.slice(0, INLINE_RECORD_LIMIT).map(
    (payment) =>
      `- **${dateValue(payment, 'paidOn')}:** ${money(numberValue(payment, 'paymentAmount'))} for ${textValue(payment, 'billType')} (${textValue(payment, 'method')}), bill due ${dateValue(payment, 'billDueDate')}`,
  );
  if (result.truncated || payments.length > INLINE_RECORD_LIMIT) {
    lines.push(
      language === 'taglish'
        ? 'Pwede kong i-export ang mas mahabang payment history.'
        : 'I can export a longer payment history.',
    );
  }
  return [intro, label, ...lines].join('\n');
}

/**
 * Today's attention list, item for item as the morning brief lists it, one
 * numbered list per property. A property with nothing listed says it is clear.
 */
function attentionReply(result: DatasetResult, language: ReplyLanguage): string {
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

function expiringLeasesReply(
  result: DatasetResult,
  withinDays: number,
  language: ReplyLanguage,
): string {
  if (result.rows.length === 0) {
    return language === 'taglish'
      ? `Walang active lease na mag-e-expire sa susunod na ${withinDays} days.`
      : `No active lease expires in the next ${withinDays} days.`;
  }
  const intro = language === 'taglish'
    ? `May ${result.rows.length}${result.truncated ? '+' : ''} active lease${result.rows.length === 1 ? '' : 's'} na mag-e-expire sa susunod na ${withinDays} days:`
    : `${result.rows.length}${result.truncated ? '+' : ''} active lease${result.rows.length === 1 ? '' : 's'} expire${result.rows.length === 1 ? 's' : ''} in the next ${withinDays} days:`;
  const lines = result.rows.slice(0, INLINE_RECORD_LIMIT).map(
    (row) =>
      `- **${textValue(row, 'residentName')}, Unit ${textValue(row, 'unitNo')}:** ends ${dateValue(row, 'endDate')} (${numberValue(row, 'daysToEnd')} days), monthly rent ${money(numberValue(row, 'monthlyRent'))}`,
  );
  if (result.truncated || result.rows.length > INLINE_RECORD_LIMIT) {
    lines.push(language === 'taglish' ? 'Pwede kong i-export ang buong listahan.' : 'I can export the full list.');
  }
  return [intro, ...lines].join('\n');
}

function vacantUnitsReply(result: DatasetResult, language: ReplyLanguage): string {
  if (result.rows.length === 0) {
    return language === 'taglish'
      ? 'Walang vacant active unit sa live records ngayon.'
      : 'There are no vacant active units in the live records right now.';
  }
  const intro = language === 'taglish'
    ? `May ${result.rows.length}${result.truncated ? '+' : ''} vacant active unit${result.rows.length === 1 ? '' : 's'}:`
    : `There ${result.rows.length === 1 ? 'is' : 'are'} ${result.rows.length}${result.truncated ? '+' : ''} vacant active unit${result.rows.length === 1 ? '' : 's'}:`;
  const lines = result.rows.slice(0, INLINE_RECORD_LIMIT).map(
    (row) =>
      `- **${textValue(row, 'propertyName')}, Unit ${textValue(row, 'unitNo')}:** ${textValue(row, 'floor')}, asking rent ${money(numberValue(row, 'askingRent'))}`,
  );
  if (result.truncated || result.rows.length > INLINE_RECORD_LIMIT) {
    lines.push(language === 'taglish' ? 'Pwede kong i-export ang buong listahan.' : 'I can export the full list.');
  }
  return [intro, ...lines].join('\n');
}

/** A row of a tenant's account that is one confirmed payment. */
function isPaymentRow(row: DatasetRow): boolean {
  return row.paidOn instanceof Date && typeof row.paymentAmount === 'number';
}

function textValue(row: DatasetRow, key: string): string {
  const value = row[key];
  return value === null || value === undefined || value === '' ? 'Not recorded' : String(value);
}

function numberValue(row: DatasetRow, key: string): number {
  const value = row[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function dateValue(row: DatasetRow, key: string): string {
  const value = row[key];
  return value instanceof Date ? formatValue(value, 'date') : 'not recorded';
}

function money(value: number): string {
  return formatValue(value, 'money');
}
