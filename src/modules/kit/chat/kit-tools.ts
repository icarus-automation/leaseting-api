import { type StopCondition, type ToolSet, tool } from 'ai';
import { z } from 'zod';

import type { ChatMessage } from '../../../core/ai/ai.types';
import type { Permission } from '../../../core/auth/permissions';
import type { PropertyScope } from '../../../core/auth/property-scope';
import { ATTENTION_DATASET_ID } from '../data/attention.dataset';
import { DATASET_IDS, catalogPrompt, datasetRef } from '../data/dataset-catalog';
import { buildDigest } from '../data/dataset-digest.util';
import type { DatasetResult } from '../data/dataset.types';
import { type KitDataService, type KitReadOutcome, accessDeniedReply } from '../data/kit-data.service';
import type { FindOutcome, UnitHistoryOutcome, UnresolvedProperty } from '../data/kit-lookup';
import { CHAT_ROW_LIMIT } from '../data/row-limits.const';
import type { DocsSection } from '../docs/docs-library.util';
import type { KitDocsService } from '../docs/kit-docs.service';
import { residentLines } from '../residents/resident-label.util';
import type { KitResident } from '../residents/resident-lookup';
import type { KitActionProposalResponse, StagedProposal } from '../actions/kit-action-proposal';
import { type ProposeBillServices, proposeBillTool } from '../actions/propose-bill.tool';
import { type ReplyLanguage, attentionReply } from './kit-known-ask';

/** The most model calls one chat turn makes: lookups, then the reply. */
export const KIT_MAX_STEPS = 6;

/** Guide sections one turn may gather across help lookups. */
const MAX_GUIDE_SECTIONS = 8;

const NAME_MAX = 120;
const UNIT_MAX = 40;
const QUESTION_MAX = 500;

/** What one chat turn's tools found: what the reply may cite and link, and whether a read failed. */
export interface KitToolLog {
  /** Every read that came back, in call order. Chips come only from these. */
  reads: KitReadOutcome[];
  /** Guide sections read for a question about using Leaseting. Unset when none was asked for. */
  guide?: DocsSection[];
  /** A read whose query errored. The turn then ends on the plain failure line, not a guess. */
  failure: { dataset?: string } | null;
  /** The calls made, in order, for the usage log. */
  calls: string[];
  /** Bills proposed this turn. They are saved with the reply, for the user to confirm. */
  proposals: StagedProposal[];
}

export function newToolLog(): KitToolLog {
  return { reads: [], failure: null, calls: [], proposals: [] };
}

/** Who is asking, and where they may look. Every tool reads within it. */
export interface KitToolContext {
  organizationId: string;
  history: ChatMessage[];
  propertyScope: PropertyScope;
  permissions?: readonly Permission[];
  /** Tenants the user picked with @: reads about tenants narrow to them. */
  residents: readonly KitResident[];
  recentResidentIds: readonly string[];
  language: ReplyLanguage;
  /** This conversation's proposals still awaiting the user, oldest first: P1, P2 and so on. */
  openProposals?: readonly KitActionProposalResponse[];
}

export interface KitToolServices extends ProposeBillServices {
  data: Pick<KitDataService, 'read' | 'find' | 'unitHistory'>;
  docs: Pick<KitDocsService, 'sectionsFor'>;
}

const findInput = z.object({
  query: z
    .string()
    .trim()
    .min(1)
    .max(NAME_MAX)
    .describe("A tenant's name, a unit number (like 101 or 4B) or a property name, exactly as the user wrote it."),
  property: z
    .string()
    .trim()
    .min(1)
    .max(NAME_MAX)
    .optional()
    .describe('A property the user named, to narrow tenants and units to it.'),
});

const unitHistoryInput = z.object({
  unit: z.string().trim().min(1).max(UNIT_MAX).describe('The unit number as the user wrote it, like 101 or 4B.'),
  property: z
    .string()
    .trim()
    .min(1)
    .max(NAME_MAX)
    .optional()
    .describe('The property the unit is in, when the user named it or an earlier result showed it.'),
});

const readInput = z.object({
  dataset: z.enum(DATASET_IDS).describe('Which records to read, from the list in this description.'),
  filters: z
    .record(z.string(), z.unknown())
    .optional()
    .describe('That dataset\'s own filters, for example {"status": "ended"}. No names and no ids.'),
  tenant: z
    .string()
    .trim()
    .min(1)
    .max(NAME_MAX)
    .optional()
    .describe('A tenant the question is about, exactly as the user wrote the name.'),
  property: z
    .string()
    .trim()
    .min(1)
    .max(NAME_MAX)
    .optional()
    .describe(
      'One of their properties to narrow to, exactly as the user wrote its name. Never the organization or company name.',
    ),
});

const helpInput = z.object({
  question: z
    .string()
    .trim()
    .min(1)
    .max(QUESTION_MAX)
    .describe('What the user wants to know about using the Leaseting app, as a standalone question.'),
});

