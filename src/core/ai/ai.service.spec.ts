import { ServiceUnavailableException } from '@nestjs/common';
import { streamText } from 'ai';

import { AiService } from './ai.service';
import type { AiModelRegistry } from './ai-model.registry';
import type { AiUsageService } from './ai-usage.service';

const streamTextMock = jest.mocked(streamText);

/** A text stream like the AI SDK's: deltas arriving one at a time. */
async function* deltasOf(...deltas: string[]): AsyncGenerator<string> {
  for (const delta of deltas) yield await Promise.resolve(delta);
}

function build() {
  const registry = {
    isConfigured: jest.fn().mockReturnValue(true),
    resolve: jest.fn().mockReturnValue({
      model: {},
      provider: 'deepseek',
      modelId: 'deepseek-chat',
    }),
  };
  const usage = { record: jest.fn().mockResolvedValue(undefined) };
  const service = new AiService(
    registry as unknown as AiModelRegistry,
    usage as unknown as AiUsageService,
  );
  return { service, usage };
}

const REQUEST = {
  role: 'chat' as const,
  organizationId: 'organization-1',
  system: 'You are Kit.',
  messages: [{ role: 'user' as const, content: 'How do I record a partial payment?' }],
  maxOutputTokens: 600,
  timeoutMs: 1_000,
};

beforeEach(() => jest.clearAllMocks());

describe('AiService.streamText', () => {
  it('forwards incremental assistant text and records usage', async () => {
    streamTextMock.mockReturnValue({
      textStream: deltasOf('Partial ', 'payments go on the bill.'),
      text: Promise.resolve('Partial payments go on the bill.'),
      usage: Promise.resolve({ inputTokens: 12, outputTokens: 8 }),
    } as never);

    const { service, usage } = build();
    const deltas: string[] = [];
    const reply = await service.streamText(REQUEST, (delta) => deltas.push(delta));

    expect(deltas).toEqual(['Partial ', 'payments go on the bill.']);
    expect(reply).toBe('Partial payments go on the bill.');
    expect(usage.record).toHaveBeenCalledWith(expect.objectContaining({ outcome: 'ok' }));
  });

  it('throws when the model returns no text', async () => {
    streamTextMock.mockReturnValue({
      textStream: (async function* () {})(),
      text: Promise.resolve('   '),
      usage: Promise.resolve({ inputTokens: 4, outputTokens: 0 }),
    } as never);

    const { service } = build();
    await expect(service.streamText(REQUEST, () => undefined)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });
});
