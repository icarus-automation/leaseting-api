import { z } from 'zod';

import type { Permission } from '../../../core/auth/permissions';
import { ATTENTION_DATASET_ID } from '../data/attention.dataset';
import type { DatasetRow } from '../data/dataset.types';
import { KIT_ENTITY_TYPES, type KitEntity, type KitEntityType, rowEntities, tenantEntity } from '../data/kit-entity';
import type { KitReadOutcome } from '../data/kit-data.service';
import { namesPerson, rowsUsedByReply } from './kit-reply-rows.util';

/** The most chips one reply carries. */
export const MAX_REPLY_ENTITIES = 6;

/** The page a chip opens, by the permission that page needs. A unit opens inside its property. */
const ENTITY_PERMISSION: Record<KitEntityType, Permission> = {
  bill: 'bills:view',
  tenant: 'residents:view',
  unit: 'properties:view',
  property: 'properties:view',
  lease: 'leases:view',
  work_order: 'maintenance_requests:view',
  payment_submission: 'payment_submissions:view',
};

/** What the settled reply says, so chips stay to the records it used. */
export interface ReplyUse {
  /** The reply as the user reads it. */
  text: string;
  /** The rows of this turn's read that the reply states. */
  rows: readonly DatasetRow[];
}

/**
 * The records a reply links to, taken only from what this turn's read
 * returned and the reply used: tenants the ask named that the reply names,
 * then the records of each row the reply states, in row order. Rows list
 * their main record first, so every row's main record comes before any row's
 * second one. Deduped by type and id, limited to records the asker can open,
 * capped at [MAX_REPLY_ENTITIES]. None when the asker's permissions are
 * unknown, as with app page links.
 */
export function replyEntities(
  outcome: KitReadOutcome,
  permissions: readonly Permission[] | undefined,
  use: ReplyUse,
): KitEntity[] {
  return pickEntities(entityGroups(outcome, use), permissions);
}

/**
 * The records a chat turn's reply links to, across every read its tools made,
 * in call order. Today's priorities are given whole, so all of their rows
 * count. Any other read counts the rows the reply names.
 */
export function turnEntities(
  reads: readonly KitReadOutcome[],
  permissions: readonly Permission[] | undefined,
  text: string,
): KitEntity[] {
  return pickEntities(
    reads.flatMap((outcome) => entityGroups(outcome, { text, rows: rowsStated(outcome, text) })),
    permissions,
  );
}

function rowsStated(outcome: KitReadOutcome, text: string): readonly DatasetRow[] {
  if (outcome.kind !== 'records') return [];
  const { result } = outcome;
  return result.dataset.id === ATTENTION_DATASET_ID
    ? result.rows
    : rowsUsedByReply(text, result.rows, result.dataset.columns);
}

function pickEntities(groups: readonly KitEntity[][], permissions: readonly Permission[] | undefined): KitEntity[] {
  if (!permissions) return [];
  const allowed = new Set(permissions);
  const depth = Math.max(0, ...groups.map((group) => group.length));
  const picked = new Map<string, KitEntity>();

  for (let rank = 0; rank < depth; rank += 1) {
    for (const group of groups) {
      const entity = group[rank];
      if (!entity || !allowed.has(ENTITY_PERMISSION[entity.type])) continue;
      const key = `${entity.type}:${entity.id}`;
      if (!picked.has(key)) picked.set(key, entity);
      if (picked.size === MAX_REPLY_ENTITIES) return [...picked.values()];
    }
  }
  return [...picked.values()];
}

function entityGroups(outcome: KitReadOutcome, use: ReplyUse): KitEntity[][] {
  if (outcome.kind === 'ambiguous') {
    return outcome.candidates
      .filter((candidate) => namesPerson(use.text, candidate.name))
      .map((candidate) => [tenantEntity(candidate)]);
  }
  if (outcome.kind !== 'records') return [];
  const used = new Set(use.rows);
  return [
    ...outcome.residents
      .filter((resident) => namesPerson(use.text, resident.name))
      .map((resident) => [tenantEntity(resident)]),
    ...outcome.result.rows.filter((row) => used.has(row)).map(rowEntities),
  ];
}

const entitySchema = z.object({
  type: z.enum(KIT_ENTITY_TYPES),
  id: z.string().min(1),
  label: z.string(),
  sublabel: z.string().optional(),
  status: z.string().optional(),
  propertyId: z.string().optional(),
  unitId: z.string().optional(),
});

/** A saved message's entities. Older messages and anything malformed read as none. */
export function readEntities(value: unknown): KitEntity[] {
  const parsed = z.array(entitySchema).safeParse(value);
  return parsed.success ? parsed.data : [];
}
