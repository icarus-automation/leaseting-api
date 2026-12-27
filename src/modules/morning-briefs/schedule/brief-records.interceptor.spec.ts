import { CallHandler, ExecutionContext, RequestMethod, Type } from '@nestjs/common';
import { METHOD_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { lastValueFrom, of, throwError } from 'rxjs';

import { BillingRunsController } from '../../bills/billing-runs.controller';
import { BillsController } from '../../bills/bills.controller';
import { PaymentsController } from '../../bills/payments.controller';
import { DepositsController } from '../../deposits/deposits.controller';
import { KitActionProposalsController } from '../../kit/actions/kit-action-proposals.controller';
import { LeasesController } from '../../leases/leases.controller';
import { MaintenanceRequestsController } from '../../maintenance-requests/maintenance-requests.controller';
import { OnboardingsController } from '../../onboardings/onboardings.controller';
import { OwnershipsController } from '../../ownerships/ownerships.controller';
import { ParkingSessionsController } from '../../parking-operations/parking-sessions.controller';
import { ParkingShiftsController } from '../../parking-operations/parking-shifts.controller';
import { ParkingPassesController } from '../../parking-passes/parking-passes.controller';
import { ParkingTerminalsController } from '../../parking-terminals/parking-terminals.controller';
import { PaymentSubmissionsController } from '../../payment-submissions/payment-submissions.controller';
import { PortalController } from '../../portal/portal.controller';
import { PropertiesController } from '../../properties/properties.controller';
import { UnitsController } from '../../properties/units.controller';
import { ResidentsController } from '../../residents/residents.controller';
import { BriefRecordsInterceptor } from './brief-records.interceptor';
import type { MorningBriefRefresher } from './morning-brief-refresher.service';

type Handler = (...args: unknown[]) => unknown;

function writesOf(controller: Type): [string, Handler][] {
  const prototype = controller.prototype as Record<string, Handler>;
  return Object.getOwnPropertyNames(prototype)
    .filter((name) => {
      const method = Reflect.getMetadata(METHOD_METADATA, prototype[name]) as RequestMethod | undefined;
      return method !== undefined && method !== RequestMethod.GET;
    })
    .map((name) => [name, prototype[name]]);
}

describe('BriefRecordsInterceptor', () => {
  const refresher = { recordsChanged: jest.fn() };
  const interceptor = new BriefRecordsInterceptor(new Reflector(), refresher as unknown as MorningBriefRefresher);

  const run = (
    controller: Type,
    handler: Handler,
    { method = 'POST', result = of('done') }: { method?: string; result?: ReturnType<CallHandler['handle']> } = {},
  ) => {
    const request = { method, session: { session: { activeOrganizationId: 'org-1' } } };
    const context = {
      getType: () => 'http',
      getHandler: () => handler,
      getClass: () => controller,
      switchToHttp: () => ({ getRequest: () => request }),
    } as unknown as ExecutionContext;
    return lastValueFrom(interceptor.intercept(context, { handle: () => result }));
  };

  beforeEach(() => jest.clearAllMocks());

  // Every write to a record the attention query reads.
  it.each([
    BillingRunsController,
    BillsController,
    DepositsController,
    LeasesController,
    MaintenanceRequestsController,
    OnboardingsController,
    OwnershipsController,
    ParkingPassesController,
    ParkingShiftsController,
    ParkingTerminalsController,
    PaymentsController,
    PaymentSubmissionsController,
    PropertiesController,
    ResidentsController,
    UnitsController,
  ])('asks for a check after every write in %p', async (controller) => {
    const writes = writesOf(controller);
    expect(writes.length).toBeGreaterThan(0);
    for (const [, handler] of writes) await run(controller, handler);

    expect(refresher.recordsChanged).toHaveBeenCalledTimes(writes.length);
    expect(refresher.recordsChanged).toHaveBeenCalledWith('org-1');
  });

  it('covers what a tenant sends from Residence Care, and an action confirmed in Kit', async () => {
    const marked: string[] = [];
    for (const controller of [PortalController, KitActionProposalsController]) {
      for (const [name, handler] of writesOf(controller)) {
        refresher.recordsChanged.mockClear();
        await run(controller, handler);
        if (refresher.recordsChanged.mock.calls.length > 0) marked.push(name);
      }
    }
    expect(marked).toEqual([
      'createSubmission',
      'cancelSubmission',
      'createMaintenanceRequest',
      'cancelMaintenanceRequest',
      'reopenMaintenanceRequest',
      'confirmActionProposal',
    ]);
  });

  it('ignores reads, failed writes, and gate entries and exits', async () => {
    const [[, write]] = writesOf(BillsController);
    await run(BillsController, write, { method: 'GET' });
    await expect(run(BillsController, write, { result: throwError(() => new Error('refused')) })).rejects.toThrow('refused');
    for (const [, handler] of writesOf(ParkingSessionsController)) await run(ParkingSessionsController, handler);

    expect(refresher.recordsChanged).not.toHaveBeenCalled();
  });
});
