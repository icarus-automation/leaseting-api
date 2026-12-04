import type { DocsSection } from '../docs/docs-library.util';
import { appPagesFor } from './kit-app-pages';
import {
  type KitSource,
  ICARUS_WEBSITE,
  RESIDENCE_CARE_APP,
  citableSources,
  citeReply,
  readSources,
  withoutCitations,
} from './kit-citation.util';

const WEBSITE_URL = 'https://icarusautomation.tech';

/** Where a source leads: a web page, or an app route. */
function addressOf(source: KitSource): string {
  return source.kind === 'app' ? source.route : source.url;
}

function section(anchor: string, heading: string): DocsSection {
  return {
    ref: `/billing/utility-bills#${anchor}`,
    articleTitle: 'Bill utilities from meter readings',
    heading,
    level: 2,
    text: `${heading} text`,
    url: `http://docs.test/billing/utility-bills#${anchor}`,
    children: [],
  };
}

const RUN = section('monthly-run', 'Bill a whole property this month');
const READINGS = section('readings', 'How meter readings carry over');
const RATES = section('rates', 'Choose how to price it');
const CITABLE = citableSources([RUN, READINGS, RATES]);

describe('citableSources', () => {
  it('numbers the guide sections first, then Kit’s fixed sources', () => {
    expect(CITABLE.map(({ source }) => source)).toEqual([
      { kind: 'docs', title: 'Bill utilities from meter readings', section: 'Bill a whole property this month', url: RUN.url },
      { kind: 'docs', title: 'Bill utilities from meter readings', section: 'How meter readings carry over', url: READINGS.url },
      { kind: 'docs', title: 'Bill utilities from meter readings', section: 'Choose how to price it', url: RATES.url },
      ICARUS_WEBSITE.source,
      RESIDENCE_CARE_APP.source,
    ]);
  });

  it('offers the configured Residence Care download page as a source Kit can cite', () => {
    expect(RESIDENCE_CARE_APP.source).toEqual({
      kind: 'docs',
      title: 'Residence Care',
      section: 'Download',
      url: process.env.RESIDENCE_CARE_DOWNLOAD_URL ?? 'https://docs.leaseting.com/residence-care',
    });
    const reply = citeReply('Tenants download Residence Care from its download page.[2]', citableSources());
    expect(reply.content).toBe('Tenants download Residence Care from its download page.[1]');
    expect(reply.sources).toEqual([RESIDENCE_CARE_APP.source]);
  });
});

describe('citeReply', () => {
  it('saves the sections a reply cites, renumbered in reading order', () => {
    const reply = citeReply('Open **Bills** and choose `Utility run`.[3] Previous fills itself in.[2][3]', CITABLE);

    expect(reply.content).toBe('Open **Bills** and choose `Utility run`.[1] Previous fills itself in.[2][1]');
    expect(reply.sources.map(addressOf)).toEqual([RATES.url, READINGS.url]);
  });

  it('puts the marker after the full stop and reads comma, footnote and spaced forms', () => {
    expect(citeReply('Choose Utility run [1]. Then type each reading [^2] [3].', CITABLE).content).toBe(
      'Choose Utility run.[1] Then type each reading.[2][3]',
    );
    expect(citeReply('Both apply [1, 2].', CITABLE).content).toBe('Both apply.[1][2]');
  });

  it('drops a number it was not given, so a reply never cites a made-up source', () => {
    const reply = citeReply('There is no guide for late fees yet [7]. Try again later.[0]', citableSources());
    expect(reply).toEqual({ content: 'There is no guide for late fees yet. Try again later.', sources: [] });
  });

  it('turns a link to a listed source into its marker and removes every other address', () => {
    const reply = citeReply(
      'See [the guide](http://docs.test/billing/utility-bills#readings) or https://example.com/hack. ' +
        'We are at https://icarusautomation.tech/.',
      CITABLE,
    );
    expect(reply.content).toBe('See the guide[1] or. We are at.[2]');
    expect(reply.sources.map(addressOf)).toEqual([READINGS.url, WEBSITE_URL]);
  });

  it('cites a page-level link as the first listed section of that page', () => {
    const reply = citeReply('All of it is in the guide: http://docs.test/billing/utility-bills', CITABLE);
    expect(reply.sources.map(addressOf)).toEqual([RUN.url]);
  });

  it('removes a trailing list of sources and footnote lines', () => {
    const reply = citeReply(
      'Choose Utility run.[1]\n\nSources:\n[1] Bill utilities from meter readings\n[^2]: How readings carry over',
      CITABLE,
    );
    expect(reply.content).toBe('Choose Utility run.[1]');
  });

  it('keeps one chip for a run of steps on the same source, but never merges paragraphs', () => {
    const reply = citeReply(
      'Go to Bills.[1]\n\n1. Pick the property.[1]\n2. Set the rate.[1]\n3. Type the readings.[1]\n\nPrevious fills itself in.[2] It carries over.[2] Rates differ.[3][1]',
      CITABLE,
    );
    expect(reply.content).toBe(
      'Go to Bills.[1]\n\n1. Pick the property.\n2. Set the rate.\n3. Type the readings.[1]\n\nPrevious fills itself in. It carries over.[2] Rates differ.[3][1]',
    );
    expect(reply.sources.map(addressOf)).toEqual([RUN.url, READINGS.url, RATES.url]);
  });

  it('drops a source list written out as lines, with or without a heading', () => {
    const leaked = citeReply(
      'Ask support at Icarus.Automation.\n\n1. Icarus.Automation › Website\n- **Bill utilities from meter readings > How meter readings carry over**',
      CITABLE,
    );
    expect(leaked).toEqual({ content: 'Ask support at Icarus.Automation.', sources: [] });

    const headed = citeReply('Choose Utility run.[1]\n\n**Sources**\n[1] Bill utilities from meter readings', CITABLE);
    expect(headed.content).toBe('Choose Utility run.[1]');
  });

  it('keeps a closing paragraph that merely starts with the word "Sources"', () => {
    const text = 'Collections are up.\n\nSources of income this month are rent and parking.';
    expect(citeReply(text, CITABLE).content).toBe(text);
  });

  it('keeps list indentation and plain text untouched', () => {
    const text = '1. **Pick the property.**\n   - Electricity or water\n2. Type `f()` as is.';
    expect(citeReply(text, CITABLE)).toEqual({ content: text, sources: [] });
  });
});

