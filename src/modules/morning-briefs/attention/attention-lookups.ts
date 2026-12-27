import type { TenantClient } from '../../../core/database/tenant-context';
import { billSourceUnit, billSourceUnitSelect } from '../../bills/bill-source';
import { fullName } from '../../reports/report-format.util';

/**
 * The records behind the ids an attention query read. Prisma sends the query for a nested
 * relation even when no row needs it, so these ask only when there is an id to look up.
 */

export interface AttentionUnit {
  unitNo: string;
  propertyId: string;
}

interface BillSource {
  leaseId: string | null;
  ownershipId: string | null;
}

const unitSelect = { unitNo: true, propertyId: true } as const;

async function lookUp<Row extends { id: string }>(
  ids: readonly (string | null)[],
  read: (ids: string[]) => Promise<Row[]>,
): Promise<Map<string, Row>> {
  const wanted = [...new Set(ids.filter((id) => id !== null))];
  if (wanted.length === 0) return new Map();
  return new Map((await read(wanted)).map((row) => [row.id, row]));
}

/** Finds a record the database guarantees is there, such as the resident a bill points at. */
function required<Row>(rows: ReadonlyMap<string, Row>, id: string): Row {
  const row = rows.get(id);
  if (!row) throw new Error(`The record ${id} is missing`);
  return row;
}

export async function loadResidentNames(
  client: TenantClient,
  records: readonly { residentId: string }[],
): Promise<(record: { residentId: string }) => string> {
  const residents = await lookUp(
    records.map((record) => record.residentId),
    (ids) =>
      client.resident.findMany({ where: { id: { in: ids } }, select: { id: true, firstName: true, lastName: true } }),
  );
  return ({ residentId }) => fullName(required(residents, residentId));
}

export async function loadUnits(
  client: TenantClient,
  records: readonly { unitId: string }[],
): Promise<(record: { unitId: string }) => AttentionUnit> {
  const units = await lookUp(
    records.map((record) => record.unitId),
    (ids) => client.unit.findMany({ where: { id: { in: ids } }, select: { id: true, ...unitSelect } }),
  );
  return ({ unitId }) => required(units, unitId);
}

/** The unit behind each bill's source, a lease or an ownership. */
export async function loadBillUnits(
  client: TenantClient,
  bills: readonly BillSource[],
): Promise<(bill: BillSource) => AttentionUnit> {
  const { lease, ownership } = billSourceUnitSelect(unitSelect);
  const [leases, ownerships] = await Promise.all([
    lookUp(
      bills.map((bill) => bill.leaseId),
      (ids) => client.lease.findMany({ where: { id: { in: ids } }, select: { id: true, ...lease.select } }),
    ),
    lookUp(
      bills.map((bill) => bill.ownershipId),
      (ids) => client.unitOwnership.findMany({ where: { id: { in: ids } }, select: { id: true, ...ownership.select } }),
    ),
  ]);
  return ({ leaseId, ownershipId }) =>
    billSourceUnit({
      lease: leaseId ? required(leases, leaseId) : null,
      ownership: ownershipId ? required(ownerships, ownershipId) : null,
    });
}