const READ_DESCRIPTION = [
  "Reads lists and figures from this organization's records. Use it for who owes, overdue bills, payments,",
  "deposits, leases ending or ended, vacancies, occupancy, parking money and stays, one tenant's balance and",
  "payment history, and today's priorities. Rows come back as a table with the filters applied.",
  '',
  'Datasets and their filters:',
  catalogPrompt(),
  '',
  'Rules:',
  '- Put a tenant\'s name in `tenant` and a property\'s name in `property`, as the user wrote them. Never set an id.',
  '- Use only filters listed for the dataset you pick. Dates are yyyy-mm-dd.',
  '- Former, past, ended, expired or terminated records are a filter on the same dataset: set scope or status.',
  `- "Unpaid", "behind" and "who owes" are ${datasetRef('unpaid_bills')}. "Late", "overdue" and "past due" are stricter:`,
  '  set overdueOnly: true, since rent is billed before it falls due.',
  `- One tenant's balance or payment history is ${datasetRef('resident_account')} with \`tenant\` set.`,
  `- Deposits (held, received, applied to a bill, refunded or still owed) are ${datasetRef('deposits')}. It`,
  '  includes ended and terminated leases. For one unit, set filters.unit to its number.',
  `- Today's priorities ("what is urgent", "what needs my attention") are ${datasetRef(ATTENTION_DATASET_ID)}.`,
  `  A list of one kind of record ("which bills are overdue") is that record's own dataset.`,
  `- Parking money is never in ${datasetRef('payments')}, which holds tenant bill payments only. Parking income,`,
  `  revenue, collections and how many cars are parked are ${datasetRef('parking_summary')}: set period to today,`,
  '  yesterday, this_week or this_month, or custom with from and to.',
].join('\n');

/**
 * Kit's tools for one chat turn. The reads go through KitDataService, so
 * dataset permissions, the asker's property limits and the tenant isolation of
 * every query apply exactly as they do anywhere else in Kit. propose_bill
 * changes no record: it stages a bill for the user to confirm. What each tool
 * returns is written to `log`.
 */
export function kitTools(services: KitToolServices, context: KitToolContext, log: KitToolLog): ToolSet {
  const lookup = {
    organizationId: context.organizationId,
    propertyScope: context.propertyScope,
    residents: context.residents,
    recentResidentIds: context.recentResidentIds,
  };

  return {
    find: tool({
      description:
        'Finds who or what the user named: tenants (current and former, with their unit, lease dates, status and ' +
        'balance), units by number (with whoever rents them now) and properties by name. Use it when the user ' +
        'names a person, a unit number like "101" or "4B", or a place, and you need to know which record it is.',
      inputSchema: findInput,
      execute: async (input: z.infer<typeof findInput>) => {
        log.calls.push('find');
        const outcome = await services.data.find(lookup, input);
        if (outcome.kind === 'unavailable') return failed(log, 'Tenants');
        return findText(outcome, log);
      },
    }),

    unit_history: tool({
      description:
        'Every lease one unit has had, newest first: each tenant, start and end dates, rent and whether the lease ' +
        'is Active, Expired or Terminated. Use it for who rents a unit now, who lived there before, and when a ' +
        'lease on it ended.',
      inputSchema: unitHistoryInput,
      execute: async (input: z.infer<typeof unitHistoryInput>) => {
        log.calls.push('unit_history');
        const outcome = await services.data.unitHistory(lookup, input, CHAT_ROW_LIMIT);
        if (outcome.kind === 'unavailable') return failed(log, 'Leases');
        return unitHistoryText(outcome, log);
      },
    }),

    read_records: tool({
      description: READ_DESCRIPTION,
      inputSchema: readInput,
      execute: async ({ dataset, filters, tenant, property }: z.infer<typeof readInput>) => {
        log.calls.push(`read_records(${dataset})`);
        const outcome = await services.data.read({
          ...lookup,
          instruction: tenant ?? dataset,
          history: context.history,
          limit: CHAT_ROW_LIMIT,
          permissions: context.permissions,
          plan: {
            topic: 'in_scope',
            shape: null,
            dataset,
            params: { ...(filters ?? {}), ...(tenant ? { search: tenant } : {}), ...(property ? { property } : {}) },
          },
        });
        if (outcome.kind === 'unavailable') return failed(log, outcome.dataset);
        log.reads.push(outcome);
        return readText(outcome, context.language);
      },
    }),

    help_guides: tool({
      description:
        'Reads the Leaseting help guides for how to do something in the app, where a screen, button or setting ' +
        'is, or what a field or status means. The sections it finds join your instructions, numbered in SOURCES.',
      inputSchema: helpInput,
      execute: async ({ question }: z.infer<typeof helpInput>) => {
        log.calls.push('help_guides');
        const sections = await services.docs.sectionsFor({
          organizationId: context.organizationId,
          question,
          history: context.history,
        });
        log.guide = mergeGuide(log.guide, sections);
        return sections.length > 0
          ? `Found ${sections.length} guide section(s). They are now under LEASETING GUIDES in your instructions, ` +
              'numbered as in SOURCES. Answer from them and cite their numbers.'
          : 'No Leaseting guide covers this yet. Follow the LEASETING GUIDES note in your instructions.';
      },
    }),

    propose_bill: proposeBillTool(services, context, log),
  };
}