describe('withoutCitations', () => {
  it('strips another turn’s markers before the model reads it in history', () => {
    expect(withoutCitations('Open Bills.[1] Then type the reading [2].')).toBe('Open Bills. Then type the reading.');
  });
});

describe('readSources', () => {
  it('reads saved sources back and never a malformed or non-web link', () => {
    // Saved before sources had a kind: read as the web pages they were.
    expect(readSources([{ title: 'Guide', section: null, url: 'https://docs.leaseting.com/a#b' }])).toEqual([
      { kind: 'docs', title: 'Guide', section: null, url: 'https://docs.leaseting.com/a#b' },
    ]);
    expect(readSources([{ title: 'Bad', section: null, url: 'javascript:alert(1)' }])).toEqual([]);
    expect(readSources(null)).toEqual([]);
    expect(readSources(undefined)).toEqual([]);
  });
});

describe('app page sources', () => {
  const PAGES = appPagesFor(['properties:view', 'bills:view']);
  const WITH_PAGES = citableSources([RUN], PAGES);
  const numberOf = (title: string) =>
    WITH_PAGES.findIndex(({ source }) => source.kind === 'app' && source.title === title) + 1;

  it('lists the pages the asker may open after the guide and the fixed sources', () => {
    expect(WITH_PAGES.map(({ source }) => source.kind)).toEqual(['docs', 'docs', 'docs', 'app', 'app', 'app', 'app']);
    expect(WITH_PAGES[3].source).toEqual({ kind: 'app', title: 'Dashboard', section: null, route: '/dashboard' });
  });

  it('saves a cited page as an app source with its relative route', () => {
    const reply = citeReply(`Go to Properties and click New property.[${numberOf('Properties')}][1]`, WITH_PAGES);
    expect(reply.content).toBe('Go to Properties and click New property.[1][2]');
    expect(reply.sources).toEqual([
      { kind: 'app', title: 'Properties', section: null, route: '/properties' },
      expect.objectContaining({ kind: 'docs', url: RUN.url }),
    ]);
  });

  it('turns a written route or a link to it into the page, and drops any other app path', () => {
    const reply = citeReply('Open [Properties](/properties), then `/bills`. Units are at [Units](/units).', WITH_PAGES);
    expect(reply.content).toBe('Open Properties[1], then.[2] Units are at Units.');
    expect(reply.sources.map(addressOf)).toEqual(['/properties', '/bills']);
  });

  it('cannot cite a page the asker may not open: it is not on their list', () => {
    const limited = citableSources([], appPagesFor(['bills:view']));
    expect(limited.map(({ source }) => source.title)).toEqual([
      'Icarus.Automation',
      'Residence Care',
      'Dashboard',
      'Bills',
      'Settings',
    ]);
    expect(citeReply('Open Audit log.[9] Or Properties.[6]', limited)).toEqual({
      content: 'Open Audit log. Or Properties.',
      sources: [],
    });
  });

  it('drops an echoed page line but keeps a line that is only a page name', () => {
    const reply = citeReply('Where to look:\n- Bills\n\n3. App page › Properties', WITH_PAGES);
    expect(reply.content).toBe('Where to look:\n- Bills');
  });

  it('reads back only allowlisted routes', () => {
    const page = { kind: 'app', title: 'Properties', section: null, route: '/properties' };
    expect(readSources([page])).toEqual([page]);
    expect(readSources([{ ...page, route: '/admin' }])).toEqual([]);
    expect(readSources([{ ...page, route: '//evil.example' }])).toEqual([]);
    expect(readSources([{ ...page, route: 'https://evil.example/properties' }])).toEqual([]);
  });
});

describe('pages named but not cited', () => {
  const PAGES = citableSources([RUN], appPagesFor(['properties:view', 'bills:view']));

  it('cites the page a sentence sends the user to, beside the guide it rests on', () => {
    const reply = citeReply('Open **Bills**, open **Billing tools** and choose **Utility run**.[1] Then type the readings.', PAGES);
    expect(reply.content).toBe('Open **Bills**, open **Billing tools** and choose **Utility run**.[1][2] Then type the readings.');
    expect(reply.sources.map(addressOf)).toEqual([RUN.url, '/bills']);
  });

  it('links a page once when the model already cited it, and in Taglish too', () => {
    expect(citeReply('Go to Properties and click New property.[5]', PAGES).sources.map(addressOf)).toEqual(['/properties']);
    expect(citeReply('Pumunta sa Properties at i-click ang New property.', PAGES).content).toBe(
      'Pumunta sa Properties at i-click ang New property.[1]',
    );
  });

  it('ends the link at the sentence or the list item, not at a decimal point', () => {
    expect(citeReply('1. Open Bills\n2. Pay ₱90.00 per cu.m.', PAGES).content).toBe('1. Open Bills[1]\n2. Pay ₱90.00 per cu.m.');
  });

  it('never links a page the asker may not open, or a word that only looks like a page', () => {
    const reply = citeReply('Open Audit log. Your bills are due. Billing tools has the run. Bills are paid monthly.', PAGES);
    expect(reply.sources).toEqual([]);
  });
});
