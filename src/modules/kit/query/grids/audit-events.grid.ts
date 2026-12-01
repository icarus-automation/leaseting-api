import { z } from 'zod';

import { AUDIT_AREAS } from '../../../audit-events/audit-areas';
import type { AuditArea } from '../../../audit-events/audit-areas';
import { GridTranslation, dateFilter, defineGrid, textFilter } from '../grid-query.types';
import { applyDateWindow, applyFilter, createTranslation } from '../grid-translation.util';
import { applyProperty } from '../property-match.util';

const schema = z.object({
  area: z.enum(AUDIT_AREAS).optional().catch(undefined),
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
    'actor — part of the name or email of the staff member who made the change ("by Maria")',
    'target — part of the name of what was changed: a tenant, unit, bill or role ("about Santos")',
    'property — the property or city, as the user said it',
    'from / to — an inclusive window of days the change was made, yyyy-mm-dd',
  ].join('\n'),

  examples: [
    '"what did Maria change last week" (today 2026-08-24)',
    '  -> {"actor":"Maria","from":"2026-08-17","to":"2026-08-23"}',
    '"lease changes this month" -> {"area":"leases","from":"2026-08-01","to":"2026-08-31"}',
    '"who touched santos\'s record" -> {"area":"tenants","target":"santos"}',
  ].join('\n'),

  translate(parsed, references): GridTranslation {
    const translation = createTranslation();

    if (parsed.area) applyFilter(translation, 'area', parsed.area, 'Area', AUDIT_AREA_LABELS[parsed.area]);
    if (parsed.actor) applyFilter(translation, 'actor', parsed.actor, 'Changed by');
    if (parsed.target) applyFilter(translation, 'q', parsed.target, 'About');
    applyProperty(translation, parsed.property, references);
    applyDateWindow(translation, { from: parsed.from, to: parsed.to }, WHEN_WINDOW_LABELS);

    return translation;
  },
});
