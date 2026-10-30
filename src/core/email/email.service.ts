import { Logger, ServiceUnavailableException } from '@nestjs/common';
import { render } from '@react-email/components';
import type { ReactElement } from 'react';
import { Resend } from 'resend';

import { env } from '../config/env.config';

export interface EmailMessage {
  to: string;
  subject: string;
  /** React Email template, rendered to HTML only when the email is sent. */
  template: ReactElement;
  /** Plain-text body. Sent alongside the HTML, and logged in its place without RESEND_API_KEY. */
  text: string;
}

export type EmailDelivery = 'sent' | 'logged';

/** The part of the Resend SDK this service calls; tests pass a fake. */
export type EmailClient = Pick<Resend, 'emails'>;

const SEND_FAILED_MESSAGE = 'The email could not be sent. Try again in a few minutes.';

/**
 * Sends transactional email through Resend. Without a client (RESEND_API_KEY
 * unset) it logs the plain-text body instead, so flows that email a link
 * still work locally.
 */
export class EmailService {
  private readonly logger = new Logger(EmailService.name);

  constructor(
    private readonly client: EmailClient | null,
    private readonly from: string | undefined,
  ) {}

  get isConfigured(): boolean {
    return Boolean(this.client && this.from);
  }

  async send(message: EmailMessage): Promise<EmailDelivery> {
    if (!this.client || !this.from) {
      this.logger.warn(
        `RESEND_API_KEY is not set, so "${message.subject}" to ${message.to} was logged, not sent:\n${message.text}`,
      );
      return 'logged';
    }

    const html = await render(message.template);
    let resendId: string | undefined;
    try {
      const { data, error } = await this.client.emails.send({
        from: this.from,
        to: message.to,
        subject: message.subject,
        html,
        text: message.text,
      });
      if (error) throw new Error(`${error.name}: ${error.message}`);
      resendId = data?.id;
    } catch (error) {
      this.logger.error(`Resend did not send "${message.subject}" to ${message.to}: ${(error as Error).message}`);
      throw new ServiceUnavailableException(SEND_FAILED_MESSAGE);
    }
    // The id finds the email in Resend's dashboard and API.
    this.logger.log(`Sent "${message.subject}" through Resend (id ${resendId ?? 'unknown'})`);
    return 'sent';
  }
}

/**
 * The app's instance. Better Auth's hooks run outside Nest's container, so
 * they share this one rather than resolving a provider.
 */
export const emailService = new EmailService(
  env.RESEND_API_KEY ? new Resend(env.RESEND_API_KEY) : null,
  env.EMAIL_FROM,
);
