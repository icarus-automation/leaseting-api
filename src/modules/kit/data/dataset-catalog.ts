import type { Permission } from '../../../core/auth/permissions';
import type { KitDataset } from './dataset.types';
import { leasesDataset } from './leases.dataset';
import { onTimePayersDataset } from './on-time-payers.dataset';
import { outstandingBalanceDataset } from './outstanding-balance.dataset';
import { parkingPassPaymentsDataset } from './parking/parking-pass-payments.dataset';
import { parkingSessionsDataset } from './parking/parking-sessions.dataset';
import { parkingShiftsDataset } from './parking/parking-shifts.dataset';
import { parkingSummaryDataset } from './parking/parking-summary.dataset';
import { paymentsDataset } from './payments.dataset';
import { propertiesDataset } from './properties.dataset';
import { residentsDataset } from './residents.dataset';
import { residentAccountDataset } from './resident-account.dataset';
import { unitsDataset } from './units.dataset';
import { unpaidBillsDataset } from './unpaid-bills.dataset';

const DATASETS: readonly KitDataset[] = [
  unpaidBillsDataset,
  outstandingBalanceDataset,
  onTimePayersDataset,
  residentAccountDataset,
  paymentsDataset,
  residentsDataset,
  leasesDataset,
  unitsDataset,
  propertiesDataset,
  parkingSummaryDataset,
  parkingSessionsDataset,
  parkingPassPaymentsDataset,
  parkingShiftsDataset,
];

const BY_ID = new Map(DATASETS.map((dataset) => [dataset.id, dataset]));

export function findDataset(id: string | null | undefined): KitDataset | null {
  if (!id) return null;
  return BY_ID.get(id.trim().toLowerCase()) ?? null;
}

export function canReadDataset(id: string | null | undefined, permissions?: readonly Permission[]): boolean {
  const required = findDataset(id)?.permission;
  return !required || permissions?.includes(required) === true;
}

/** What Kit can read from chat, by title, in catalog order. */
export function datasetTitles(): string[] {
  return DATASETS.map((dataset) => dataset.title);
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
