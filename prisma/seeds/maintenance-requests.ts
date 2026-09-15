import { MaintenanceRequestStatus, Prisma } from '@prisma/client';

import { activeLeaseFilter } from '../../src/common/utils/lease-filters.util';
import { prisma } from '../../src/core/database/prisma.client';
import { Tx, dateOnly, useOrganizationContext } from './support';

const HOUR_MS = 60 * 60 * 1000;

interface DemoRequest {
  unitNo: string;
  title: string;
  notes: string;
  /** Hours before the seed ran. Leave `startedHoursAgo` out for a request still Open. */
  filedHoursAgo: number;
  startedHoursAgo?: number;
}

type SampleOutcome = 'added' | 'already there' | 'skipped, no active lease';

/**
 * The pitch samples: one Open request for the staff queue and one In progress,
 * so Start and Resolve can both be shown without clicking through first.
 *
 * Both sit on tenancies the house fixture already tells a story about. 106 is
 * Ace, the Residence Care login, so the tenant app shows the request he filed;
 * 101 runs a window aircon. Text only: the one image the seed can put in R2 is
 * a placeholder pixel, which reads as a broken photo in a pitch. Attach a real
 * photo live from Residence Care instead, which demos the upload as well.
 */
const DEMO_REQUESTS: DemoRequest[] = [
  {
    unitNo: '106',
    title: 'Bathroom faucet keeps dripping',
    notes: 'The cold tap in the bathroom drips all night even when it is closed tight. Started two days ago.',
    filedHoursAgo: 20,
  },
  {
    unitNo: '101',
    title: 'Aircon leaking water inside the room',
    notes: 'Water drips from the bottom of the window aircon onto the floor after about an hour of use.',
    filedHoursAgo: 72,
    startedHoursAgo: 50,
  },
];

function buildRequest(
  request: DemoRequest,
  organizationId: string,
  lease: { id: string; unitId: string; tenantId: string },
  staffUserId: string | null,
): Prisma.MaintenanceRequestUncheckedCreateInput {
  const now = Date.now();
  const filedAt = new Date(now - request.filedHoursAgo * HOUR_MS);
  const startedAt =
    request.startedHoursAgo === undefined ? null : new Date(now - request.startedHoursAgo * HOUR_MS);

  return {
    organizationId,
    tenantId: lease.tenantId,
    leaseId: lease.id,
    unitId: lease.unitId,
    title: request.title,
    notes: request.notes,
    status: startedAt ? MaintenanceRequestStatus.IN_PROGRESS : MaintenanceRequestStatus.OPEN,
    startedAt,
    startedByUserId: startedAt ? staffUserId : null,
    createdAt: filedAt,
    updatedAt: startedAt ?? filedAt,
  };
}

async function ensureDemoRequest(
  tx: Tx,
  organizationId: string,
  propertyName: string,
  request: DemoRequest,
  staffUserId: string | null,
): Promise<SampleOutcome> {
  const lease = await tx.lease.findFirst({
    where: {
      organizationId,
      unit: { unitNo: request.unitNo, property: { name: propertyName } },
      ...activeLeaseFilter(dateOnly(new Date())),
    },
    select: { id: true, unitId: true, tenantId: true },
  });
  if (!lease) return 'skipped, no active lease';

  // Matched on unit and title rather than lease, so a renewed lease does not
  // collect the same sample twice.
  const existing = await tx.maintenanceRequest.findFirst({
    where: { organizationId, unitId: lease.unitId, title: request.title },
    select: { id: true },
  });
  if (existing) return 'already there';

  await tx.maintenanceRequest.create({ data: buildRequest(request, organizationId, lease, staffUserId) });
  return 'added';
}

/**
 * Makes sure the pitch samples exist on the house, on a fresh database and on
 * a re-run alike. Only a missing sample is added: nothing is duplicated, no
 * tenant or lease is created, and a sample someone started or resolved during
 * a demo is left exactly as it is.
 */
export async function seedMaintenanceRequestDemo(organizationSlug: string, propertyName: string): Promise<void> {
  const organization = await prisma.organization.findUnique({
    where: { slug: organizationSlug },
    select: { id: true },
  });
  if (!organization) {
    throw new Error(`Organization "${organizationSlug}" not found. Run prisma/seeds/index.ts first.`);
  }

  const outcomes = await prisma.$transaction(async (tx) => {
    await useOrganizationContext({ tx, organizationId: organization.id });
    // Start is attributed to the ops admin, the same person the parking voids
    // and shift confirmations name.
    const staff = await tx.member.findFirst({
      where: { organizationId: organization.id, role: 'admin' },
      select: { userId: true },
    });

    const results: string[] = [];
    for (const request of DEMO_REQUESTS) {
      const outcome = await ensureDemoRequest(tx, organization.id, propertyName, request, staff?.userId ?? null);
      results.push(`${request.unitNo} ${outcome}`);
    }
    return results;
  });

  console.log(`Maintenance request samples (106 open, 101 in progress): ${outcomes.join(' · ')}.`);
}
