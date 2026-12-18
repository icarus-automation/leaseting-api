import { z } from 'zod';

import { loadAttention } from '../../morning-briefs/attention/attention.query';
import { overflowLabel, templateWhy } from '../../morning-briefs/attention/attention-wording';
import type { AttentionItem, AttentionKind } from '../../morning-briefs/attention/attention.types';
import { briefDue, localDay, settingsOrDefault } from '../../morning-briefs/schedule/brief-schedule';
import { formatDate, formatPeso } from '../query/grid-query.types';
import { defineDataset, idSchema } from './dataset.types';
import { type KitEntity, withEntities } from './kit-entity';

export const ATTENTION_DATASET_ID = 'attention';

const KIND_LABEL: Record<AttentionKind, string> = {
  overdue_bill: 'Overdue bill',
  bill_due_soon: 'Bill due soon',
  payment_review: 'Payment to review',
  work_order: 'Work order',
  lease_ending: 'Lease ending',
  parking_shift: 'Parking shift',
  bill_cancelled: 'Bill cancelled',
};

/** The row an overflow line takes: what is not listed, counted. */
export const MORE_KIND = 'More';

const params = z.object({ propertyId: idSchema });

/**
 * What needs attention today, read by the same attention query as the
 * Dashboard's morning brief, in the organization's own time zone. Rows come
 * most pressing first, property by property, so Kit lists exactly the brief's
 * items. A property with nothing listed still has a row, so the reply can say
 * it is clear.
 */
export const attentionDataset = defineDataset({
  id: ATTENTION_DATASET_ID,
  permission: 'morning_brief:view',
  title: 'Needs Attention Today',
  summary:
    "What needs attention today at each property, the same list as the Dashboard's morning brief: " +
    'overdue bills, bills due in the next 3 days, payments waiting for review, urgent or overdue work ' +
    'orders, leases ending in the next 30 days, parking shifts with a cash variance or not verified ' +
    'yet, and bills cancelled in the last 3 days. One row per item, most pressing first. Use for "what is urgent", "what needs my attention", ' +
    '"what should I look at today", "anything I should worry about", "my priorities today". Not for a ' +
    'list of one kind of record, such as every open work order or every unpaid bill: it holds only the ' +
    'ones that need attention today.',
  paramsDoc: 'property (property name, only when the user names one)',
  params,
  columns: [
    { id: 'propertyName', header: 'Property', kind: 'text' },
    { id: 'kind', header: 'Type', kind: 'text' },
    { id: 'item', header: 'Item', kind: 'text', hint: 'the record, as its page names it' },
    { id: 'why', header: 'Why today', kind: 'text' },
  ],
  defaultColumns: ['propertyName', 'kind', 'item', 'why'],

  describe: (filters) => ['needs attention today', ...(filters.propertyId ? ['one property'] : [])],

  async fetch({ client, organizationId, propertyScope }, filters, limit) {
    const settings = settingsOrDefault(
      await client.morningBriefSettings.findUnique({
        where: { organizationId },
        select: { enabled: true, sendTime: true, timeZone: true },
      }),
    );
    const now = new Date();
    const properties = await client.property.findMany({
      where: propertyScope.propertyWhere({ isArchived: false, ...(filters.propertyId && { id: filters.propertyId }) }),
      select: { id: true, name: true, mode: true },
      orderBy: { name: 'asc' },
    });
    const reports = await loadAttention(client, properties, {
      today: localDay(briefDue(settings, now).clock),
      now,
      timeZone: settings.timeZone,
    });

    const rows = reports.flatMap((report) => {
      if (report.items.length === 0) {
        return [{ propertyName: report.propertyName, kind: '', item: '', why: 'Nothing needs attention today.' }];
      }
      return [
        ...report.items.map((item) =>
          withEntities(
            { propertyName: report.propertyName, kind: KIND_LABEL[item.kind], item: item.title, why: templateWhy(item.facts) },
            [itemEntity(item)],
          ),
        ),
        ...report.overflow.map((overflow) => ({
          propertyName: report.propertyName,
          kind: MORE_KIND,
          item: overflowLabel(overflow.kind, overflow.count),
          why: '',
        })),
      ];
    });
    return rows.slice(0, limit);
  },
});

/** The chip an item's row carries. Parking shifts have no record page Kit links to. */
function itemEntity(item: AttentionItem): KitEntity | null {
  const { facts, link } = item;
  switch (facts.kind) {
    case 'overdue_bill':
    case 'bill_due_soon':
      return {
        type: 'bill',
        id: link.id,
        label: `${facts.billLabel} · due ${formatDate(facts.dueDate)}`,
        sublabel: formatPeso(Number(facts.balance)),
        status: facts.kind === 'overdue_bill' ? 'OVERDUE' : 'UNPAID',
      };
    case 'lease_ending':
      return { type: 'lease', id: link.id, label: `Lease · Unit ${facts.unitNo}`, sublabel: facts.residentName, status: 'ACTIVE' };
    case 'payment_review':
      return { type: 'payment_submission', id: link.id, label: item.title, sublabel: formatPeso(Number(facts.amount)) };
    case 'work_order':
      return { type: 'work_order', id: link.id, label: item.title };
    case 'parking_shift':
      return null;
    case 'bill_cancelled':
      return {
        type: 'bill',
        id: link.id,
        label: `${facts.billLabel} · due ${formatDate(facts.dueDate)}`,
        sublabel: formatPeso(Number(facts.amount)),
        status: 'CANCELLED',
      };
  }
}
