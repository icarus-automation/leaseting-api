import type { KitDataset } from './dataset.types';
import { leasesDataset } from './leases.dataset';
import { paymentsDataset } from './payments.dataset';
import { propertiesDataset } from './properties.dataset';
import { tenantsDataset } from './tenants.dataset';
import { unitsDataset } from './units.dataset';
import { unpaidBillsDataset } from './unpaid-bills.dataset';

/**
 * Everything Kit is allowed to read.
 *
 * This list is the whole of Kit's reach into the organization's records — it
 * cannot compose a query of its own, only pick one of these and fill in the
 * filters. Adding an entry here is the only way to widen what it can see, which
 * is what makes that decision reviewable.
 */
const DATASETS: readonly KitDataset[] = [
  unpaidBillsDataset,
  paymentsDataset,
  tenantsDataset,
  leasesDataset,
  unitsDataset,
  propertiesDataset,
];

const BY_ID = new Map(DATASETS.map((dataset) => [dataset.id, dataset]));

export function findDataset(id: string | null | undefined): KitDataset | null {
  if (!id) return null;
  return BY_ID.get(id.trim().toLowerCase()) ?? null;
}

/**
 * The catalog as the planner reads it. Generated from the datasets themselves
 * so a new one is described the moment it is registered, rather than depending
 * on someone remembering to update a prompt in another file.
 */
export function catalogPrompt(): string {
  return DATASETS.map(
    (dataset) => `- ${dataset.id}: ${dataset.summary}\n  filters: ${dataset.paramsDoc}`,
  ).join('\n');
}

/** Column ids and headers for one dataset, for the document design prompt. */
export function columnsPrompt(dataset: KitDataset): string {
  return dataset.columns
    .map((column) => `- ${column.id} (${column.kind})${column.hint ? ` — ${column.hint}` : ''}`)
    .join('\n');
}
