import { Body, Button, Container, Head, Heading, Hr, Html, Preview, Section, Text } from '@react-email/components';

export interface InvitationEmailProps {
  organizationName: string;
  inviterName: string;
  /** Role label as the catalog shows it, e.g. `Admin`. */
  roleLabel: string;
  acceptUrl: string;
  expiresAt: Date;
}

const BRAND = 'Leaseting';

// Recipients are in the Philippines; Manila has no DST, so this is exact.
const expiryFormat = new Intl.DateTimeFormat('en-PH', {
  dateStyle: 'long',
  timeStyle: 'short',
  timeZone: 'Asia/Manila',
});

const withArticle = (word: string) => `${/^[aeiou]/i.test(word) ? 'an' : 'a'} ${word}`;

export const invitationEmailSubject = ({ organizationName }: Pick<InvitationEmailProps, 'organizationName'>) =>
  `Join ${organizationName} on ${BRAND}`;

const invitationSentence = ({ inviterName, organizationName, roleLabel }: InvitationEmailProps) =>
  `${inviterName} invited you to join ${organizationName} on ${BRAND} as ${withArticle(roleLabel)}.`;

const expirySentence = ({ expiresAt }: InvitationEmailProps) =>
  `This invitation expires on ${expiryFormat.format(expiresAt)} (Philippine time).`;

const IGNORE_SENTENCE = "If you weren't expecting this invitation, you can ignore this email.";

/** The plain-text twin of [InvitationEmail]: sent with it, and logged in its place locally. */
export function invitationEmailText(props: InvitationEmailProps): string {
  return [
    invitationSentence(props),
    '',
    `Accept the invitation: ${props.acceptUrl}`,
    '',
    expirySentence(props),
    IGNORE_SENTENCE,
  ].join('\n');
}

export function InvitationEmail(props: InvitationEmailProps) {
  return (
    <Html lang="en">
      <Head />
      <Preview>{invitationEmailSubject(props)}</Preview>
      <Body style={styles.body}>
        <Container style={styles.container}>
          <Text style={styles.brand}>{BRAND}</Text>
          <Heading as="h1" style={styles.heading}>
            Join {props.organizationName}
          </Heading>
          <Text style={styles.text}>{invitationSentence(props)}</Text>
          <Section style={styles.action}>
            <Button href={props.acceptUrl} style={styles.button}>
              Accept invitation
            </Button>
          </Section>
          <Text style={styles.muted}>{expirySentence(props)}</Text>
          <Text style={styles.muted}>
            If the button does not work, paste this link into your browser: {props.acceptUrl}
          </Text>
          <Hr style={styles.rule} />
          <Text style={styles.footer}>
            {IGNORE_SENTENCE} {props.organizationName} uses {BRAND} to manage its properties.
          </Text>
        </Container>
      </Body>
    </Html>
  );
}

const styles = {
  body: { backgroundColor: '#f4f5f7', fontFamily: 'Helvetica, Arial, sans-serif', margin: 0, padding: '24px 0' },
  container: { backgroundColor: '#ffffff', borderRadius: '8px', margin: '0 auto', maxWidth: '520px', padding: '32px' },
  brand: { color: '#0f172a', fontSize: '14px', fontWeight: 700, letterSpacing: '0.08em', margin: '0 0 24px' },
  heading: { color: '#0f172a', fontSize: '22px', fontWeight: 700, margin: '0 0 12px' },
  text: { color: '#334155', fontSize: '15px', lineHeight: '24px', margin: '0 0 24px' },
  action: { margin: '0 0 24px' },
  button: {
    backgroundColor: '#0f172a',
    borderRadius: '6px',
    color: '#ffffff',
    fontSize: '15px',
    fontWeight: 600,
    padding: '12px 20px',
    textDecoration: 'none',
  },
  muted: { color: '#64748b', fontSize: '13px', lineHeight: '20px', margin: '0 0 8px', wordBreak: 'break-all' as const },
  rule: { borderColor: '#e2e8f0', margin: '24px 0' },
  footer: { color: '#94a3b8', fontSize: '12px', lineHeight: '18px', margin: 0 },
};
