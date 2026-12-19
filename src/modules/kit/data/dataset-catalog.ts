import type { Permission } from '../../../core/auth/permissions';
import { attentionDataset } from './attention.dataset';
import type { KitDataset } from './dataset.types';
import { depositsDataset } from './deposits.dataset';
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

/**
 * Every dataset id, in catalog order. The router's schema allows only these,
 * and prompts name a dataset through {@link datasetRef}, so a renamed or
 * removed dataset fails the build instead of a lookup.
 */
export const DATASET_IDS = [
  'attention',
  'unpaid_bills',
  'outstanding_balance',
  'on_time_payers',
  'resident_account',
  'payments',
  'deposits',
  'residents',
  'leases',
  'units',
  'properties',
  'parking_summary',
  'parking_sessions',
  'parking_pass_payments',
  'parking_shifts',
] as const;

export type DatasetId = (typeof DATASET_IDS)[number];

const DATASETS: readonly KitDataset[] = [
  attentionDataset,
  unpaidBillsDataset,
  outstandingBalanceDataset,
  onTimePayersDataset,
  residentAccountDataset,
  paymentsDataset,
  depositsDataset,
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

/** A dataset id as a prompt writes it, checked by the compiler. */
export function datasetRef(id: DatasetId): string {
  return id;
}

/** The datasets in catalog order, for checks that every one of them works. */
export function allDatasets(): readonly KitDataset[] {
  return DATASETS;
}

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
