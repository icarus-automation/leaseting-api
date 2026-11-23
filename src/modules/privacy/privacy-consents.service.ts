import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import {
  AuditAction,
  AuditTargetType,
  Prisma,
  PrivacyConsent,
  PrivacyConsentSource,
  PrivacyNoticeVersion,
} from '@prisma/client';

import { dateOnlyToday } from '../../common/utils/date.util';
import { PropertyScopeService } from '../../core/auth/property-scope.service';
import { PrismaService } from '../../core/database/prisma.service';
import { runInTenantTransaction } from '../../core/database/tenant-context';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { AuditActor, AuditEventsService } from '../audit-events/audit-events.service';
import { activeLeaseFilter } from '../leases/lease-filters.util';
import { CurrentPrivacyNotice, toCurrentNotice } from './privacy-notice.records';
import { loadCurrentNotice } from './privacy-notices.service';

/** How each source reads in the audit log. */
export const CONSENT_SOURCE_LABELS: Record<PrivacyConsentSource, string> = {
  [PrivacyConsentSource.STAFF_ATTESTED]: 'Signed consent form',
  [PrivacyConsentSource.TENANT_APP]: 'Residence Care',
};

export const STALE_NOTICE_MESSAGE = 'A newer privacy notice was published. Read it, then agree again.';

export interface PrivacyConsentItem {
  id: string;
  source: PrivacyConsentSource;
  noticeVersion: { id: string; version: number; publishedAt: Date };
  recordedAt: Date;
  /** The staff member who attested, or the resident's own login. As they were at the time. */
  recordedBy: { id: string | null; name: string | null; email: string | null } | null;
  onboardingId: string | null;
}

export interface ResidentPrivacyConsents {
  currentNotice: CurrentPrivacyNotice;
  /** The resident's consent to the current version, by source. Accepted when either is on record. */
  current: { accepted: boolean; staffAttestedAt: Date | null; tenantAppAt: Date | null };
  /** Newest first. */
  consents: PrivacyConsentItem[];
}

/** The signed-in resident, as Residence Care knows them. */
export interface PortalConsentAccount {
  userId: string;
  residentId: string;
  organizationId: string;
  email: string;
  firstName: string;
  lastName: string;
}

/** What /portal/me says about the notice: enough to send the resident to agree. */
export interface PortalPrivacyStatus extends CurrentPrivacyNotice {
  /** True until the resident agrees to the current version in Residence Care. */
  consentRequired: boolean;
}

export interface PortalPrivacyNotice extends CurrentPrivacyNotice {
  organizationName: string;
  body: string;
  /** When the resident agreed to this version in Residence Care. Null until they do. */
  agreedAt: Date | null;
}

/** What the onboarding wizard's consent step shows. */
export interface OnboardingPrivacy {
  notice: CurrentPrivacyNotice;
  /** The attestation recorded in this onboarding for its current tenant. Null until the consent step is saved. */
  consent: {
    id: string;
    noticeVersion: number;
    recordedAt: Date;
    recordedBy: { id: string | null; name: string | null; email: string | null } | null;
  } | null;
}

export const STALE_ATTESTATION_MESSAGE =
  'A newer privacy notice was published. Go over it with the tenant, then record consent again.';

export interface RecordConsentInput {
  organizationId: string;
  resident: { id: string; firstName: string; lastName: string };
  notice: Pick<PrivacyNoticeVersion, 'id' | 'version'>;
  source: PrivacyConsentSource;
  /** The staff member who attested, or the resident's own login. */
  actor: AuditActor | null;
  onboardingId?: string | null;
  propertyId: string | null;
}

const CONSENT_INCLUDE = { noticeVersion: { select: { id: true, version: true, publishedAt: true } } } as const;

type ConsentWithNotice = Prisma.PrivacyConsentGetPayload<{ include: typeof CONSENT_INCLUDE }>;

/**
 * Residents' consent to the privacy notice. Records are only ever added: the
 * database refuses edits and deletes, and withdrawal will add its own rows.
 */
