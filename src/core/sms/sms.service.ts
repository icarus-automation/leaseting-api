import { Injectable, Logger } from '@nestjs/common';

import { env } from '../config/env.config';
import { normalizePhMobile } from './ph-mobile.util';

export interface SmsSendResult {
  ok: boolean;
  /** Number the provider was asked to deliver to (normalized 63…). */
  recipient: string | null;
  providerMessageId: string | null;
  error: string | null;
}

const SEMAPHORE_MESSAGES_URL = 'https://api.semaphore.co/api/v4/messages';
const SEND_TIMEOUT_MS = 10_000;

/**
 * Thin, provider-agnostic SMS sender backed by Semaphore (PH gateway,
 * ~PHP 0.50 per 160-char message). Stateless on purpose: callers own the
 * SmsLog rows since they carry the tenant (organization) context.
 */
@Injectable()
export class SmsService {
  private readonly logger = new Logger(SmsService.name);

  /**
   * SMS features gate off cleanly when the gateway isn't configured. The API
   * key alone is enough — without a registered sender name Semaphore delivers
   * under its default sender.
   */
  get isConfigured(): boolean {
    return Boolean(env.SEMAPHORE_API_KEY);
  }

  async sendSms(to: string, body: string): Promise<SmsSendResult> {
    if (!this.isConfigured) {
      return { ok: false, recipient: null, providerMessageId: null, error: 'SMS gateway is not configured' };
    }

    const recipient = normalizePhMobile(to);
    if (!recipient) {
      return { ok: false, recipient: null, providerMessageId: null, error: `Not a PH mobile number: ${to}` };
    }

    try {
      const params = new URLSearchParams({
        apikey: env.SEMAPHORE_API_KEY as string,
        number: recipient,
        message: body,
      });
      if (env.SEMAPHORE_SENDER_NAME) params.set('sendername', env.SEMAPHORE_SENDER_NAME);

      const response = await fetch(SEMAPHORE_MESSAGES_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: params,
        signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      });

      if (!response.ok) {
        const detail = (await response.text()).slice(0, 300);
        this.logger.warn(`Semaphore rejected the send (${response.status}): ${detail}`);
        return { ok: false, recipient, providerMessageId: null, error: `Semaphore HTTP ${response.status}` };
      }

      // Semaphore answers with an array of queued messages.
      const payload = (await response.json()) as { message_id?: number | string }[];
      const providerMessageId = payload[0]?.message_id != null ? String(payload[0].message_id) : null;
      return { ok: true, recipient, providerMessageId, error: null };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown send failure';
      this.logger.warn(`SMS send failed: ${message}`);
      return { ok: false, recipient, providerMessageId: null, error: message };
    }
  }
}
