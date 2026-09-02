import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Nest runs global guards in provider-registration order, and a module's own
 * providers are registered before the modules it imports. AudienceGuard reads
 * `request.session`, which the Better Auth guard attaches — so registering it
 * ahead of AuthModule does not fail loudly, it just makes the guard allow
 * everything. This test pins the order that keeps it enforcing.
 */
describe('AudienceModule registration', () => {
  const appModule = readFileSync(join(__dirname, '../../app.module.ts'), 'utf8');

  it('registers the audience guard through its own module', () => {
    expect(appModule).toMatch(/imports:\s*\[[\s\S]*\bAudienceModule\b/);
    expect(appModule).not.toMatch(/useClass:\s*AudienceGuard/);
  });

  it('imports it after AuthModule so the session is already on the request', () => {
    const authModuleAt = appModule.indexOf('AuthModule.forRoot');
    const audienceModuleAt = appModule.indexOf('AudienceModule,');

    expect(authModuleAt).toBeGreaterThan(-1);
    expect(audienceModuleAt).toBeGreaterThan(authModuleAt);
  });
});