@Injectable()
export class PrivacyConsentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantPrisma: TenantPrismaService,
    private readonly propertyScope: PropertyScopeService,
    private readonly audit: AuditEventsService,
  ) {}

  /** Writes one consent and its audit row. `tx` must be the change's own transaction, with RLS context. */
  async record(tx: Prisma.TransactionClient, input: RecordConsentInput): Promise<PrivacyConsent> {
    const consent = await tx.privacyConsent.create({
      data: {
        organizationId: input.organizationId,
        residentId: input.resident.id,
        noticeVersionId: input.notice.id,
        source: input.source,
        recordedById: input.actor?.id ?? null,
        recordedByName: input.actor?.name ?? null,
        recordedByEmail: input.actor?.email ?? null,
        onboardingId: input.onboardingId ?? null,
      },
    });
    await this.audit.record(tx, {
      organizationId: input.organizationId,
      action: AuditAction.PRIVACY_CONSENT_RECORDED,
      actor: input.actor,
      target: { type: AuditTargetType.PRIVACY_CONSENT, id: consent.id, label: residentName(input.resident) },
      propertyId: input.propertyId,
      after: { noticeVersion: input.notice.version, source: CONSENT_SOURCE_LABELS[input.source] },
    });
    return consent;
  }

  /**
   * The onboarding consent step: records that staff saw the tenant read
   * `noticeVersionId` and sign the printed form. It must be the current
   * version. Saving the step again for the same tenant and version adds nothing.
   */
  async attestInOnboarding(
    tx: Prisma.TransactionClient,
    input: {
      organizationId: string;
      onboardingId: string;
      resident: { id: string; firstName: string; lastName: string };
      noticeVersionId: string;
      actor: AuditActor | null;
      propertyId: string | null;
    },
  ): Promise<void> {
    const { current } = await loadCurrentNotice(tx, input.organizationId);
    if (current.id !== input.noticeVersionId) throw new ConflictException(STALE_ATTESTATION_MESSAGE);

    const existing = await findAttestation(tx, input.onboardingId, input.resident.id, current.id);
    if (existing) return;

    await this.record(tx, {
      organizationId: input.organizationId,
      resident: input.resident,
      notice: current,
      source: PrivacyConsentSource.STAFF_ATTESTED,
      actor: input.actor,
      onboardingId: input.onboardingId,
      propertyId: input.propertyId ?? (await residencePropertyId(tx, input.resident.id)),
    });
  }

  /** Whether this onboarding holds a staff attestation for `residentId`, on any version. */
  async hasAttestation(onboardingId: string, residentId: string): Promise<boolean> {
    const found = await this.tenantPrisma.client.privacyConsent.findFirst({
      where: { onboardingId, residentId, source: PrivacyConsentSource.STAFF_ATTESTED },
      select: { id: true },
    });
    return Boolean(found);
  }

  /** The current notice, and the attestation this onboarding holds for `residentId`. */
  async getOnboardingPrivacy(onboardingId: string, residentId: string | null): Promise<OnboardingPrivacy> {
    const organizationId = this.tenantPrisma.organizationId;
    return runInTenantTransaction(this.prisma, organizationId, async (tx) => {
      const { organization, current } = await loadCurrentNotice(tx, organizationId);
      const consent = residentId ? await findAttestation(tx, onboardingId, residentId) : null;
      return {
        notice: toCurrentNotice(current, organization.slug),
        consent: consent
          ? {
              id: consent.id,
              noticeVersion: consent.noticeVersion.version,
              recordedAt: consent.recordedAt,
              recordedBy: toConsentItem(consent).recordedBy,
            }
          : null,
      };
    });
  }

  /** Staff: every consent on record for a resident, and whether the current version is accepted. */
  async getResidentConsents(residentId: string): Promise<ResidentPrivacyConsents> {
    const organizationId = this.tenantPrisma.organizationId;
    const resident = await this.tenantPrisma.client.resident.findFirst({
      where: { id: residentId, organizationId },
      select: { id: true },
    });
    if (!resident) throw new NotFoundException('Tenant not found');
    await this.propertyScope.assertResident(residentId);

    return runInTenantTransaction(this.prisma, organizationId, async (tx) => {
      const { organization, current } = await loadCurrentNotice(tx, organizationId);
      const consents = await tx.privacyConsent.findMany({
        where: { organizationId, residentId },
        include: CONSENT_INCLUDE,
        orderBy: [{ recordedAt: 'desc' }, { id: 'desc' }],
      });
      const onCurrent = (source: PrivacyConsentSource) =>
        consents.find((consent) => consent.noticeVersionId === current.id && consent.source === source)?.recordedAt ??
        null;
      const staffAttestedAt = onCurrent(PrivacyConsentSource.STAFF_ATTESTED);
      const tenantAppAt = onCurrent(PrivacyConsentSource.TENANT_APP);
      return {
        currentNotice: toCurrentNotice(current, organization.slug),
        current: { accepted: Boolean(staffAttestedAt || tenantAppAt), staffAttestedAt, tenantAppAt },
        consents: consents.map(toConsentItem),
      };
    });
  }

  /**
   * Residence Care: the current notice and whether this login still has to
   * agree to it. A new login, given after the resident deleted their app
   * account, agrees again even to a version they agreed to before.
   */
  async getPortalStatus(account: PortalConsentAccount): Promise<PortalPrivacyStatus> {
    return runInTenantTransaction(this.prisma, account.organizationId, async (tx) => {
      const { organization, current } = await loadCurrentNotice(tx, account.organizationId);
      const agreed = await findAppConsent(tx, account, current.id);
      return { ...toCurrentNotice(current, organization.slug), consentRequired: !agreed };
    });
  }

  /** Residence Care: the current notice in full, for the agree screen. */
  async getPortalNotice(account: PortalConsentAccount): Promise<PortalPrivacyNotice> {
    return runInTenantTransaction(this.prisma, account.organizationId, async (tx) => {
      const { organization, current } = await loadCurrentNotice(tx, account.organizationId);
      const agreed = await findAppConsent(tx, account, current.id);
      return toPortalNotice(organization, current, agreed?.recordedAt ?? null);
    });
  }

  /**
   * Residence Care: the resident agrees to the version they read. Refused when
   * a newer version came out in the meantime. Agreeing twice keeps the first record.
   */
  async agreeInPortal(account: PortalConsentAccount, noticeVersionId: string): Promise<PortalPrivacyNotice> {
    try {
      return await this.agree(account, noticeVersionId);
    } catch (error) {
      // A second tap raced the first one past the check; the first record stands.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        return this.getPortalNotice(account);
      }
      throw error;
    }
  }

  private agree(account: PortalConsentAccount, noticeVersionId: string): Promise<PortalPrivacyNotice> {
    return runInTenantTransaction(this.prisma, account.organizationId, async (tx) => {
      const { organization, current } = await loadCurrentNotice(tx, account.organizationId);
      if (current.id !== noticeVersionId) throw new ConflictException(STALE_NOTICE_MESSAGE);

      const existing = await findAppConsent(tx, account, current.id);
      if (existing) return toPortalNotice(organization, current, existing.recordedAt);

      const consent = await this.record(tx, {
        organizationId: account.organizationId,
        resident: { id: account.residentId, firstName: account.firstName, lastName: account.lastName },
        notice: current,
        source: PrivacyConsentSource.TENANT_APP,
        actor: {
          id: account.userId,
          name: residentName(account),
          email: account.email,
        },
        propertyId: await residencePropertyId(tx, account.residentId),
      });
      return toPortalNotice(organization, current, consent.recordedAt);
    });
  }
}

