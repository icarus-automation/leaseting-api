import { HttpException, Injectable, Logger } from '@nestjs/common';
import { z } from 'zod';

import { env } from '../config/env.config';

const OPENROUTER_CHAT_URL = 'https://openrouter.ai/api/v1/chat/completions';
const EXTRACT_TIMEOUT_MS = 30_000;

const EXTRACTION_PROMPT =
  'You are reading a photo of a Philippine utility bill (Meralco electricity or Maynilad water). ' +
  'Extract the fields below. Use null for anything absent or unreadable, and never guess. ' +
  'Dates must be ISO yyyy-MM-dd. Numbers must be plain (no currency signs, no thousands separators). ' +
  'ratePerKwh is Meralco\'s "per kWh" rate this month. totalConsumption is the billed consumption ' +
  '(kWh or cu.m). previousReading/presentReading are the meter readings when printed.';

// All fields nullable: staff verify everything before anything is saved.
const receiptScanSchema = z.object({
  provider: z.enum(['meralco', 'maynilad']).nullable(),
  totalAmountDue: z.number().nullable(),
  ratePerKwh: z.number().nullable(),
  totalConsumption: z.number().nullable(),
  previousReading: z.number().nullable(),
  presentReading: z.number().nullable(),
  billingPeriodFrom: z.string().nullable(),
  billingPeriodTo: z.string().nullable(),
  dueDate: z.string().nullable(),
});

export type ReceiptScanResult = z.infer<typeof receiptScanSchema>;

/** The same shape as zod's schema, for OpenRouter's structured-output mode. */
const RESPONSE_JSON_SCHEMA = {
  name: 'utility_receipt',
  strict: true,
  schema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      provider: { type: ['string', 'null'], enum: ['meralco', 'maynilad', null] },
      totalAmountDue: { type: ['number', 'null'] },
      ratePerKwh: { type: ['number', 'null'] },
      totalConsumption: { type: ['number', 'null'] },
      previousReading: { type: ['number', 'null'] },
      presentReading: { type: ['number', 'null'] },
      billingPeriodFrom: { type: ['string', 'null'] },
      billingPeriodTo: { type: ['string', 'null'] },
      dueDate: { type: ['string', 'null'] },
    },
    required: [
      'provider',
      'totalAmountDue',
      'ratePerKwh',
      'totalConsumption',
      'previousReading',
      'presentReading',
      'billingPeriodFrom',
      'billingPeriodTo',
      'dueDate',
    ],
  },
} as const;

/**
 * Receipt OCR via an OpenRouter vision model. Mirrors SmsService's gating:
 * the feature switches off cleanly when OPENROUTER_API_KEY is unset. Nothing
 * from a scan is persisted — the extraction only prefills form fields that
 * staff review.
 */
@Injectable()
export class OpenRouterService {
  private readonly logger = new Logger(OpenRouterService.name);

  get isConfigured(): boolean {
    return Boolean(env.OPENROUTER_API_KEY);
  }

  async extractReceipt(image: Buffer, mimeType: string): Promise<ReceiptScanResult> {
    if (!this.isConfigured) {
      throw new HttpException('Receipt scanning is not configured', 501);
    }

    const response = await fetch(OPENROUTER_CHAT_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.OPENROUTER_API_KEY as string}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: env.OPENROUTER_MODEL,
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: EXTRACTION_PROMPT },
              {
                type: 'image_url',
                image_url: { url: `data:${mimeType};base64,${image.toString('base64')}` },
              },
            ],
          },
        ],
        response_format: { type: 'json_schema', json_schema: RESPONSE_JSON_SCHEMA },
        max_tokens: 800,
      }),
      signal: AbortSignal.timeout(EXTRACT_TIMEOUT_MS),
    }).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : 'Unknown network failure';
      this.logger.warn(`OpenRouter request failed: ${message}`);
      throw new HttpException('The AI provider could not be reached', 502);
    });

    if (!response.ok) {
      const detail = (await response.text()).slice(0, 300);
      this.logger.warn(`OpenRouter rejected the request (${response.status}): ${detail}`);
      throw new HttpException('The AI provider rejected the scan request', 502);
    }

    const payload = (await response.json()) as { choices?: { message?: { content?: string } }[] };
    const content = payload.choices?.[0]?.message?.content;
    if (!content) throw new HttpException('The AI provider returned an empty response', 502);

    try {
      return receiptScanSchema.parse(JSON.parse(content));
    } catch {
      this.logger.warn(`OpenRouter returned unparseable content: ${content.slice(0, 300)}`);
      throw new HttpException('We could not read that photo. Try a clearer shot of the bill.', 422);
    }
  }
}
