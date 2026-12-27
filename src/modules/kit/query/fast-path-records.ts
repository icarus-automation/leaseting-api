import { AuditAction, MaintenanceRequestStatus, PaymentSubmissionStatus, SoaSmsStatus } from '@prisma/client';

import type { AuditArea } from '../../audit-events/audit-areas';
import { readNamedDayPhrase, readWeekPhrase } from './date-phrase.util';
import {
  ParseState,
  escapeRegExp,
  has,
  matchAmounts,
  matchBillType,
  matchEnum,
  matchWindow,
  take,
} from './fast-path-state';

/**
 * Keyword parsers for the record lists: statements, the audit log, work
 * orders and payment submissions. Anything they do not recognise is left in
 * the residue for the model.
 */

const SOA_NUMBER = /\bsoa[\s-]*(20\d{2})[\s-]*(\d{1,6})\b/i;
const SOA_NUMBER_DIGITS = 4;

const SMS_STATUS_WORDS: [RegExp, SoaSmsStatus][] = [
  [/\b(?:(?:sms|texts?) failed|failed (?:sms|texts?)|failed)\b/i, SoaSmsStatus.FAILED],
  [/\b(?:not (?:yet )?(?:sent|texted)|unsent)\b/i, SoaSmsStatus.NOT_SENT],
  [/\b(?:sent|texted)\b/i, SoaSmsStatus.SENT],
];

/** More specific areas first: "tenant documents" is documents, not tenants. */
const AUDIT_AREA_WORDS: [RegExp, AuditArea][] = [
  [/\bdocuments?\b/i, 'documents'],
  [/\b(?:building notices?|announcements?)\b/i, 'announcements'],
  [/\b(?:onboardings?|move-?ins?)\b/i, 'onboarding'],
  [/\bparking\b/i, 'parking'],
  [/\b(?:team|staff|members?|invit(?:e|es|ation|ations)|roles?|permissions?)\b/i, 'team'],
  [/\b(?:tenants?|residents?)\b/i, 'tenants'],
  [/\b(?:leases?|contracts?)\b/i, 'leases'],
  [/\bbills?\b/i, 'bills'],
  [/\bpayments?\b/i, 'payments'],
  [/\bpropert(?:y|ies)\b/i, 'properties'],
  [/\bunits?\b/i, 'units'],
  [/\b(?:work orders?|maintenance|repairs?)\b/i, 'maintenance'],
  [/\bsettings?\b/i, 'settings'],
];

