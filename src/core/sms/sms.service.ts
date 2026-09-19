import { Injectable, Logger } from '@nestjs/common';

import { env } from '../config/env.config';
import { normalizePhMobile } from './ph-mobile.util';

export interface SmsSendResult {
  ok: boolean;
  recipient: string | null;
  providerMessageId: string | null;
  error: string | null;
}

const SEMAPHORE_MESSAGES_URL = 'https://api.semaphore.co/api/v4/messages';
const SEND_TIMEOUT_MS = 10_000;

@Injectable()
export class SmsService {
  private readonly logger = new Logger(SmsService.name);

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
