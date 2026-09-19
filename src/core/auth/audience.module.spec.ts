import { readFileSync } from 'node:fs';
import { join } from 'node:path';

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
