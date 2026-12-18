import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';

import { dateOnlyToday } from '../../common/utils/date.util';
import { PrismaService } from '../../core/database/prisma.service';
import { runInTenantTransaction, withTenantContext } from '../../core/database/tenant-context';
import { lockParkingPass, syncParkingPassBills } from './parking-pass-billing';

/**
 * Raises the parking pass months that come due with nobody touching the pass. An open,
 * linked pass with auto-renew on gets a bill for each due month, whether or not its
 * earlier bills were paid.
 *
 * It also backfills: a pass that is already months behind gets every missing due month on
 * the first run, which happens when the API starts. A month that has a bill that is not
 * cancelled is skipped, so repeating the run changes nothing.
 */
@Injectable()
export class ParkingPassBillingRunService implements OnApplicationBootstrap {
  private readonly logger = new Logger(ParkingPassBillingRunService.name);
  private running = false;

  constructor(private readonly prisma: PrismaService) {}

  onApplicationBootstrap(): void {
    void this.runForAllOrganizations('boot');
  }

  @Cron('0 40 2 * * *', { timeZone: 'Asia/Manila' })
  async handleDailyRun(): Promise<void> {
    await this.runForAllOrganizations('cron');
  }

  async runForAllOrganizations(trigger: 'boot' | 'cron'): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const organizations = await this.prisma.organization.findMany({ select: { id: true } });
      let created = 0;
      for (const organization of organizations) {
        try {
          created += await this.runForOrganization(organization.id);
        } catch (error) {
          this.logger.error(
            `Parking pass run failed for organization ${organization.id}`,
            error instanceof Error ? error.stack : String(error),
          );
        }
      }
      this.logger.log(
        `Parking pass run (${trigger}): ${created} created across ${organizations.length} organization(s)`,
      );
    } catch (error) {
      this.logger.error(
        'Parking pass run could not enumerate organizations',
        error instanceof Error ? error.stack : String(error),
      );
    } finally {
      this.running = false;
    }
  }

  /** Returns how many bills it raised. A pass that fails is logged and does not stop the others. */
  async runForOrganization(organizationId: string, today: Date = dateOnlyToday()): Promise<number> {
    const passes = await withTenantContext(this.prisma, organizationId).parkingPass.findMany({
      where: {
        endedAt: null,
        autoRenew: true,
        paidUntil: { lte: today },
        OR: [{ leaseId: { not: null } }, { ownershipId: { not: null } }],
      },
      select: { id: true },
    });
    let created = 0;
    for (const pass of passes) {
      try {
        created += await runInTenantTransaction(this.prisma, organizationId, async (tx) => {
          await lockParkingPass(tx, pass.id);
          const { createdBillIds } = await syncParkingPassBills(tx, pass.id, today);
          return createdBillIds.length;
        });
      } catch (error) {
        this.logger.error(
          `Parking pass run failed for pass ${pass.id}`,
          error instanceof Error ? error.stack : String(error),
        );
      }
    }
    return created;
  }
}
