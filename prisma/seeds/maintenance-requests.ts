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
  startedHoursAgo: number;
  resolvedHoursAgo: number;
  resolveNote: string;
}

type SampleOutcome = 'added' | 'refreshed' | 'skipped, no active lease';

const DEMO_REQUESTS: DemoRequest[] = [
  {
    unitNo: '106',
    title: 'Bathroom faucet keeps dripping',
    notes: 'The cold tap in the bathroom drips all night even when it is closed tight. Started two days ago.',
    filedHoursAgo: 54,
    startedHoursAgo: 30,
    resolvedHoursAgo: 26,
    resolveNote: 'Replaced the worn cartridge and O-ring, then tested both taps for 10 minutes. No drip found.',
  },
  {
    unitNo: '104',
    title: 'Aircon leaking water inside the room',
    notes: 'Water drips from the bottom of the window aircon onto the floor after about an hour of use.',
    filedHoursAgo: 110,
    startedHoursAgo: 82,
    resolvedHoursAgo: 76,
    resolveNote: 'Cleared the condensate drain, cleaned the drip pan, and test-ran the unit for 45 minutes with no leak.',
  },
];

function buildRequest(
  request: DemoRequest,
  organizationId: string,
  lease: { id: string; unitId: string; residentId: string },
  staffUserId: string | null,
): Prisma.MaintenanceRequestUncheckedCreateInput {
  const now = Date.now();
  const filedAt = new Date(now - request.filedHoursAgo * HOUR_MS);
  const startedAt = new Date(now - request.startedHoursAgo * HOUR_MS);
  const resolvedAt = new Date(now - request.resolvedHoursAgo * HOUR_MS);

  return {
    organizationId,
    residentId: lease.residentId,
    leaseId: lease.id,
    unitId: lease.unitId,
    title: request.title,
    notes: request.notes,
    status: MaintenanceRequestStatus.RESOLVED,
    resolveNote: request.resolveNote,
    startedAt,
    startedByUserId: staffUserId,
    resolvedAt,
    resolvedByUserId: staffUserId,
    cancelledAt: null,
    cancelReason: null,
    cancelledByUserId: null,
    cancelledByResident: false,
    reopenedAt: null,
    reopenNote: null,
    reopenPhotoKeys: [],
    reopenedByUserId: null,
    reopenedByResident: false,
    resolutionPhotoKeys: [],
    createdAt: filedAt,
    updatedAt: resolvedAt,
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
    select: { id: true, unitId: true, residentId: true },
  });
  if (!lease) return 'skipped, no active lease';

  const existing = await tx.maintenanceRequest.findFirst({
    where: { organizationId, title: request.title },
    select: { id: true },
  });
  const data = buildRequest(request, organizationId, lease, staffUserId);
  if (existing) {
    await tx.maintenanceRequestRound.deleteMany({ where: { requestId: existing.id } });
    await tx.maintenanceRequest.update({ where: { id: existing.id }, data });
    return 'refreshed';
  }

  await tx.maintenanceRequest.create({ data });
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
      where: { organizationId: organization.id, role: { in: ['owner', 'admin'] } },
      orderBy: { createdAt: 'asc' },
      select: { userId: true },
    });

    const results: string[] = [];
    for (const request of DEMO_REQUESTS) {
      const outcome = await ensureDemoRequest(tx, organization.id, propertyName, request, staff?.userId ?? null);
      results.push(`${request.unitNo} ${outcome}`);
    }
    return results;
  });

  console.log(`Maintenance request samples (106 and 104 resolved): ${outcomes.join(' · ')}.`);
}
