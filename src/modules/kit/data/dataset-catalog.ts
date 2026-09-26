import type { KitDataset } from './dataset.types';
import { leasesDataset } from './leases.dataset';
import { onTimePayersDataset } from './on-time-payers.dataset';
import { outstandingBalanceDataset } from './outstanding-balance.dataset';
import { paymentsDataset } from './payments.dataset';
import { propertiesDataset } from './properties.dataset';
import { tenantsDataset } from './tenants.dataset';
import { tenantAccountDataset } from './tenant-account.dataset';
import { unitsDataset } from './units.dataset';
import { unpaidBillsDataset } from './unpaid-bills.dataset';

const DATASETS: readonly KitDataset[] = [
  unpaidBillsDataset,
  outstandingBalanceDataset,
  onTimePayersDataset,
  tenantAccountDataset,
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

export function catalogPrompt(): string {
  return DATASETS.map(
    (dataset) => `- ${dataset.id}: ${dataset.summary}\n  filters: ${dataset.paramsDoc}`,
  ).join('\n');
}

export function columnsPrompt(dataset: KitDataset): string {
  return dataset.columns
    .map((column) => `- ${column.id} (${column.kind})${column.hint ? ` — ${column.hint}` : ''}`)
    .join('\n');
}
