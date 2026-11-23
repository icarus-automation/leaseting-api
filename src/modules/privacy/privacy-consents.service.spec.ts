import { ConflictException } from '@nestjs/common';
import { AuditAction, AuditTargetType, PrivacyConsentSource } from '@prisma/client';

import { propertyScopeServiceFor } from '../../core/auth/property-scope.fixture';
import { privacyStore, PrivacyStore } from './privacy.fixture';
import { PortalConsentAccount, PrivacyConsentsService, STALE_NOTICE_MESSAGE } from './privacy-consents.service';
import { ensurePrivacyNotice } from './privacy-notice.starter';

describe('PrivacyConsentsService', () => {
  const account: PortalConsentAccount = {
    userId: 'user-ada',
    residentId: 'resident-1',
    organizationId: 'org-1',
    email: 'ada@example.com',
    firstName: 'Ada',
    lastName: 'Lovelace',
  };
  const staff = { id: 'user-staff', name: 'Leaseting Admin', email: 'admin@leaseting.com' };
  const resident = { id: 'resident-1', firstName: 'Ada', lastName: 'Lovelace' };

  let store: PrivacyStore;
  let audit: { record: jest.Mock };
  let service: PrivacyConsentsService;

  beforeEach(() => {
    store = privacyStore();
    audit = { record: jest.fn().mockResolvedValue(undefined) };
    service = new PrivacyConsentsService(store.prisma, store.tenantPrisma, propertyScopeServiceFor(), audit as never);
  });

  describe('Residence Care', () => {
    it('asks a resident who has never agreed', async () => {
      const status = await service.getPortalStatus(account);

      expect(status).toMatchObject({ version: 1, consentRequired: true });
      expect(status.publicUrl).toBe('http://localhost:4200/privacy/brickstone-living');
    });

    it('stops asking once the resident agrees to the current version', async () => {
      const notice = await service.getPortalNotice(account);

      const agreed = await service.agreeInPortal(account, notice.id);

      expect(agreed.agreedAt).toBeInstanceOf(Date);
      await expect(service.getPortalStatus(account)).resolves.toMatchObject({ consentRequired: false });
      expect(store.consents).toEqual([
        expect.objectContaining({
          residentId: 'resident-1',
          noticeVersionId: notice.id,
          source: PrivacyConsentSource.TENANT_APP,
          recordedById: 'user-ada',
          recordedByName: 'Ada Lovelace',
          recordedByEmail: 'ada@example.com',
          onboardingId: null,
        }),
      ]);
    });

    it('asks again on the next open after the organization publishes a newer version', async () => {
      const v1 = await service.getPortalNotice(account);
      await service.agreeInPortal(account, v1.id);

      store.publishVersion('Brickstone Living now also keeps CCTV footage of the lobby for 30 days.');

      const status = await service.getPortalStatus(account);
      expect(status).toMatchObject({ version: 2, consentRequired: true });
      const notice = await service.getPortalNotice(account);
      expect(notice).toMatchObject({ version: 2, agreedAt: null, organizationName: 'Brickstone Living' });
      expect(notice.body).toContain('CCTV');

      await service.agreeInPortal(account, notice.id);
      await expect(service.getPortalStatus(account)).resolves.toMatchObject({ consentRequired: false });
      expect(store.consents.map((consent) => consent.noticeVersionId)).toEqual([v1.id, notice.id]);
    });

    it('refuses agreement to a version that is no longer current', async () => {
      const v1 = await service.getPortalNotice(account);
      store.publishVersion('A newer notice published while the resident was reading.');

      await expect(service.agreeInPortal(account, v1.id)).rejects.toThrow(new ConflictException(STALE_NOTICE_MESSAGE));
      expect(store.consents).toHaveLength(0);
    });

    it('still asks in the app when only staff attested the current version', async () => {
      const notice = await ensurePrivacyNotice(store.tx, store.organization);
      await service.attestInOnboarding(store.tx, {
        organizationId: 'org-1',
        onboardingId: 'ob-1',
        resident,
        noticeVersionId: notice.id,
        actor: staff,
        propertyId: 'property-1',
      });

      await expect(service.getPortalStatus(account)).resolves.toMatchObject({ consentRequired: true });
    });

    it('asks a new login again, after the resident deleted their app account, and keeps both records', async () => {
      const notice = await service.getPortalNotice(account);
      await service.agreeInPortal(account, notice.id);

      // Staff gave a new login after the old one was deleted: same resident, new user.
      const newLogin = { ...account, userId: 'user-ada-2' };
      await expect(service.getPortalStatus(newLogin)).resolves.toMatchObject({ consentRequired: true });
      await expect(service.getPortalNotice(newLogin)).resolves.toMatchObject({ agreedAt: null });

      await service.agreeInPortal(newLogin, notice.id);

      await expect(service.getPortalStatus(newLogin)).resolves.toMatchObject({ consentRequired: false });
      expect(store.consents.map((consent) => [consent.noticeVersionId, consent.recordedById])).toEqual([
        [notice.id, 'user-ada'],
        [notice.id, 'user-ada-2'],
      ]);
      expect(audit.record).toHaveBeenCalledTimes(2);
    });

    it('keeps the first record when the resident taps agree twice', async () => {
      const notice = await service.getPortalNotice(account);

      const first = await service.agreeInPortal(account, notice.id);
      const second = await service.agreeInPortal(account, notice.id);

      expect(second.agreedAt).toEqual(first.agreedAt);
      expect(store.consents).toHaveLength(1);
      expect(audit.record).toHaveBeenCalledTimes(1);
    });

    it('logs the agreement with the resident as the actor, in the same transaction', async () => {
      store.tx.lease.findFirst = (() =>
        Promise.resolve({ unit: { propertyId: 'property-1' } })) as unknown as typeof store.tx.lease.findFirst;
      const notice = await service.getPortalNotice(account);

      await service.agreeInPortal(account, notice.id);

      expect(audit.record).toHaveBeenCalledWith(store.tx, {
        organizationId: 'org-1',
        action: AuditAction.PRIVACY_CONSENT_RECORDED,
        actor: { id: 'user-ada', name: 'Ada Lovelace', email: 'ada@example.com' },
        target: { type: AuditTargetType.PRIVACY_CONSENT, id: store.consents[0].id, label: 'Ada Lovelace' },
        propertyId: 'property-1',
        after: { noticeVersion: 1, source: 'Residence Care' },
      });
    });
  });

  describe('the onboarding attestation', () => {
    it('records the staff member, the onboarding, and the version, with its audit row', async () => {
      const notice = await ensurePrivacyNotice(store.tx, store.organization);

      await service.attestInOnboarding(store.tx, {
        organizationId: 'org-1',
        onboardingId: 'ob-1',
        resident,
        noticeVersionId: notice.id,
        actor: staff,
        propertyId: 'property-1',
      });

      expect(store.consents).toEqual([
        expect.objectContaining({
          source: PrivacyConsentSource.STAFF_ATTESTED,
          noticeVersionId: notice.id,
          onboardingId: 'ob-1',
          recordedById: 'user-staff',
          recordedByName: 'Leaseting Admin',
        }),
      ]);
      expect(audit.record).toHaveBeenCalledWith(
        store.tx,
        expect.objectContaining({
          action: AuditAction.PRIVACY_CONSENT_RECORDED,
          actor: staff,
          propertyId: 'property-1',
          after: { noticeVersion: 1, source: 'Signed consent form' },
        }),
      );
      await expect(service.hasAttestation('ob-1', 'resident-1')).resolves.toBe(true);
      await expect(service.hasAttestation('ob-1', 'resident-2')).resolves.toBe(false);
    });

    it('adds nothing when the step is saved again for the same tenant and version', async () => {
      const notice = await ensurePrivacyNotice(store.tx, store.organization);
      const input = {
        organizationId: 'org-1',
        onboardingId: 'ob-1',
        resident,
        noticeVersionId: notice.id,
        actor: staff,
        propertyId: null,
      };

      await service.attestInOnboarding(store.tx, input);
      await service.attestInOnboarding(store.tx, input);

      expect(store.consents).toHaveLength(1);
    });

    it('refuses a version that is no longer current', async () => {
      const v1 = await ensurePrivacyNotice(store.tx, store.organization);
      store.publishVersion('Version 2 of the notice.');

      await expect(
        service.attestInOnboarding(store.tx, {
          organizationId: 'org-1',
          onboardingId: 'ob-1',
          resident,
          noticeVersionId: v1.id,
          actor: staff,
          propertyId: null,
        }),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(store.consents).toHaveLength(0);
    });

    it('shows the wizard the current notice and what this onboarding recorded', async () => {
      const notice = await ensurePrivacyNotice(store.tx, store.organization);
      await service.attestInOnboarding(store.tx, {
        organizationId: 'org-1',
        onboardingId: 'ob-1',
        resident,
        noticeVersionId: notice.id,
        actor: staff,
        propertyId: null,
      });

      const privacy = await service.getOnboardingPrivacy('ob-1', 'resident-1');

      expect(privacy.notice).toMatchObject({ id: notice.id, version: 1 });
      expect(privacy.consent).toMatchObject({
        noticeVersion: 1,
        recordedBy: { id: 'user-staff', name: 'Leaseting Admin', email: 'admin@leaseting.com' },
      });
      await expect(service.getOnboardingPrivacy('ob-1', null)).resolves.toMatchObject({ consent: null });
    });
  });

  describe('consent history on the tenant', () => {
    it('lists every record newest first and says whether the latest version is accepted', async () => {
      const v1 = await ensurePrivacyNotice(store.tx, store.organization);
      await service.attestInOnboarding(store.tx, {
        organizationId: 'org-1',
        onboardingId: 'ob-1',
        resident,
        noticeVersionId: v1.id,
        actor: staff,
        propertyId: null,
      });
      await service.agreeInPortal(account, v1.id);
      const v2 = store.publishVersion('Version 2 of the notice.');

      const pending = await service.getResidentConsents('resident-1');

      expect(pending.currentNotice).toMatchObject({ id: v2.id, version: 2 });
      expect(pending.current).toEqual({ accepted: false, staffAttestedAt: null, tenantAppAt: null });
      expect(pending.consents.map((consent) => [consent.source, consent.noticeVersion.version])).toEqual([
        [PrivacyConsentSource.TENANT_APP, 1],
        [PrivacyConsentSource.STAFF_ATTESTED, 1],
      ]);
      expect(pending.consents[1].recordedBy).toEqual({ id: 'user-staff', name: 'Leaseting Admin', email: 'admin@leaseting.com' });

      await service.agreeInPortal(account, v2.id);
      const accepted = await service.getResidentConsents('resident-1');

      expect(accepted.current).toMatchObject({ accepted: true, staffAttestedAt: null });
      expect(accepted.current.tenantAppAt).toBeInstanceOf(Date);
      expect(accepted.consents[0]).toMatchObject({ source: PrivacyConsentSource.TENANT_APP, noticeVersion: { version: 2 } });
    });
  });
});
