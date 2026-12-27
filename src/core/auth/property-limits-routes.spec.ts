import { Reflector } from '@nestjs/core';

import { AppModule } from '../../app.module';
import { readRouteAccess } from './permission.guard';
import { PERMISSION_METADATA } from './permissions';
import { collectControllers, collectRoutes } from './route-inventory';

// AppModule imports the Better Auth instance, its server API wrapper, and
// services that hash passwords; all pull ESM-only packages and none runs here.
jest.mock('./auth', () => ({ auth: {} }));
jest.mock('./organization-auth.service', () => ({ OrganizationAuthService: class {} }));
jest.mock('better-auth/crypto', () => ({ hashPassword: jest.fn(), verifyPassword: jest.fn() }));

/**
 * How each property-bound route applies property limits. The services do the
 * work; this list makes a new route with a property-bound permission say
 * which one it does.
 *
 * - `filtered`: lists and totals only cover the caller's properties (and a
 *   `propertyId` filter outside them answers 403).
 * - `checked`: the record's property must be one of the caller's, or 403.
 * - `every-property`: the change reaches every property, so a caller with
 *   limits gets 403.
 * - `not-bound`: the route touches nothing tied to a property (an organization
 *   setting, a resident not placed yet, the caller's own Kit chats).
 */
type Handling = 'filtered' | 'checked' | 'every-property' | 'not-bound';

