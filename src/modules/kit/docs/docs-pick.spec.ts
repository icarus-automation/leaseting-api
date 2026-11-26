import { DOCS_BASE, MOVE_OUT_MD, UTILITY_BILLS_MD } from './docs-fixture';
import { type DocsArticle, parseArticle } from './docs-library.util';
import { docsPickPrompt, pickedSections } from './docs-pick';

function articles(): DocsArticle[] {
  const utility = parseArticle(
    { title: 'Bill utilities from meter readings', summary: 'Monthly utility bills.', category: 'Billing', path: '/billing/utility-bills' },
    UTILITY_BILLS_MD,
    DOCS_BASE,
  );
  const moveOut = parseArticle(
    { title: 'Move a tenant out', summary: 'End a lease.', category: 'Tenants', path: '/tenants/move-out' },
    MOVE_OUT_MD,
    DOCS_BASE,
  );
  return [utility, moveOut].filter((article) => article !== null);
}

describe('docsPickPrompt', () => {
  it('lists every written article with the refs of its sections, nested as on the page', () => {
    const prompt = docsPickPrompt(articles());
    expect(prompt).toContain('### Bill utilities from meter readings (Billing)');
    expect(prompt).toContain('- /billing/utility-bills#monthly-run: Bill a whole property this month');
    expect(prompt).toContain('  - /billing/utility-bills#rates-per-unit: Rate per kWh or cu.m');
    expect(prompt).toContain('- /billing/utility-bills: opening paragraph');
    expect(prompt).toContain('- /tenants/move-out#end-lease: End the lease');
    expect(prompt).toContain('{"sections": []}');
  });
});

describe('pickedSections', () => {
  it('returns the picked sections in the router’s order, across articles', () => {
    const picked = pickedSections(articles(), ['/tenants/move-out#end-lease', '/billing/utility-bills#monthly-run']);
    expect(picked.map((section) => section.url)).toEqual([
      'http://docs.test/tenants/move-out#end-lease',
      'http://docs.test/billing/utility-bills#monthly-run',
    ]);
  });

  it('brings a picked ## section’s ### sections along, once each', () => {
    const picked = pickedSections(articles(), [
      '/billing/utility-bills#rates',
      '/billing/utility-bills#rates-per-unit',
    ]);
    expect(picked.map((section) => section.ref)).toEqual([
      '/billing/utility-bills#rates',
      '/billing/utility-bills#rates-total-bill',
      '/billing/utility-bills#rates-per-unit',
    ]);
  });

  it('drops refs that name no section, so the router cannot invent a source', () => {
    expect(
      pickedSections(articles(), ['/billing/late-fees#setup', '/getting-started/set-up-your-first-property', 'nonsense']),
    ).toEqual([]);
  });

  it('reads a ref written back with the docs host, a .md suffix or spaces', () => {
    const picked = pickedSections(articles(), [' https://docs.leaseting.com/billing/utility-bills.md#readings ']);
    expect(picked.map((section) => section.ref)).toEqual(['/billing/utility-bills#readings']);
  });

  it('keeps the guide text within its budget', () => {
    const picked = pickedSections(
      articles(),
      ['/billing/utility-bills#monthly-run', '/billing/utility-bills#readings'],
      40,
    );
    expect(picked).toHaveLength(1);
    expect(picked[0].text.length).toBeLessThanOrEqual(41);
    expect(picked[0].text.endsWith('…')).toBe(true);
  });

  it('takes at most four picks', () => {
    const refs = [
      '/billing/utility-bills',
      '/billing/utility-bills#monthly-run',
      '/billing/utility-bills#readings',
      '/tenants/move-out#end-lease',
      '/billing/utility-bills#rates-per-unit',
    ];
    expect(pickedSections(articles(), refs).map((section) => section.ref)).not.toContain(
      '/billing/utility-bills#rates-per-unit',
    );
  });
});
