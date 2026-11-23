import { AuditAction, AuditTargetType, PrivacyConsentSource, PrivacyNoticeVersion } from '@prisma/client';

import { CONSENT_SOURCE_LABELS } from '../../src/modules/privacy/privacy-consents.service';
import { privacyNoticeLabel } from '../../src/modules/privacy/privacy-notice.records';
import { ensurePrivacyNotice, starterPrivacyNotice } from '../../src/modules/privacy/privacy-notice.starter';
import { SeedContext } from './support';

interface SeedPerson {
  id: string;
  name: string;
  email: string;
}

export interface SeedPrivacyTenant {
  resident: { id: string; firstName: string; lastName: string };
  /** The resident's Residence Care login, the actor on their own agreements. */
  login: SeedPerson;
  /** Move-in: staff attest to the notice current that day. */
  movedInAt: Date;
  /** When they agreed to each version in Residence Care. Left out: not yet. */
  agreedInApp: { 1?: Date; 2?: Date };
}

const CONTACT_HEADING = '## Contact us';

/** Version 2: the owner's review of the starter, adding CCTV and naming who to contact. */
function revisedNotice(organization: { name: string; addressLine: string | null; city: string | null }): string {
  const starter = starterPrivacyNotice(organization);
  const beforeContact = starter.slice(0, starter.indexOf(CONTACT_HEADING));
  return [
    beforeContact.replace(
      '- Maintenance requests and the photos you attach to them.',
      '- Maintenance requests and the photos you attach to them.\n- CCTV footage of the lobby, hallways, and parking area. We keep it for 30 days unless it is needed for an incident report.',
    ),
    CONTACT_HEADING,
    'Our data protection officer is the Leaseting Admin. Email admin@leaseting.com, or visit the Brickstone Boarding House office at 624 Quezon Ave., Quezon City, on weekdays from 9 AM to 5 PM. We answer requests about your personal information within 15 days.',
  ].join('\n');
}

/**
 * The notice in two versions, and the tenants' consent to them. Version 1 is
 * the starter every organization opens with; the owner published version 2
 * on `revisedAt`. Staff attested each tenant's signed form at move-in, and
 * each tenant agreed in Residence Care on the dates given. Every record has
 * its audit row, dated when it happened. Runs inside the house fixture's
 * first-create transaction, so a second seed adds nothing.
 */
export async function seedPrivacyNotice(
  ctx: SeedContext,
  input: {
    organization: { id: string; name: string; addressLine: string | null; city: string | null };
    owner: SeedPerson;
    propertyId: string;
    revisedAt: Date;
    tenants: SeedPrivacyTenant[];
  },
): Promise<{ starter: PrivacyNoticeVersion; revised: PrivacyNoticeVersion }> {
  const { tx, organizationId } = ctx;
  const { owner, propertyId } = input;

  await ensurePrivacyNotice(tx, input.organization);
  const starter = await tx.privacyNoticeVersion.findFirstOrThrow({ where: { organizationId, version: 1 } });
  // An organization whose owner already published keeps that version as its second.
  const published = await tx.privacyNoticeVersion.findFirst({ where: { organizationId, version: 2 } });
  const revised =
    published ??
    (await tx.privacyNoticeVersion.create({
      data: {
        organizationId,
        version: 2,
        body: revisedNotice(input.organization),
        publishedAt: input.revisedAt,
        publishedById: owner.id,
        publishedByName: owner.name,
        publishedByEmail: owner.email,
      },
    }));

  if (!published) {
    await tx.auditEvent.create({
      data: {
        organizationId,
        action: AuditAction.PRIVACY_NOTICE_PUBLISHED,
        actorUserId: owner.id,
        actorName: owner.name,
        actorEmail: owner.email,
        targetType: AuditTargetType.PRIVACY_NOTICE,
        targetId: revised.id,
        targetLabel: privacyNoticeLabel(revised.version),
        propertyId: null,
        before: { version: starter.version },
        after: { version: revised.version },
        createdAt: input.revisedAt,
      },
    });
  }

  const versionOn = (at: Date) => (at >= revised.publishedAt ? revised : starter);

  for (const tenant of input.tenants) {
    const name = `${tenant.resident.firstName} ${tenant.resident.lastName}`.trim();
    const records: { source: PrivacyConsentSource; notice: PrivacyNoticeVersion; at: Date; by: SeedPerson }[] = [
      { source: PrivacyConsentSource.STAFF_ATTESTED, notice: versionOn(tenant.movedInAt), at: tenant.movedInAt, by: owner },
      ...([1, 2] as const).flatMap((version) => {
        const at = tenant.agreedInApp[version];
        const notice = version === 1 ? starter : revised;
        return at ? [{ source: PrivacyConsentSource.TENANT_APP, notice, at, by: tenant.login }] : [];
      }),
    ];

    for (const record of records) {
      const consent = await tx.privacyConsent.create({
        data: {
          organizationId,
          residentId: tenant.resident.id,
          noticeVersionId: record.notice.id,
          source: record.source,
          recordedAt: record.at,
          recordedById: record.by.id,
          recordedByName: record.by.name,
          recordedByEmail: record.by.email,
        },
      });
      await tx.auditEvent.create({
        data: {
          organizationId,
          action: AuditAction.PRIVACY_CONSENT_RECORDED,
          actorUserId: record.by.id,
          actorName: record.by.name,
          actorEmail: record.by.email,
          targetType: AuditTargetType.PRIVACY_CONSENT,
          targetId: consent.id,
          targetLabel: name,
          propertyId,
          after: { noticeVersion: record.notice.version, source: CONSENT_SOURCE_LABELS[record.source] },
          createdAt: record.at,
        },
      });
    }
  }

  return { starter, revised };
}
