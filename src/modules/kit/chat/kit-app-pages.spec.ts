import { KIT_APP_PAGES, appPagesFor, findAppPage } from './kit-app-pages';

const titles = (permissions: Parameters<typeof appPagesFor>[0]) => appPagesFor(permissions).map((page) => page.title);

describe('KIT_APP_PAGES', () => {
  it('holds only relative, top-level routes, each once', () => {
    const routes = KIT_APP_PAGES.map((page) => page.route);
    expect(new Set(routes).size).toBe(routes.length);
    for (const route of routes) expect(route).toMatch(/^\/[a-z]+(?:-[a-z]+)*$/);
  });

  it('never links Ask Kit itself or a page with no route in the staff app', () => {
    expect(findAppPage('/kit')).toBeNull();
    expect(findAppPage('/units')).toBeNull();
  });
});

describe('appPagesFor', () => {
  it('offers a page only with every permission its route guard checks', () => {
    expect(titles(['properties:view'])).toEqual(['Dashboard', 'Properties', 'Settings']);
    expect(titles(['leases:view'])).not.toContain('Calendar');
    expect(titles(['leases:view', 'bills:view'])).toEqual(expect.arrayContaining(['Calendar', 'Leases', 'Bills']));
  });

  it('offers building notices to someone who can view them, not to everyone who sees work orders', () => {
    expect(titles(['announcements:view'])).toContain('Building notices');
    expect(titles(['maintenance_requests:view'])).not.toContain('Building notices');
  });

  it('opens Settings with any one of the cards it shows, and hides it with none', () => {
    expect(titles(['members:view'])).toContain('Settings');
    expect(titles(['kit:use'])).toEqual(['Dashboard']);
  });

  it('keeps sidebar order', () => {
    expect(titles(['properties:view', 'residents:view', 'bills:view', 'audit_log:view'])).toEqual([
      'Dashboard',
      'Properties',
      'Tenants',
      'Bills',
      'Audit log',
      'Settings',
    ]);
  });
});

describe('findAppPage', () => {
  it('matches an allowlisted route exactly, and nothing else', () => {
    expect(findAppPage('/properties')?.title).toBe('Properties');
    expect(findAppPage('/properties/0f6c1d0e')).toBeNull();
    expect(findAppPage('//evil.example/properties')).toBeNull();
    expect(findAppPage('https://app.leaseting.com/properties')).toBeNull();
    expect(findAppPage('/Properties')).toBeNull();
  });
});