const BY_PERSON = /\bby ([a-z][a-z.'-]+(?: [a-z][a-z.'-]+)?)/i;
const DID_PERSON = /\bdid (?:the |a )?([a-z][a-z.'-]+)\b/i;
const POSSESSIVE_ACTOR = /\b([a-z][a-z.'-]+)'s (?:changes|actions|edits|activity|updates)\b/i;

/**
 * A parking-pass hourly or daily price is a rate plan. The log stores the
 * plan name and "rates", not the peso amount, so the amount must not become
 * a required word.
 */
const RATE_PLAN_QUERY = /\b(?:rate\s+plans?|hourly\s+rates?|per\s+hour)\b/i;

const VOID_WORD = /\bvoid(?:ed|ing|s)?\b/i;

/**
 * An attendant charging another plan than the best rate at Vehicle Out: the
 * log names it PARKING_RATE_OVERRIDDEN, which no stored word says as "override".
 */
const OVERRIDE_QUERY =
  /\b(?:overrid(?:e|es|den|ing)|overrode|(?:rate|plan)\s+switch(?:es|ed)?|switch(?:ed|es|ing)?\s+(?:the\s+)?(?:rate\s+)?plans?)\b/i;

/** Words that are not a second person when "what did Maria …" is read. */
const NOT_A_NAME = new Set([
  'about', 'action', 'actions', 'activity', 'attendant', 'attendants', 'car', 'cars', 'come', 'document',
  'documents', 'done', 'edit', 'edited', 'edits', 'entry', 'entries', 'exit', 'exits', 'gate', 'hour', 'hours',
  'hourly', 'how', 'invitation', 'override', 'overrides', 'overridden', 'overrode', 'switch', 'switched',
  'invitations', 'invite', 'invites', 'member', 'members', 'onboarding', 'parking', 'pass', 'passes',
  'per', 'permission', 'permissions', 'plan', 'plans', 'property', 'properties', 'rate', 'rates',
  'regarding', 'repair', 'repairs', 'role', 'roles', 'setting', 'settings', 'staff', 'take', 'team',
  'took', 'update', 'updated', 'updates', 'void', 'voided', 'voiding', 'voids', 'was', 'week', 'were', 'why',
]);

const AUDIT_NOISE = /\b(?:why|how|come|was|were|actions?|edits?|edited|updates?|updated|entries|entry|take|took|done)\b/i;

/** "not started" before "started", "being fixed" before "fixed". */
const WORK_ORDER_STATUS_WORDS: [RegExp, MaintenanceRequestStatus][] = [
  [/\b(?:open|new|pending|unresolved|not (?:yet )?started|unassigned)\b/i, MaintenanceRequestStatus.OPEN],
  [/\b(?:in progress|ongoing|started|being (?:fixed|worked on|repaired))\b/i, MaintenanceRequestStatus.IN_PROGRESS],
  [/\b(?:resolved|done|fixed|closed|completed?|finished|repaired)\b/i, MaintenanceRequestStatus.RESOLVED],
  [/\b(?:cancell?ed|called off)\b/i, MaintenanceRequestStatus.CANCELLED],
];

const SUBMISSION_STATUS_WORDS: [RegExp, PaymentSubmissionStatus][] = [
  [
    /\b(?:pending|for review|to review|needs? review|waiting|awaiting|unreviewed)\b/i,
    PaymentSubmissionStatus.PENDING_REVIEW,
  ],
  [/\b(?:approved|accepted|confirmed)\b/i, PaymentSubmissionStatus.APPROVED],
  [/\b(?:rejected|declined|denied)\b/i, PaymentSubmissionStatus.REJECTED],
  [/\b(?:cancell?ed|withdrawn)\b/i, PaymentSubmissionStatus.CANCELLED],
];

const REFERENCE = /\bref(?:erence)?(?:\s*(?:no\.?|number|#))?\s*[:#]?\s*([a-z0-9-]{4,})\b/i;

/** Words that only say what a submission is: the paid-on window carries the meaning. */
const SUBMISSION_VERBS = /\b(?:paid|sent|submitted|uploaded)\b/i;

export function parseSoa(state: ParseState, today: Date): void {
  const soaNo = take(state, SOA_NUMBER);
  if (soaNo) state.raw.soaNo = `SOA-${soaNo[1]}-${soaNo[2].padStart(SOA_NUMBER_DIGITS, '0')}`;
  matchEnum(state, SMS_STATUS_WORDS, 'smsStatus');
  matchWindow(state, today, 'statementFrom', 'statementTo');
}

export function parseAuditEvents(state: ParseState, today: Date, filler: ReadonlySet<string>): void {
  matchAuditWhen(state, today);

  // Before the rate plan words: "rate plan overrides" are gate exits, not plan edits.
  const aboutOverride = parseOverrideQuery(state);
  const aboutRatePlan = !aboutOverride && parseRatePlanQuery(state);
  if (!aboutOverride && !aboutRatePlan) {
    parseVoidQuery(state);
    if (!state.raw.action) parseRoleQuery(state);
  }

  // "staff actions" means changes a staff member made, not the team area.
  blankAll(state, /\bstaff (?:actions?|changes?|activity)\b/i);
  if (!state.raw.area) matchEnum(state, AUDIT_AREA_WORDS, 'area');
  takeActor(state, filler);
  blankAll(state, AUDIT_NOISE);
}

function matchAuditWhen(state: ParseState, today: Date): void {
  const week = readWeekPhrase(state.text, today);
  const day = week ? null : readNamedDayPhrase(state.text, today);
  const matched = week ?? day;
  if (matched) {
    take(state, new RegExp(escapeRegExp(matched.phrase), 'i'));
    state.raw.from = matched.from;
    state.raw.to = matched.to;
    return;
  }
  matchWindow(state, today, 'from', 'to');
}

function parseRatePlanQuery(state: ParseState): boolean {
  if (!RATE_PLAN_QUERY.test(state.text)) return false;

  const words: string[] = [];
  if (/\bhourly\b/i.test(state.text) || /\bper\s+hour\b/i.test(state.text)) words.push('hourly');
  if (/\brate\s+plans?\b/i.test(state.text)) words.push('rate', 'plan');
  else words.push('rate');

  state.raw.area = 'settings';
  state.raw.target = words.join(' ');

  blankAll(state, /\bper\s+(?:hour|day|week|month)\b/i);
  blankAll(state, /\brate\s+plans?\b/i);
  blankAll(state, /\b(?:hourly|daily|weekly|monthly)\b/i);
  blankAll(state, /\brates?\b/i);
  blankAll(state, /\bplans?\b/i);
  blankAll(state, /\bparking\s+pass(?:es)?\b/i);
  blankAll(state, /\bparking\b/i);
  blankAll(state, /\b(?:cars?|motorcycles?|trucks?|vehicles?)\b/i);
  blankAll(state, /\b(?:hours?|hrs?)\b/i);
  blankAll(state, /\bper\b/i);
  blankAll(state, /\bpass(?:es)?\b/i);
  blankAll(state, /\b(?:pesos?|php)\b/i);
  blankAll(state, /\bstaff\b/i);
  blankAll(state, /\b\d{1,3}(?:,\d{3})*(?:\.\d+)?\b/);
  return true;
}

function parseOverrideQuery(state: ParseState): boolean {
  if (!has(state, OVERRIDE_QUERY)) return false;
  state.raw.action = AuditAction.PARKING_RATE_OVERRIDDEN;
  state.raw.area = 'parking';

  blankAll(state, OVERRIDE_QUERY);
  blankAll(state, /\bvehicle\s+out\b/i);
  blankAll(state, /\b(?:best\s+)?rates?\b/i);
  blankAll(state, /\bplans?\b/i);
  blankAll(state, /\b(?:parking|exits?|gate|terminals?|attendants?)\b/i);
  return true;
}

function parseVoidQuery(state: ParseState): void {
  if (!has(state, VOID_WORD)) return;
  state.raw.action = AuditAction.PAYMENT_VOIDED;
  state.raw.area = 'payments';
  has(state, /\bpayments?\b/i);
}

function parseRoleQuery(state: ParseState): void {
  const permission = has(state, /\bpermissions?\b/i);
  const role = has(state, /\broles?\b/i);
  if (!permission && !role) return;
  state.raw.area = 'team';
  if (!state.raw.target) state.raw.target = permission ? 'permission' : 'role';
  has(state, /\b(?:edits?|edited|updates?|updated)\b/i);
}

function takeActor(state: ParseState, filler: ReadonlySet<string>): void {
  const by = take(state, BY_PERSON);
  if (by) {
    assignActor(state, by[1], filler);
    return;
  }
  takeDidActor(state, filler);
  takePossessiveActor(state, filler);
}

function takeDidActor(state: ParseState, filler: ReadonlySet<string>): void {
  if (state.raw.actor) return;
  const match = DID_PERSON.exec(state.text);
  if (!match) return;
  const name = match[1].toLowerCase();
  if (filler.has(name) || NOT_A_NAME.has(name)) return;
  const rest = state.text.slice((match.index ?? 0) + match[0].length);
  if (hasAnotherName(rest, filler)) return;
  take(state, DID_PERSON);
  state.raw.actor = name;
}

function takePossessiveActor(state: ParseState, filler: ReadonlySet<string>): void {
  if (state.raw.actor) return;
  const match = POSSESSIVE_ACTOR.exec(state.text);
  if (!match || filler.has(match[1].toLowerCase())) return;
  take(state, POSSESSIVE_ACTOR);
  state.raw.actor = match[1].toLowerCase();
}

function assignActor(state: ParseState, name: string, filler: ReadonlySet<string>): void {
  const cleaned = name
    .split(' ')
    .filter((word) => !filler.has(word))
    .join(' ');
  if (cleaned) state.raw.actor = cleaned;
}

function hasAnotherName(text: string, filler: ReadonlySet<string>): boolean {
  return text.split(/[^a-z]+/i).some((word) => {
    const token = word.toLowerCase();
    return token.length >= 2 && !filler.has(token) && !NOT_A_NAME.has(token);
  });
}

function blankAll(state: ParseState, pattern: RegExp): void {
  const once = new RegExp(pattern.source, pattern.flags.replace(/g/g, ''));
  while (take(state, once)) {
    // Each match is blanked, so the next search cannot see it again.
  }
}

export function parseMaintenanceRequests(state: ParseState, today: Date): void {
  matchWindow(state, today, 'createdFrom', 'createdTo');
  matchEnum(state, WORK_ORDER_STATUS_WORDS, 'status');
}

export function parsePaymentSubmissions(state: ParseState, today: Date): void {
  const reference = take(state, REFERENCE);
  if (reference) state.raw.reference = reference[1];
  matchAmounts(state, 'amountMin', 'amountMax');
  matchBillType(state, 'billType');
  matchWindow(state, today, 'paidFrom', 'paidTo');
  matchEnum(state, SUBMISSION_STATUS_WORDS, 'status');
  has(state, SUBMISSION_VERBS);
}
