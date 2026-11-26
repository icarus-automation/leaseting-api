/** The help site's files as it serves them, cut down: two written guides and one "Coming soon" page. */

export const DOCS_BASE = 'http://docs.test';

export const LLMS_TXT = `# Leaseting Docs

> How-to guides for property managers and staff using Leaseting.

- Getting started: Setting up Leaseting for the first time.
  - [Set up your first property](https://docs.leaseting.com/getting-started/set-up-your-first-property.md): Get Leaseting ready for your first property. This guide is coming soon.
- Billing: Charging tenants for rent, utilities and other bills.
  - [Bill utilities from meter readings](https://docs.leaseting.com/billing/utility-bills.md): Bill tenants for electricity and water each month.
- Tenants: Onboarding tenants and looking after them during their lease.
  - [Move a tenant out](https://docs.leaseting.com/tenants/move-out.md): End a lease and settle the deposit.
`;

export const UTILITY_BILLS_MD = `# Bill utilities from meter readings

URL: https://docs.leaseting.com/billing/utility-bills

> Bill tenants for electricity and water each month.

Every month, each tenant owes their share of the building's electricity and water.

## Bill a whole property this month [#monthly-run]

Go to **Bills**, open **Billing tools** and choose **Utility run**. See [Choose how to price it](#rates).

1. **Pick the property and the utility.**
2. **Click Create bills.**

## How meter readings carry over [#readings]

This month's **Present** becomes next month's **Previous** automatically.

## Choose how to price it [#rates]

There are two ways to give the price.

### From total bill (the default) [#rates-total-bill]

Enter the **Provider bill total** and the **Total consumption**.

### Rate per kWh or cu.m [#rates-per-unit]

Enter your fixed price under **Rate**.

\`\`\`
## Not a heading inside a code block
\`\`\`
`;

export const MOVE_OUT_MD = `# Move a tenant out

URL: https://docs.leaseting.com/tenants/move-out

> End a lease and settle the deposit.

## End the lease [#end-lease]

Open the lease and click **End lease**.
`;

export const COMING_SOON_MD = `# Set up your first property

URL: https://docs.leaseting.com/getting-started/set-up-your-first-property

> Get Leaseting ready for your first property. This guide is coming soon.

> **Coming soon**
>
> This guide isn't written yet.
`;

/** What the docs site answers for each path, as a fetch stand-in. */
export const DOCS_FILES: Readonly<Record<string, string>> = {
  '/llms.txt': LLMS_TXT,
  '/billing/utility-bills.md': UTILITY_BILLS_MD,
  '/tenants/move-out.md': MOVE_OUT_MD,
  '/getting-started/set-up-your-first-property.md': COMING_SOON_MD,
};
