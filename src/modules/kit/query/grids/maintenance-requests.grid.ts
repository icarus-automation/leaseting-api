import { MaintenanceRequestStatus } from '@prisma/client';
import { z } from 'zod';

import { GridTranslation, dateFilter, defineGrid, textFilter } from '../grid-query.types';
import { applyDateWindow, applyFilter, createTranslation } from '../grid-translation.util';
import { applyProperty } from '../property-match.util';

const schema = z.object({
  search: textFilter,
  property: textFilter,
  status: z.enum(MaintenanceRequestStatus).optional().catch(undefined),
  createdFrom: dateFilter,
  createdTo: dateFilter,
});

const STATUS_LABEL: Record<MaintenanceRequestStatus, string> = {
  [MaintenanceRequestStatus.OPEN]: 'Open',
  [MaintenanceRequestStatus.IN_PROGRESS]: 'In progress',
  [MaintenanceRequestStatus.RESOLVED]: 'Resolved',
  [MaintenanceRequestStatus.CANCELLED]: 'Cancelled',
};

const FILED_WINDOW_LABELS = {
  fromKey: 'createdFrom',
  toKey: 'createdTo',
  range: 'Filed',
  from: 'Filed from',
  to: 'Filed up to',
} as const;

export const maintenanceRequestsGrid = defineGrid({
  id: 'maintenance-requests',
  route: '/maintenance-requests',
  schema,

  fieldDocs: [
    'search — a tenant\'s name, a unit number, or words from the request itself ("leak", "aircon")',
    'property — the property or city, as the user said it',
    'status — OPEN (not started) | IN_PROGRESS (being worked on) | RESOLVED (done, fixed, closed) | CANCELLED (called off)',
    'createdFrom / createdTo — an inclusive window of days the request was filed, yyyy-mm-dd',
  ].join('\n'),

  examples: [
    '"open leak reports in Mabini" -> {"status":"OPEN","search":"leak","property":"Mabini"}',
    '"work orders filed this month" (today 2026-08-24)',
    '  -> {"createdFrom":"2026-08-01","createdTo":"2026-08-31"}',
    '"what is still being fixed" -> {"status":"IN_PROGRESS"}',
  ].join('\n'),

  translate(parsed, references): GridTranslation {
    const translation = createTranslation();

    if (parsed.search) applyFilter(translation, 'q', parsed.search, 'Search');
    applyProperty(translation, parsed.property, references);
    if (parsed.status) applyFilter(translation, 'status', parsed.status, 'Status', STATUS_LABEL[parsed.status]);
    applyDateWindow(translation, { from: parsed.createdFrom, to: parsed.createdTo }, FILED_WINDOW_LABELS);

    return translation;
  },
});
