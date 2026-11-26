import { COMING_SOON_MD, DOCS_BASE, LLMS_TXT, UTILITY_BILLS_MD } from './docs-fixture';
import { isComingSoon, pagePath, parseArticle, parseLlmsIndex } from './docs-library.util';

const UTILITY_ENTRY = {
  title: 'Bill utilities from meter readings',
  summary: 'Bill tenants for electricity and water each month.',
  category: 'Billing',
  path: '/billing/utility-bills',
};

describe('parseLlmsIndex', () => {
  it('reads every article with its category, as a path on the docs site', () => {
    expect(parseLlmsIndex(LLMS_TXT)).toEqual([
      expect.objectContaining({ path: '/getting-started/set-up-your-first-property', category: 'Getting started' }),
      { ...UTILITY_ENTRY },
      expect.objectContaining({ path: '/tenants/move-out', category: 'Tenants', title: 'Move a tenant out' }),
    ]);
  });

  it('keeps only plain article paths, whatever host the link names', () => {
    expect(pagePath('https://evil.example/billing/utility-bills.md')).toBe('/billing/utility-bills');
    expect(pagePath('javascript:alert(1)')).toBeNull();
    expect(pagePath('https://docs.leaseting.com/../etc/passwd')).toBe('/etc/passwd');
    expect(pagePath('https://docs.leaseting.com/billing/utility bills.md')).toBeNull();
    expect(parseLlmsIndex('- Billing: x\n  - [Odd](https://x.test/a b.md): no')).toEqual([]);
  });
});

describe('parseArticle', () => {
  const article = parseArticle(UTILITY_ENTRY, UTILITY_BILLS_MD, DOCS_BASE);

  it('splits the article at its headings, each linked to the docs page at its own id', () => {
    expect(article?.sections.map((section) => [section.ref, section.heading, section.url])).toEqual([
      ['/billing/utility-bills', null, 'http://docs.test/billing/utility-bills'],
      ['/billing/utility-bills#monthly-run', 'Bill a whole property this month', 'http://docs.test/billing/utility-bills#monthly-run'],
      ['/billing/utility-bills#readings', 'How meter readings carry over', 'http://docs.test/billing/utility-bills#readings'],
      ['/billing/utility-bills#rates', 'Choose how to price it', 'http://docs.test/billing/utility-bills#rates'],
      ['/billing/utility-bills#rates-total-bill', 'From total bill (the default)', 'http://docs.test/billing/utility-bills#rates-total-bill'],
      ['/billing/utility-bills#rates-per-unit', 'Rate per kWh or cu.m', 'http://docs.test/billing/utility-bills#rates-per-unit'],
    ]);
  });

  it('drops the title, URL and description lines the site adds above the body', () => {
    expect(article?.sections[0].text).toBe(
      "Every month, each tenant owes their share of the building's electricity and water.",
    );
  });

  it('lists the ### sections under their ## and keeps a heading inside a code block as text', () => {
    const rates = article?.sections.find((section) => section.ref.endsWith('#rates'));
    expect(rates?.children).toEqual(['/billing/utility-bills#rates-total-bill', '/billing/utility-bills#rates-per-unit']);
    expect(article?.sections.at(-1)?.text).toContain('## Not a heading inside a code block');
  });

  it('gives Kit the words of links inside a section, not their targets', () => {
    const run = article?.sections.find((section) => section.ref.endsWith('#monthly-run'));
    expect(run?.text).toContain('See Choose how to price it.');
    expect(run?.text).not.toContain('](#rates)');
  });

  it('treats a "Coming soon" page as no source at all', () => {
    expect(isComingSoon(COMING_SOON_MD)).toBe(true);
    expect(isComingSoon(UTILITY_BILLS_MD)).toBe(false);
    const entry = { ...UTILITY_ENTRY, path: '/getting-started/set-up-your-first-property' };
    expect(parseArticle(entry, COMING_SOON_MD, DOCS_BASE)).toBeNull();
  });

  it('keeps a base URL path and trims its slash', () => {
    const nested = parseArticle(UTILITY_ENTRY, UTILITY_BILLS_MD, 'https://example.test/help/');
    expect(nested?.sections[1].url).toBe('https://example.test/help/billing/utility-bills#monthly-run');
  });
});