/**
 * The property of the resident's home today: their active lease, else the
 * unit they own. Null when they have neither, such as before move-in.
 */
export async function residencePropertyId(tx: Prisma.TransactionClient, residentId: string): Promise<string | null> {
  const today = dateOnlyToday();
  const lease = await tx.lease.findFirst({
    where: { residentId, ...activeLeaseFilter(today) },
    orderBy: { startDate: 'desc' },
    select: { unit: { select: { propertyId: true } } },
  });
  if (lease) return lease.unit.propertyId;
  const ownership = await tx.unitOwnership.findFirst({
    where: { residentId, endDate: null },
    orderBy: { startDate: 'desc' },
    select: { unit: { select: { propertyId: true } } },
  });
  return ownership?.unit.propertyId ?? null;
}

/** A staff attestation made in this onboarding for this resident, on any version unless one is named. */
export function findAttestation(
  db: { privacyConsent: Pick<Prisma.TransactionClient['privacyConsent'], 'findFirst'> },
  onboardingId: string,
  residentId: string,
  noticeVersionId?: string,
): Promise<ConsentWithNotice | null> {
  return db.privacyConsent.findFirst({
    where: {
      onboardingId,
      residentId,
      source: PrivacyConsentSource.STAFF_ATTESTED,
      ...(noticeVersionId && { noticeVersionId }),
    },
    include: CONSENT_INCLUDE,
    orderBy: { recordedAt: 'desc' },
  });
}

/** This login's own agreement in Residence Care. One made from an earlier, deleted login does not count. */
function findAppConsent(
  tx: Prisma.TransactionClient,
  login: { residentId: string; userId: string },
  noticeVersionId: string,
): Promise<{ recordedAt: Date } | null> {
  return tx.privacyConsent.findFirst({
    where: {
      residentId: login.residentId,
      recordedById: login.userId,
      noticeVersionId,
      source: PrivacyConsentSource.TENANT_APP,
    },
    orderBy: { recordedAt: 'asc' },
    select: { recordedAt: true },
  });
}

function toPortalNotice(
  organization: { name: string; slug: string },
  current: PrivacyNoticeVersion,
  agreedAt: Date | null,
): PortalPrivacyNotice {
  return { ...toCurrentNotice(current, organization.slug), organizationName: organization.name, body: current.body, agreedAt };
}

function toConsentItem(consent: ConsentWithNotice): PrivacyConsentItem {
  return {
    id: consent.id,
    source: consent.source,
    noticeVersion: consent.noticeVersion,
    recordedAt: consent.recordedAt,
    recordedBy:
      consent.recordedById || consent.recordedByName || consent.recordedByEmail
        ? { id: consent.recordedById, name: consent.recordedByName, email: consent.recordedByEmail }
        : null,
    onboardingId: consent.onboardingId,
  };
}

function residentName(resident: { firstName: string; lastName: string }): string {
  return `${resident.firstName} ${resident.lastName}`.trim();
}
