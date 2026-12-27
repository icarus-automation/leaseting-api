import { AuditAction } from '@prisma/client';
import { z } from 'zod';

import { AUDIT_AREAS } from '../../../audit-events/audit-areas';
import type { AuditArea } from '../../../audit-events/audit-areas';
import { GridTranslation, dateFilter, defineGrid, textFilter } from '../grid-query.types';
import { applyDateWindow, applyFilter, createTranslation } from '../grid-translation.util';
import { applyProperty } from '../property-match.util';

const schema = z.object({
  area: z.enum(AUDIT_AREAS).optional().catch(undefined),
  action: z.enum(AuditAction).optional().catch(undefined),
  actor: textFilter,
  target: textFilter,
  property: textFilter,
  from: dateFilter,
  to: dateFilter,
});

/** As the audit log's area picker shows them. */
export const AUDIT_AREA_LABELS: Record<AuditArea, string> = {
  team: 'Team',
  parking: 'Parking',
  tenants: 'Tenants',
  documents: 'Documents',
  leases: 'Leases',
  onboarding: 'Onboarding',
  bills: 'Bills',
  payments: 'Payments',
  properties: 'Properties',
  units: 'Units',
  maintenance: 'Work orders',
  announcements: 'Building notices',
  settings: 'Settings',
};

const WHEN_WINDOW_LABELS = {
  fromKey: 'from',
  toKey: 'to',
  range: 'When',
  from: 'From',
  to: 'Up to',
} as const;

export const auditEventsGrid = defineGrid({
  id: 'audit-events',
  route: '/audit-events',
  schema,

  fieldDocs: [
    `area — the part of the app the change was in: ${AUDIT_AREAS.join(' | ')}`,
    '  A parking pass hourly, daily, or other rate plan is settings, not parking.',
    '  Parking is a pass plate, ending a pass, a refund, or a card.',
    '  A void is payments. A role or permission edit is team.',
    '  An attendant charging another plan than the best rate at Vehicle Out is parking.',
    'action — one audit action when the sentence names a single kind of change.',
    '  PAYMENT_VOIDED for a void. PARKING_RATE_OVERRIDDEN for a rate override, an',
    '  override, or a plan switch at the gate. Leave action out when several actions fit',
    '  (every rate plan change, every role edit); area and target cover those.',
    'actor — part of the name or email of who made the change',
    '  ("by Maria", "Maria\'s changes", "what did Maria change" when she is the only person named)',
    'target — words that appear on the entry: a plan name ("hourly"), "rate", "role",',
    '  "permission", or who it was about ("Santos"). The peso amount of a rate is not',
    '  stored, so do not put it in target.',
    '  A why or how question still narrows to that change. Do not answer {}.',
    'property — the property or city, as the user said it',
    'from / to — an inclusive window of days the change was made, yyyy-mm-dd.',
    '  "last week" is the seven days before today.',
  ].join('\n'),

  examples: [
    '"what did Maria change last week" (today 2026-08-24)',
    '  -> {"actor":"Maria","from":"2026-08-17","to":"2026-08-23"}',
    '"lease changes this month" -> {"area":"leases","from":"2026-08-01","to":"2026-08-31"}',
    '"who touched santos\'s record" -> {"area":"tenants","target":"santos"}',
    '"why the hourly rate of car in parking pass is 20 per hour?"',
    '  -> {"area":"settings","target":"hourly rate"}',
    '"rate plan changes" -> {"area":"settings","target":"rate plan"}',
    '"voided payments by Maria yesterday" (today 2026-08-24)',
    '  -> {"area":"payments","action":"PAYMENT_VOIDED","actor":"Maria","from":"2026-08-23","to":"2026-08-23"}',
    '"role permission edits" -> {"area":"team","target":"permission"}',
    '"which attendants switched plans at vehicle out" -> {"area":"parking","action":"PARKING_RATE_OVERRIDDEN"}',
    '"role edits" -> {"area":"team","target":"role"}',
  ].join('\n'),

  translate(parsed, references): GridTranslation {
    const translation = createTranslation();

    if (parsed.area) applyFilter(translation, 'area', parsed.area, 'Area', AUDIT_AREA_LABELS[parsed.area]);
    if (parsed.action) applyFilter(translation, 'action', parsed.action, 'Action', actionLabel(parsed.action));
    if (parsed.actor) applyFilter(translation, 'actor', parsed.actor, 'Changed by');
    if (parsed.target) applyFilter(translation, 'q', parsed.target, 'About');
    applyProperty(translation, parsed.property, references);
    applyDateWindow(translation, { from: parsed.from, to: parsed.to }, WHEN_WINDOW_LABELS);

    return translation;
  },
});

function actionLabel(action: AuditAction): string {
  const [first, ...rest] = action.toLowerCase().split('_');
  return [first.charAt(0).toUpperCase() + first.slice(1), ...rest].join(' ');
}
