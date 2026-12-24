import type { AiLoopStatus } from '../../../core/ai/ai.service';
import { type DatasetId, findDataset } from '../data/dataset-catalog';
import type { KitStreamStatus } from './kit-chat-stream';

/** Past this, a name in the progress line is cut, so the line stays one short row. */
const NAME_MAX = 40;

export const THINKING_LABEL = 'Thinking…';
const REVIEWING_LABEL = 'Going over what I found…';
const WRITING_LABEL = 'Writing the answer…';
const LOOKING_LABEL = 'Looking that up…';
const GUIDES_LABEL = 'Checking the Leaseting guides…';
const BILL_LABEL = 'Preparing the bill…';

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
/** "101", "4B", "A-12" or "unit 3C": a unit number rather than a name. */
const UNIT_NUMBER = /^(?:unit\s+)?([a-z]?-?\d+[a-z]?(?:-\d+)?)$/i;

/** What reading each dataset is about, as the progress line names it. */
const DATASET_TOPICS: Record<DatasetId, { general: string; tenant?: (name: string) => string }> = {
  attention: { general: 'what needs attention today' },
  unpaid_bills: { general: 'unpaid bills', tenant: (name) => `${possessive(name)} unpaid bills` },
  outstanding_balance: { general: 'balances owed', tenant: (name) => `${possessive(name)} balance` },
  on_time_payers: { general: 'who pays on time' },
  resident_account: { general: 'tenant accounts', tenant: (name) => `${possessive(name)} account` },
  payments: { general: 'payments received', tenant: (name) => `${possessive(name)} payments` },
  deposits: { general: 'deposits', tenant: (name) => `${possessive(name)} deposits` },
  residents: { general: 'the tenant list' },
  leases: { general: 'leases', tenant: (name) => `${possessive(name)} lease` },
  units: { general: 'units' },
  properties: { general: 'properties' },
  parking_summary: { general: 'parking totals' },
  parking_sessions: { general: 'parking stays' },
  parking_pass_payments: { general: 'parking pass payments' },
  parking_shifts: { general: 'parking shifts' },
};

/**
 * A tool loop's status in words for the user: "Thinking…", "Looking up
 * Patrick Toledo…", "Checking unit 102's lease history…". Names come from what
 * the user typed; tool names, dataset ids and record ids never reach the line.
 */
export function kitStatus(status: AiLoopStatus): KitStreamStatus {
  switch (status.phase) {
    case 'thinking':
      return { phase: 'thinking', label: status.step === 0 ? THINKING_LABEL : REVIEWING_LABEL };
    case 'writing':
      return { phase: 'writing', label: WRITING_LABEL };
    case 'tool':
      return { phase: 'tool', label: toolLabel(status.toolName, asRecord(status.input)) };
  }
}

/**
 * Emits each status through `emit`, skipping one that repeats the line just
 * shown, so the client is not re-rendered for nothing.
 */
export function statusEmitter(emit: (status: KitStreamStatus) => void): (status: AiLoopStatus) => void {
  let last: string | null = null;
  return (status) => {
    const next = kitStatus(status);
    if (next.label === last) return;
    last = next.label;
    emit(next);
  };
}

function toolLabel(toolName: string, input: Record<string, unknown>): string {
  switch (toolName) {
    case 'find':
      return findLabel(cleanText(input.query));
    case 'unit_history': {
      const unit = unitNumber(cleanText(input.unit));
      return unit ? `Checking unit ${unit}'s lease history…` : LOOKING_LABEL;
    }
    case 'read_records':
      return readLabel(input);
    case 'help_guides':
      return GUIDES_LABEL;
    case 'propose_bill': {
      const tenant = cleanText(input.tenant);
      return tenant ? `Preparing a bill for ${tenant}…` : BILL_LABEL;
    }
    default:
      return LOOKING_LABEL;
  }
}

function findLabel(query: string | null): string {
  if (!query) return LOOKING_LABEL;
  const unit = unitNumber(query);
  return unit ? `Looking up unit ${unit}…` : `Looking up ${query}…`;
}

function readLabel(input: Record<string, unknown>): string {
  const dataset = findDataset(typeof input.dataset === 'string' ? input.dataset : null);
  const topic = dataset ? DATASET_TOPICS[dataset.id as DatasetId] : undefined;
  if (!topic) return LOOKING_LABEL;

  const tenant = cleanText(input.tenant);
  const property = cleanText(input.property);
  const unit = unitNumber(cleanText(asRecord(input.filters).unit));
  if (tenant && topic.tenant) return `Checking ${topic.tenant(tenant)}…`;
  const where = [unit ? `unit ${unit}` : null, property].filter(Boolean).join(' at ');
  return `Checking ${topic.general}${where ? ` for ${where}` : ''}…`;
}

function unitNumber(text: string | null): string | null {
  return text?.match(UNIT_NUMBER)?.[1]?.toUpperCase() ?? null;
}

/** Text from a tool input fit for the line: one short row, never an id, a tag or a control character. */
function cleanText(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const text = value
    .replace(/[\p{Cc}<>[\]{}"`]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text || UUID.test(text)) return null;
  // Cut without an ellipsis of its own: every line already ends in one.
  return text.length > NAME_MAX ? text.slice(0, NAME_MAX).trimEnd() : text;
}

function possessive(name: string): string {
  return `${name}'s`;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}
