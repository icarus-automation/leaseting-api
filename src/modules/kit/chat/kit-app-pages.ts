import { REPORT_PERMISSIONS, type Permission } from '../../../core/auth/permissions';

/**
 * A Leaseting page Kit may link to. Kit never builds an app URL itself: it
 * can only cite one of these, and only when the asker may open it.
 */
export interface KitAppPage {
  /** The page's sidebar label in the staff app. */
  title: string;
  /** Relative to the staff app, so it works on any domain. */
  route: string;
  /** The page opens only with every one of these. */
  allOf?: readonly Permission[];
  /** The page opens with any one of these: Settings shows the cards a member may see, Reports the reports. */
  anyOf?: readonly Permission[];
  /** What the page is for, as Kit reads it. Button names match the app's own labels. */
  use: string;
}

/**
 * The staff app's top-level pages, mirroring leaseting-client's `app.routes.ts`
 * and the permissions its route guards and sidebar check. Ask Kit, the login
 * and the public privacy page are left out: Kit has no reason to send anyone
 * there. Units have no page of their own; they live under Properties.
 */
export const KIT_APP_PAGES: readonly KitAppPage[] = [
  { title: 'Dashboard', route: '/dashboard', use: "today's overview: what needs attention now" },
  {
    title: 'Calendar',
    route: '/calendar',
    allOf: ['leases:view', 'bills:view'],
    use: 'lease and bill dates on a calendar',
  },
  {
    title: 'Properties',
    route: '/properties',
    allOf: ['properties:view'],
    use: 'properties, their floors and units. The New property button adds a property',
  },
  {
    title: 'Tenants',
    route: '/residents',
    allOf: ['residents:view'],
    use: "tenant records and onboarding. A tenant's profile shows the deposits held for them. The New tenant button adds a tenant",
  },
  {
    title: 'Leases',
    route: '/leases',
    allOf: ['leases:view'],
    use: "leases and their terms. A lease's page holds its deposit: Apply to bill and Refund are there",
  },
  {
    title: 'Bills',
    route: '/bills',
    allOf: ['bills:view'],
    use: 'bills and payments. The New bill button adds one bill; the Generate menu holds the utility run, rent bills, association dues and the statement of account',
  },
  {
    title: 'Work Orders',
    route: '/work-orders',
    allOf: ['maintenance_requests:view'],
    use: 'maintenance requests and repairs. A request holds the replies with the tenant and the internal notes',
  },
  {
    title: 'Building notices',
    route: '/notices',
    allOf: ['announcements:view'],
    use: 'notices tenants read in Residence Care. The New notice button writes one',
  },
  { title: 'Parking Overview', route: '/parking', allOf: ['parking:view'], use: 'parking sessions and terminals' },
  {
    title: 'Parking passes',
    route: '/parking-passes',
    allOf: ['parking:view'],
    use: 'monthly parking passes. The Sell pass button sells one',
  },
  { title: 'Reports', route: '/reports', anyOf: REPORT_PERMISSIONS, use: 'collections, arrears and other reports' },
  { title: 'Audit log', route: '/audit-log', allOf: ['audit_log:view'], use: 'who changed what, and when' },
  {
    title: 'Settings',
    route: '/settings',
    anyOf: [
      'organization:view',
      'members:view',
      'roles:view',
      'properties:view',
      'bills:view',
      'payments:view',
      'parking:view',
    ],
    use: 'organization, users and roles, charge items, late fees, payment destinations and parking setup',
  },
];

/** The pages someone holding `permissions` may open, in sidebar order. */
export function appPagesFor(permissions: readonly Permission[]): KitAppPage[] {
  const held = new Set(permissions);
  return KIT_APP_PAGES.filter(
    (page) =>
      (page.allOf ?? []).every((code) => held.has(code)) &&
      (!page.anyOf || page.anyOf.some((code) => held.has(code))),
  );
}

/** The allowlisted page at `route`, or null: anything else is never a link. */
export function findAppPage(route: string): KitAppPage | null {
  return KIT_APP_PAGES.find((page) => page.route === route) ?? null;
}
