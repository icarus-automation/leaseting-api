import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { AuditAction, AuditTargetType } from '@prisma/client';

import { ensurePrivacyNotice, starterPrivacyNotice } from './privacy-notice.starter';
import { normalizeNoticeBody } from './dto/publish-privacy-notice.dto';
import { privacyStore, PrivacyStore } from './privacy.fixture';
import { PrivacyNoticesService } from './privacy-notices.service';

describe('PrivacyNoticesService', () => {
  const owner = { id: 'user-owner', name: 'Leaseting Admin', email: 'admin@leaseting.com' };
  const OUR_NOTICE = 'Brickstone Living keeps your ID, proof of income, and prior address to review your application.';

  let store: PrivacyStore;
  let audit: { record: jest.Mock };
  let service: PrivacyNoticesService;

  beforeEach(() => {
    store = privacyStore();
    audit = { record: jest.fn().mockResolvedValue(undefined) };
    service = new PrivacyNoticesService(store.prisma, store.tenantPrisma, audit as never);
  });

  describe('the starter notice', () => {
    it('names the organization and its address, and covers the documents Leaseting collects', () => {
      const body = starterPrivacyNotice(store.organization);

      expect(body).toContain('Brickstone Living ("we")');
      expect(body).toContain('valid government ID, proof of income, and your prior address');
      expect(body).toContain('Data Privacy Act of 2012');
      expect(body).toContain('contact our office at 624 Quezon Ave., Quezon City.');
    });

    it('is published once as version 1, however many readers arrive first', async () => {
      const first = await ensurePrivacyNotice(store.tx, store.organization);
      const second = await ensurePrivacyNotice(store.tx, store.organization);

      expect(first).toMatchObject({ version: 1, isStarter: true, publishedById: null });
      expect(second.id).toBe(first.id);
      expect(store.versions).toHaveLength(1);
    });

    it('asks the owner to review it until the organization publishes its own', async () => {
      const notice = await service.getNotice();

      expect(notice.needsReview).toBe(true);
      expect(notice.current).toMatchObject({ version: 1, isStarter: true, publishedBy: null });
      expect(notice.publicUrl).toBe('http://localhost:4200/privacy/brickstone-living');
    });
  });

  describe('publish', () => {
    it('saves the edit as version 2 with who published it, and keeps version 1 readable', async () => {
      await service.getNotice();

      const notice = await service.publish(OUR_NOTICE, owner);

      expect(notice.current).toMatchObject({
        version: 2,
        body: OUR_NOTICE,
        isStarter: false,
        publishedBy: { id: owner.id, name: owner.name, email: owner.email },
      });
      expect(notice.needsReview).toBe(false);
      expect(notice.versions.map((version) => version.version)).toEqual([2, 1]);
      expect(notice.versions[0]).not.toHaveProperty('body');
      await expect(service.getVersion(1)).resolves.toMatchObject({ version: 1, isStarter: true });
      expect(store.versions.find((version) => version.version === 1)?.body).toBe(
        starterPrivacyNotice(store.organization),
      );
    });

    it('numbers each publish after the latest version', async () => {
      await service.publish(OUR_NOTICE, owner);
      const third = await service.publish(`${OUR_NOTICE} We keep payment proofs for three years.`, owner);

      expect(third.current.version).toBe(3);
      expect(third.versions.map((version) => version.version)).toEqual([3, 2, 1]);
    });

    it('writes the audit row in the same transaction as the new version', async () => {
      await service.publish(OUR_NOTICE, owner);

      const published = store.versions.find((version) => version.version === 2)!;
      expect(audit.record).toHaveBeenCalledWith(store.tx, {
        organizationId: 'org-1',
        action: AuditAction.PRIVACY_NOTICE_PUBLISHED,
        actor: owner,
        target: { type: AuditTargetType.PRIVACY_NOTICE, id: published.id, label: 'Privacy notice v2' },
        propertyId: null,
        before: { version: 1 },
        after: { version: 2 },
      });
    });

    it('refuses the same text again, since every version asks residents to agree again', async () => {
      await service.publish(OUR_NOTICE, owner);

      await expect(service.publish(OUR_NOTICE, owner)).rejects.toBeInstanceOf(BadRequestException);
      expect(store.versions).toHaveLength(2);
      expect(audit.record).toHaveBeenCalledTimes(1);
    });

    it('lets the owner adopt the starter as it stands', async () => {
      const starter = (await service.getNotice()).current.body;

      const notice = await service.publish(starter, owner);

      expect(notice.current).toMatchObject({ version: 2, isStarter: false });
      expect(notice.needsReview).toBe(false);
    });

    it('answers 409 when someone else published the same version number first', async () => {
      await service.getNotice();
      const table = store.tx.privacyNoticeVersion as unknown as { create: (args: unknown) => Promise<unknown> };
      const create = table.create;
      table.create = (args) => {
        store.publishVersion('Published by someone else a moment ago.');
        return create(args);
      };

      await expect(service.publish(OUR_NOTICE, owner)).rejects.toBeInstanceOf(ConflictException);
    });
  });

  describe('getVersion', () => {
    it('404s on a version that was never published', async () => {
      await service.getNotice();

      await expect(service.getVersion(7)).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('the public page', () => {
    it('always shows the current version, with the organization name and version date', async () => {
      await service.getNotice();
      const v2 = store.publishVersion(OUR_NOTICE, new Date('2026-11-20T02:00:00Z'));

      const page = await service.getPublicNotice('brickstone-living');

      expect(page).toEqual({
        organization: { name: 'Brickstone Living', logo: null },
        version: 2,
        publishedAt: v2.publishedAt,
        body: OUR_NOTICE,
      });
    });

    it('404s on an unknown organization', async () => {
      await expect(service.getPublicNotice('nobody')).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('normalizeNoticeBody', () => {
    it('stores one body whatever the browser sends', () => {
      expect(normalizeNoticeBody('  ## Heading  \r\n- One   \r\n\r\nLast line\t\n\n')).toBe(
        '## Heading\n- One\n\nLast line',
      );
    });
  });
});
