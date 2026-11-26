import type { AiService } from '../../../core/ai/ai.service';
import { DOCS_FILES } from './docs-fixture';
import { DOCS_REFRESH_MS, KitDocsService } from './kit-docs.service';

const QUESTION = { organizationId: 'organization-1', question: 'How do I bill utilities this month?', history: [] };

function build(pick: { sections: string[] } | null = { sections: ['/billing/utility-bills#monthly-run'] }) {
  const ai = { optionalObject: jest.fn().mockResolvedValue(pick) };
  return { service: new KitDocsService(ai as unknown as AiService), ai };
}

function urlOf(input: string | URL | Request): string {
  return input instanceof Request ? input.url : input.toString();
}

/** A docs site that serves `files`, or one that is down. */
function serveDocs(files: Readonly<Record<string, string>> | 'down') {
  return jest.spyOn(globalThis, 'fetch').mockImplementation((input) => {
    if (files === 'down') return Promise.reject(new TypeError('fetch failed'));
    const path = new URL(urlOf(input)).pathname;
    const body = files[path];
    return Promise.resolve(body === undefined ? new Response('Not found', { status: 404 }) : new Response(body));
  });
}

afterEach(() => jest.restoreAllMocks());

describe('KitDocsService', () => {
  it('loads every written guide from the configured docs site and skips "Coming soon" pages', async () => {
    const fetch = serveDocs(DOCS_FILES);
    const { service } = build();

    await service.refresh();

    expect(service.guides().map((guide) => guide.path)).toEqual(['/billing/utility-bills', '/tenants/move-out']);
    const fetched = fetch.mock.calls.map(([input]) => urlOf(input));
    expect(fetched).toContain('http://docs.test/llms.txt');
    expect(fetched).toContain('http://docs.test/billing/utility-bills.md');
    // The index names docs.leaseting.com, but Kit reads only the site it is configured with.
    expect(fetched.every((url) => url.startsWith('http://docs.test/'))).toBe(true);
  });

  it('picks the sections that answer a how-to question, linked to the docs page at that section', async () => {
    serveDocs(DOCS_FILES);
    const { service, ai } = build();
    await service.refresh();

    const sections = await service.sectionsFor(QUESTION);

    expect(sections.map((section) => section.url)).toEqual(['http://docs.test/billing/utility-bills#monthly-run']);
    const [[request]] = ai.optionalObject.mock.calls as [{ role: string; system: string }][];
    expect(request.role).toBe('router');
    expect(request.system).toContain('/billing/utility-bills#monthly-run');
    expect(request.system).not.toContain('set-up-your-first-property');
  });

  it('has no guide when the router names none, a made-up section, or a coming-soon page', async () => {
    serveDocs(DOCS_FILES);
    for (const sections of [[], ['/billing/late-fees#setup'], ['/getting-started/set-up-your-first-property']]) {
      const { service } = build({ sections });
      await service.refresh();
      await expect(service.sectionsFor(QUESTION)).resolves.toEqual([]);
    }
  });

  it('has no guide when the router is down, without throwing', async () => {
    serveDocs(DOCS_FILES);
    const { service } = build(null);
    await service.refresh();
    await expect(service.sectionsFor(QUESTION)).resolves.toEqual([]);
  });

  it('answers without guides when the docs site is unreachable, and asks no model', async () => {
    serveDocs('down');
    const { service, ai } = build();

    await expect(service.refresh()).resolves.toBeUndefined();

    expect(service.guides()).toEqual([]);
    await expect(service.sectionsFor(QUESTION)).resolves.toEqual([]);
    expect(ai.optionalObject).not.toHaveBeenCalled();
  });

  it('keeps the last good copy when the docs site goes down', async () => {
    serveDocs(DOCS_FILES);
    const { service } = build();
    await service.refresh();

    jest.restoreAllMocks();
    serveDocs('down');
    await service.refresh();

    expect(service.guides()).toHaveLength(2);
    await expect(service.sectionsFor(QUESTION)).resolves.toHaveLength(1);
  });

  it('keeps the last good copy when the index comes back as something else', async () => {
    serveDocs(DOCS_FILES);
    const { service } = build();
    await service.refresh();

    jest.restoreAllMocks();
    serveDocs({ '/llms.txt': '<!doctype html><title>Maintenance</title>' });
    await service.refresh();

    expect(service.guides()).toHaveLength(2);
  });

  it('reads the docs again once its copy is stale, and keeps retrying while it has none', async () => {
    const fetch = serveDocs('down');
    const { service } = build();

    service.refreshWhenStale();
    await service.refresh();
    expect(fetch).toHaveBeenCalledTimes(1);

    jest.restoreAllMocks();
    const loaded = serveDocs(DOCS_FILES);
    service.refreshWhenStale();
    await service.refresh();
    expect(service.guides()).toHaveLength(2);

    loaded.mockClear();
    service.refreshWhenStale();
    expect(loaded).not.toHaveBeenCalled();

    jest.spyOn(Date, 'now').mockReturnValue(Date.now() + DOCS_REFRESH_MS + 1);
    service.refreshWhenStale();
    await service.refresh();
    expect(loaded).toHaveBeenCalled();
  });
});