const SCOPABLE_ROUTES: Record<string, Handling> = {
  'POST /properties': 'every-property',
  'GET /properties': 'filtered',
  'GET /properties/:id': 'checked',
  'PATCH /properties/:id': 'checked',
  'DELETE /properties/:id': 'checked',
  'POST /properties/:id/restore': 'checked',
  'POST /properties/:propertyId/floors': 'checked',
  'GET /floors/:id': 'checked',
  'PATCH /floors/:id': 'checked',
  'DELETE /floors/:id': 'checked',
  'GET /property-types': 'not-bound',
  'POST /floors/:floorId/units': 'checked',
  'GET /units': 'filtered',
  'GET /units/:id': 'checked',
  'PATCH /units/:id': 'checked',
  'DELETE /units/:id': 'checked',
  'POST /units/:id/restore': 'checked',
  'POST /residents': 'not-bound',
  'GET /residents': 'filtered',
  'GET /residents/:id/risk': 'checked',
  'GET /residents/:id': 'checked',
  'PATCH /residents/:id': 'checked',
  'DELETE /residents/:id': 'checked',
  'POST /residents/:id/restore': 'checked',
  'GET /residents/:residentId/privacy-consents': 'checked',
  'POST /residents/:residentId/documents': 'checked',
  'DELETE /resident-documents/:id': 'checked',
  'PATCH /resident-documents/:id/sharing': 'checked',
  'GET /resident-documents/:id/file': 'checked',
  'GET /residents/:residentId/portal-access': 'checked',
  'POST /residents/:residentId/portal-access/activate': 'checked',
  'POST /residents/:residentId/portal-access/reset': 'checked',
  'POST /residents/:residentId/portal-access/disable': 'checked',
  'POST /residents/:residentId/portal-access/reactivate': 'checked',
  'POST /members/:memberId/resend-invite': 'checked',
  'POST /leases': 'checked',
  'GET /leases': 'filtered',
  'GET /leases/:id': 'checked',
  'GET /leases/:id/move-out': 'checked',
  'PATCH /leases/:id': 'checked',
  'POST /leases/:id/terminate': 'checked',
  'PUT /leases/:id/late-fees': 'checked',
  'GET /leases/:leaseId/deposit': 'checked',
  'POST /leases/:leaseId/deposit/charges': 'checked',
  'POST /leases/:leaseId/deposit/refunds': 'checked',
  'POST /leases/:leaseId/deposit/applications': 'checked',
  'GET /residents/:residentId/deposits': 'checked',
  'POST /units/:unitId/ownerships': 'checked',
  'POST /units/:unitId/ownerships/resale': 'checked',
  'GET /units/:unitId/ownerships': 'checked',
  'PATCH /ownerships/:id': 'checked',
  'POST /onboardings': 'checked',
  'GET /onboardings': 'filtered',
  'GET /onboardings/:id': 'checked',
  'PATCH /onboardings/:id/steps/:stepKey': 'checked',
  'POST /onboardings/:id/complete': 'checked',
  'POST /onboardings/:id/cancel': 'checked',
  'POST /bills/receipt-scan': 'not-bound',
  'POST /leases/:leaseId/bills': 'checked',
  'POST /ownerships/:ownershipId/bills': 'checked',
  'GET /bills': 'filtered',
  'GET /bills/summary': 'filtered',
  'GET /bills/:id': 'checked',
  'PATCH /bills/:id': 'checked',
  'POST /bills/:id/remind': 'checked',
  'POST /bills/:id/cancel': 'checked',
  'POST /bills/rent-run': 'filtered',
  'GET /bills/rent-run/preview': 'filtered',
  'POST /bills/dues-run': 'filtered',
  'GET /bills/dues-run/preview': 'filtered',
  'POST /bills/late-fee-run': 'filtered',
  'GET /bills/utility-run/preview': 'checked',
  'POST /bills/utility-run': 'checked',
  'GET /charge-items': 'not-bound',
  'GET /late-fee-rule': 'not-bound',
  'POST /bills/:billId/payments': 'checked',
  'GET /bills/:billId/payments': 'checked',
  'GET /payments/:id/proof': 'checked',
  'POST /payments/:id/void': 'checked',
  'GET /calendar/events': 'filtered',
  'GET /calendar/properties': 'filtered',
  'POST /leases/:leaseId/soa': 'checked',
  'POST /ownerships/:ownershipId/soa': 'checked',
  'GET /soa': 'filtered',
  'GET /soa/:id/download': 'checked',
  'POST /soa/:id/resend-sms': 'checked',
  'GET /payment-destinations': 'filtered',
  'POST /payment-destinations/reorder': 'checked',
  'POST /payment-destinations': 'checked',
  'GET /payment-destinations/:id/qr': 'checked',
  'PATCH /payment-destinations/:id': 'checked',
  'GET /payment-submissions': 'filtered',
  'GET /payment-submissions/pending-count': 'filtered',
  'GET /payment-submissions/:id': 'checked',
  'GET /payment-submissions/:id/proof': 'checked',
  'POST /payment-submissions/:id/approve': 'checked',
  'POST /payment-submissions/:id/reject': 'checked',
  'GET /maintenance-requests': 'filtered',
  'GET /maintenance-requests/:id/photos/:index': 'checked',
  'GET /maintenance-requests/:id': 'checked',
  'POST /maintenance-requests/:id/start': 'checked',
  'GET /maintenance-requests/:id/attachments/:name': 'checked',
  'POST /maintenance-requests/:id/resolve': 'checked',
  'POST /maintenance-requests/:id/cancel': 'checked',
  'POST /maintenance-requests/:id/reopen': 'checked',
  'POST /maintenance-requests/:id/comments': 'checked',
  // An organization-wide notice reaches every property, so changing one takes all of them.
  'GET /announcements': 'filtered',
  'POST /announcements': 'checked',
  'PUT /announcements/:id': 'checked',
  'POST /announcements/:id/publish': 'checked',
  'POST /announcements/:id/remove': 'checked',
  'GET /parking-overview/summary': 'filtered',
  'GET /parking-overview/revenue-trends': 'filtered',
  'GET /parking-overview/peak-hours': 'filtered',
  'GET /parking-overview/sessions': 'filtered',
  'POST /parking-overview/sessions/:id/void': 'checked',
  'GET /parking-overview/shifts': 'filtered',
  'POST /parking-overview/shifts/:id/verify': 'checked',
  'GET /parking-rules': 'not-bound',
  'GET /parking-terminals': 'filtered',
  'GET /parking-passes': 'filtered',
  'GET /parking-passes/sell-properties': 'filtered',
  'GET /parking-passes/sell-destinations': 'filtered',
  'GET /parking-passes/:id': 'checked',
  'PATCH /parking-passes/:id/plate': 'checked',
  'POST /parking-passes/:id/end': 'checked',
  'PATCH /parking-passes/:id/auto-renew': 'checked',
  'POST /parking-passes/:id/bills': 'checked',
  'PUT /parking-passes/:id/card': 'checked',
  'DELETE /parking-passes/:id/card': 'checked',
  'PUT /parking-attendants/:id/permissions': 'checked',
  'POST /parking-pass-payments/:id/refunds': 'checked',
  'GET /properties/:propertyId/parking-pass-prices': 'checked',
  'GET /rate-plans': 'not-bound',
  'GET /vehicle-types': 'not-bound',
  'GET /reports/collections': 'filtered',
  'GET /reports/aging': 'filtered',
  'GET /reports/occupancy': 'filtered',
  'GET /reports/revenue-by-resident': 'filtered',
  'GET /reports/ar-aging/summary': 'filtered',
  'GET /reports/ar-aging/detail': 'filtered',
  'GET /reports/delinquency': 'filtered',
  'GET /reports/deposits-held': 'filtered',
  'GET /reports/deposit-transactions': 'filtered',
  'GET /reports/parking/revenue': 'filtered',
  'GET /reports/parking/shift-cash': 'filtered',
  'GET /reports/parking/voids': 'filtered',
  'GET /reports/parking/passes': 'filtered',
  'GET /reports/parking/pass-payments': 'filtered',
  'GET /reports/parking/pass-bills': 'filtered',
  'GET /kit/conversations': 'not-bound',
  'POST /kit/conversations/stream': 'filtered',
  'GET /kit/conversations/:id': 'not-bound',
  'POST /kit/conversations/:id/messages/stream': 'filtered',
  'DELETE /kit/conversations/:id': 'not-bound',
  'GET /kit/documents/:id': 'not-bound',
  'POST /kit/documents/:id/refine': 'filtered',
  'GET /kit/documents/:id/download': 'not-bound',
  'GET /kit/events': 'filtered',
  'GET /kit/events/set-aside': 'filtered',
  'GET /kit/residents': 'filtered',
  'PATCH /kit/events/:id/dismiss': 'checked',
  'PATCH /kit/events/:id/restore': 'checked',
  'POST /kit/grid-query': 'filtered',
  'POST /kit/sweep': 'every-property',
  'GET /kit/usage': 'not-bound',
  // Confirming creates the bill through BillsService, which checks the lease's or ownership's property.
  'POST /kit/action-proposals/:id/confirm': 'checked',
  // Cancelling changes only the caller's own Kit proposal.
  'POST /kit/action-proposals/:id/cancel': 'not-bound',
  // Morning briefs: one per property, so each caller sees only their properties' briefs.
  'GET /morning-briefs': 'filtered',
  'POST /morning-briefs/refresh': 'checked',
  'POST /morning-briefs/:id/read': 'checked',
};

