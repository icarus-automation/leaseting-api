import { Prisma, PrivacyNoticeVersion } from '@prisma/client';

/**
 * The notice a new organization starts with. It is a reasonable default under
 * the Data Privacy Act, not legal advice: the owner is asked to review it and
 * publish their own version.
 *
 * Format, shared with both apps: a line starting with `## ` is a heading, a
 * line starting with `- ` is a list item, and a blank line ends a paragraph.
 */
export function starterPrivacyNotice(organization: {
  name: string;
  addressLine?: string | null;
  city?: string | null;
}): string {
  const address = [organization.addressLine, organization.city]
    .map((part) => part?.trim())
    .filter(Boolean)
    .join(', ');

  return [
    `${organization.name} ("we") manages the property you rent or own, using Leaseting. This notice explains what personal information we collect about you, why we collect it, who sees it, and your rights under the Data Privacy Act of 2012 (Republic Act No. 10173).`,
    '',
    '## What we collect',
    '- Your name, phone number, email address, and photo.',
    '- A valid government ID, proof of income, and your prior address, when you apply or move in.',
    '- Your lease or ownership details, your bills and payments, and the proof of payment you send.',
    '- Maintenance requests and the photos you attach to them.',
    '- Your Residence Care login and when you use it.',
    '',
    '## Why we collect it',
    '- To review your application and prepare your lease.',
    '- To bill you, record your payments, and send reminders and statements of account.',
    '- To handle maintenance requests and keep the property safe.',
    '- To meet our legal, accounting, and tax obligations.',
    '',
    '## Who sees it',
    'Only our staff who need it for the purposes above. We keep these records in Leaseting, and the service providers Leaseting uses for hosting, file storage, email, and text messages process them for us under contract. We do not sell your information. We share it with others only when the law requires it or when you agree.',
    '',
    '## How long we keep it',
    'For as long as you rent or own with us, then for as long as the law requires us to keep lease, billing, and tax records. After that we delete it or remove what identifies you.',
    '',
    '## Your rights',
    'You may ask to see the personal information we hold about you, have it corrected, object to how we use it, and have it deleted or blocked when we no longer need it. You may also file a complaint with the National Privacy Commission.',
    '',
    '## Contact us',
    address
      ? `For questions or requests about your personal information, contact our office at ${address}.`
      : 'For questions or requests about your personal information, contact our office.',
  ].join('\n');
}

/**
 * The organization's current notice version, publishing the starter as
 * version 1 first when there is none yet. An organization created before
 * notices existed gets its starter the first time anyone needs the notice.
 * `tx` must carry the organization's RLS context.
 */
export async function ensurePrivacyNotice(
  tx: Prisma.TransactionClient,
  organization: { id: string; name: string; addressLine?: string | null; city?: string | null },
  /** The seed dates the starter to the day its demo organization opened. */
  options: { publishedAt?: Date } = {},
): Promise<PrivacyNoticeVersion> {
  const current = await latestVersion(tx, organization.id);
  if (current) return current;

  // Two first readers at once: the second insert is skipped by the unique (organization, version).
  await tx.privacyNoticeVersion.createMany({
    data: [
      {
        organizationId: organization.id,
        version: 1,
        body: starterPrivacyNotice(organization),
        isStarter: true,
        ...(options.publishedAt && { publishedAt: options.publishedAt }),
      },
    ],
    skipDuplicates: true,
  });
  const created = await latestVersion(tx, organization.id);
  if (!created) throw new Error(`Could not publish the starter privacy notice for ${organization.id}`);
  return created;
}

function latestVersion(tx: Prisma.TransactionClient, organizationId: string): Promise<PrivacyNoticeVersion | null> {
  return tx.privacyNoticeVersion.findFirst({ where: { organizationId }, orderBy: { version: 'desc' } });
}