/** Ends the loop once a read has failed: the turn answers with the plain failure line. */
export function stopOnFailedRead(log: KitToolLog): StopCondition<ToolSet> {
  return () => log.failure !== null;
}

/** The turn's calls for the usage log, like "find, read_records(leases)". */
export function describeCalls(log: KitToolLog): string {
  return log.calls.length > 0 ? `tools: ${log.calls.join(', ')}` : 'no tools';
}

/** What the model reads back from one records read. */
export function readText(outcome: KitReadOutcome, language: ReplyLanguage): string {
  switch (outcome.kind) {
    case 'records':
      return outcome.result.dataset.id === ATTENTION_DATASET_ID
        ? attentionText(outcome.result, language)
        : recordsText(outcome.result, outcome.residents);
    case 'no_match':
      return (
        `No tenant matches "${outcome.search}" in their records, current or former. Say so plainly and suggest ` +
        'checking the name on the Tenants screen. Do not guess at another tenant.'
      );
    case 'ambiguous':
      return [
        `${outcome.candidates.length} tenants match "${outcome.search}":`,
        residentLines(outcome.candidates),
        'Ask which one they mean, naming these options, and suggest picking them with @. Do not choose one.',
      ].join('\n');
    case 'forbidden':
      return `The user may not read these records. Tell them exactly this: "${accessDeniedReply(outcome.dataset)}"`;
    case 'property':
      return propertyText(outcome.match);
    default:
      return 'Nothing was read for that request.';
  }
}

function recordsText(result: DatasetResult, residents: readonly KitResident[]): string {
  return [
    buildDigest(result, { allColumns: true }),
    `Filters applied: ${result.applied.join('; ')}`,
    residents.length > 0 ? `Narrowed to: ${residents.map((resident) => resident.name).join(', ')}` : null,
  ]
    .filter((line) => line !== null)
    .join('\n');
}

/** Today's priorities, already in the morning brief's words and order. */
function attentionText(result: DatasetResult, language: ReplyLanguage): string {
  return [
    "Today's attention list, the same as the morning brief on the Dashboard. Give it to the user as written:",
    'every item, in this order, under its property, titles unchanged. You may only adjust the opening line.',
    '',
    attentionReply(result, language),
  ].join('\n');
}

function findText(outcome: FindOutcome, log: KitToolLog): string {
  if (outcome.kind === 'property') return propertyText(outcome.match);

  const sections: string[] = [];
  for (const result of outcome.results) {
    log.reads.push({ kind: 'records', result, shape: null, residents: [] });
    sections.push(buildDigest(result, { allColumns: true }));
  }
  if (outcome.properties.length > 0) {
    sections.push(`Properties: ${outcome.properties.map((property) => property.name).join('; ')}`);
  }
  return [`Matches for "${outcome.query}":`, ...sections, ...outcome.notes].join('\n\n');
}

function unitHistoryText(outcome: Exclude<UnitHistoryOutcome, { kind: 'unavailable' }>, log: KitToolLog): string {
  switch (outcome.kind) {
    case 'records':
      log.reads.push({ kind: 'records', result: outcome.result, shape: null, residents: [] });
      return [
        `Unit ${outcome.unit.unitNo} at ${outcome.unit.propertyName}: every lease on record, newest first.`,
        'The current tenant is on the Active lease, if there is one. Expired and Terminated leases are past tenants.',
        buildDigest(outcome.result, { allColumns: true }),
      ].join('\n');
    case 'no_unit':
      return (
        `No unit is numbered "${outcome.unitNo}"${outcome.property ? ` at ${outcome.property}` : ''} in their ` +
        'properties. Say so and ask them to check the unit number.'
      );
    case 'ambiguous_unit':
      return [
        `${outcome.candidates.length} units match "${outcome.unitNo}":`,
        ...outcome.candidates.map((unit) => `- Unit ${unit.unitNo} at ${unit.propertyName}`),
        'Ask which property they mean, naming these options.',
      ].join('\n');
    case 'property':
      return propertyText(outcome.match);
  }
}

function propertyText(match: UnresolvedProperty): string {
  if (match.kind === 'ambiguous') {
    return (
      `Several of their properties match "${match.search}": ${match.candidates.map((property) => property.name).join('; ')}. ` +
      'Ask which one they mean, naming these options.'
    );
  }
  const known = match.known.length > 0 ? ` Their properties include: ${match.known.join('; ')}.` : '';
  return `None of their properties matches "${match.search}".${known} Say so, and ask which property they mean.`;
}

/** Records a failed read. The loop stops after this step, so the reply is the plain failure line. */
function failed(log: KitToolLog, dataset: string | undefined): string {
  log.failure = { dataset };
  return 'These records could not be loaded just now.';
}

function mergeGuide(current: DocsSection[] | undefined, found: readonly DocsSection[]): DocsSection[] {
  const merged = [...(current ?? [])];
  for (const section of found) {
    if (!merged.some((kept) => kept.ref === section.ref)) merged.push(section);
  }
  return merged.slice(0, MAX_GUIDE_SECTIONS);
}
