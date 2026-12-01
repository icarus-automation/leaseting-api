import { MaintenanceRequestStatus, PaymentSubmissionStatus, SoaSmsStatus } from '@prisma/client';

import type { AuditArea } from '../../audit-events/audit-areas';
import { ParseState, has, matchAmounts, matchBillType, matchEnum, matchWindow, take } from './fast-path-state';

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
  matchWindow(state, today, 'from', 'to');
  matchEnum(state, AUDIT_AREA_WORDS, 'area');

  const actor = take(state, BY_PERSON);
  if (!actor) return;
  const name = actor[1]
    .split(' ')
    .filter((word) => !filler.has(word))
    .join(' ');
  if (name) state.raw.actor = name;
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
