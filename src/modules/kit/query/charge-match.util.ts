import { ChargeItemSystemKey } from '@prisma/client';

import { SYSTEM_CHARGE_ITEMS } from '../../charge-items/charge-item.defaults';
import type { GridReferences, GridTranslation } from './grid-query.types';
import { applyFilter } from './grid-translation.util';

/** Words people use for the late fee, which the organization may have renamed. */
export const LATE_FEE_PATTERN = /\b(?:late (?:fees?|charges?|penalt(?:y|ies))|penalt(?:y|ies))\b/i;

function normalize(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, ' ');
}

/** The organization's current name for its late fee item. */
export function lateFeeName(references: GridReferences): string {
  const item = references.charges.find((charge) => charge.systemKey === ChargeItemSystemKey.LATE_FEE);
  return item?.name ?? SYSTEM_CHARGE_ITEMS[ChargeItemSystemKey.LATE_FEE].name;
}

/**
 * A charge phrase as the organization spells it: an exact or single partial
 * match on a charge item's name, a late-fee word, or else the phrase as typed.
 * Typed text still works, since bills keep the name they were raised with.
 */
export function resolveChargeName(phrase: string, references: GridReferences): string {
  const needle = normalize(phrase);
  const exact = references.charges.find((charge) => normalize(charge.name) === needle);
  if (exact) return exact.name;
  if (LATE_FEE_PATTERN.test(needle)) return lateFeeName(references);

  const partial = references.charges.filter((charge) => normalize(charge.name).includes(needle));
  return partial.length === 1 ? partial[0].name : phrase.trim();
}

export function applyCharge(translation: GridTranslation, phrase: string | undefined, references: GridReferences): void {
  if (!phrase) return;
  const name = resolveChargeName(phrase, references);
  applyFilter(translation, 'charge', name, 'Charge', name);
}
