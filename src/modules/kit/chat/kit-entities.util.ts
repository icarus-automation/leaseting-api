import { z } from 'zod';

import type { Permission } from '../../../core/auth/permissions';
import { KIT_ENTITY_TYPES, type KitEntity, type KitEntityType, rowEntities, tenantEntity } from '../data/kit-entity';
import type { KitReadOutcome } from '../data/kit-data.service';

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

/**
 * The records a reply links to, taken only from what this turn's read
 * returned: tenants the ask named, then each row's records in row order. Rows
 * list their main record first, so every row's main record comes before any
 * row's second one. Deduped by type and id, limited to records the asker can
 * open, capped at [MAX_REPLY_ENTITIES]. None when the asker's permissions are
 * unknown, as with app page links.
 */
export function replyEntities(outcome: KitReadOutcome, permissions: readonly Permission[] | undefined): KitEntity[] {
  if (!permissions) return [];
  const allowed = new Set(permissions);
  const groups = entityGroups(outcome);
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

function entityGroups(outcome: KitReadOutcome): KitEntity[][] {
  if (outcome.kind === 'ambiguous') return outcome.candidates.map((candidate) => [tenantEntity(candidate)]);
  if (outcome.kind !== 'records') return [];
  return [
    ...outcome.residents.map((resident) => [tenantEntity(resident)]),
    ...outcome.result.rows.map(rowEntities),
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