/** Property-bound routes behind organization-wide codes, or behind the parking terminal audience. */
const OTHER_PROPERTY_BOUND_ROUTES: Record<string, Handling> = {
  'POST /parking-terminals': 'checked',
  'PATCH /parking-terminals/:id': 'checked',
  'DELETE /parking-terminals/:id': 'checked',
  'GET /parking/catalog': 'filtered',
  'POST /parking/shifts': 'checked',
  'POST /parking/sessions': 'checked',
  'GET /parking/sessions': 'filtered',
  'GET /parking/sessions/by-code/:code': 'checked',
  'GET /parking/sessions/:id/fee-preview': 'checked',
  'POST /parking/sessions/:id/exit': 'checked',
  'POST /parking-passes': 'checked',
  'POST /parking-passes/:id/renewals': 'checked',
  'GET /parking-passes/plate-check': 'checked',
  'GET /parking-passes/card-check': 'checked',
  'PUT /properties/:propertyId/parking-pass-prices': 'checked',
};

const reflector = new Reflector();
const routes = collectRoutes(collectControllers(AppModule));

describe('property limits by route', () => {
  it('says how every route behind a property-bound permission applies the limits', () => {
    const scopable = routes
      .filter((route) => {
        const access = readRouteAccess(reflector, route.handler, route.controller);
        return access.kind === 'permission' && access.permissions.some((code) => PERMISSION_METADATA[code].scopable);
      })
      .map((route) => route.key)
      .sort();

    // A new route: add it to SCOPABLE_ROUTES with how it applies property limits.
    expect(scopable).toEqual(Object.keys(SCOPABLE_ROUTES).sort());
  });

  it('mounts every other property-bound route it lists', () => {
    const mounted = new Set(routes.map((route) => route.key));

    expect(Object.keys(OTHER_PROPERTY_BOUND_ROUTES).filter((key) => !mounted.has(key))).toEqual([]);
  });
});
