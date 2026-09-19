import { MaintenanceRequestStatus, Prisma } from '@prisma/client';

import { activeLeaseFilter } from '../../src/modules/leases/lease-filters.util';
import { prisma } from '../../src/core/database/prisma.client';
import { Tx, dateOnly, useOrganizationContext } from './support';

const HOUR_MS = 60 * 60 * 1000;

interface DemoRequest {
  unitNo: string;
  title: string;
  notes: string;
  filedHoursAgo: number;
  startedHoursAgo?: number;
}

type SampleOutcome = 'added' | 'already there' | 'skipped, no active lease';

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

  const existing = await tx.maintenanceRequest.findFirst({
    where: { organizationId, unitId: lease.unitId, title: request.title },
    select: { id: true },
  });
  if (existing) return 'already there';

  await tx.maintenanceRequest.create({ data: buildRequest(request, organizationId, lease, staffUserId) });
  return 'added';
}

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
