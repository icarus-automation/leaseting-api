import { ServiceUnavailableException } from '@nestjs/common';
import { type ToolSet, generateObject, generateText, streamText } from 'ai';
import { z } from 'zod';

import { AiService } from './ai.service';
import type { AiModelRegistry } from './ai-model.registry';
import type { AiUsageService } from './ai-usage.service';

const streamTextMock = jest.mocked(streamText);
const generateTextMock = jest.mocked(generateText);
const generateObjectMock = jest.mocked(generateObject);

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
  timeoutMs: 1_000,
};

/** One streamed pass of a tool loop, as the SDK's streamText returns it. */
function loopPass(options: {
  deltas?: string[];
  text: string;
  steps?: number;
  usage?: Record<string, unknown>;
  responseMessages?: unknown[];
}) {
  return {
    textStream: deltasOf(...(options.deltas ?? (options.text ? [options.text] : []))),
    text: Promise.resolve(options.text),
    steps: Promise.resolve(Array.from({ length: options.steps ?? 1 }, (_, stepNumber) => ({ stepNumber }))),
    totalUsage: Promise.resolve(options.usage ?? { inputTokens: 10, outputTokens: 5 }),
    responseMessages: Promise.resolve(options.responseMessages ?? []),
  } as never;
}

const LOOP_REQUEST = { ...REQUEST, tools: { find: {} } as unknown as ToolSet, maxSteps: 6, describe: () => 'tools: find' };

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

describe('AiService output caps', () => {
  it('leaves maxOutputTokens out of a text call that sets none, so the provider default applies', async () => {
    generateTextMock.mockResolvedValue({ text: 'Answer', usage: { inputTokens: 1, outputTokens: 1 } } as never);

    await build().service.text(REQUEST);

    expect(generateTextMock.mock.calls[0][0]).not.toHaveProperty('maxOutputTokens');
  });

  it('leaves maxOutputTokens out of a streamed call that sets none', async () => {
    streamTextMock.mockReturnValue({
      textStream: deltasOf('Answer'),
      text: Promise.resolve('Answer'),
      usage: Promise.resolve({ inputTokens: 1, outputTokens: 1 }),
    } as never);

    await build().service.streamText(REQUEST, () => undefined);

    expect(streamTextMock.mock.calls[0][0]).not.toHaveProperty('maxOutputTokens');
  });

  it('leaves maxOutputTokens out of an object call that sets none', async () => {
    generateObjectMock.mockResolvedValue({ object: { ok: true }, usage: {} } as never);

    await build().service.object({ ...REQUEST, schema: z.object({ ok: z.boolean() }) });

    expect(generateObjectMock.mock.calls[0][0]).not.toHaveProperty('maxOutputTokens');
  });

  it('still passes a cap a caller sets on purpose', async () => {
    generateTextMock.mockResolvedValue({ text: 'Answer', usage: {} } as never);

    await build().service.text({ ...REQUEST, maxOutputTokens: 300 });

    expect(generateTextMock.mock.calls[0][0]).toMatchObject({ maxOutputTokens: 300 });
  });
});

describe('AiService.streamToolLoop', () => {
  it('runs the tools for up to maxSteps steps, streams the reply and records one usage row', async () => {
    streamTextMock.mockReturnValue(
      loopPass({
        deltas: ['Unit 101 is ', 'Maria Santos.'],
        text: 'Unit 101 is Maria Santos.',
        steps: 3,
        usage: { inputTokens: 900, outputTokens: 120, inputTokenDetails: { cacheReadTokens: 400 } },
      }),
    );

    const { service, usage } = build();
    const deltas: string[] = [];
    const result = await service.streamToolLoop(LOOP_REQUEST, (delta) => deltas.push(delta));

    expect(result).toEqual({ text: 'Unit 101 is Maria Santos.', stoppedEarly: false });
    expect(deltas).toEqual(['Unit 101 is ', 'Maria Santos.']);
    const call = streamTextMock.mock.calls[0][0] as unknown as Record<string, unknown>;
    expect(call.tools).toBe(LOOP_REQUEST.tools);
    expect(call.stopWhen).toEqual([{ stepCount: 6 }]);
    expect(typeof call.repairToolCall).toBe('function');
    expect(call).not.toHaveProperty('maxOutputTokens');
    expect(usage.record).toHaveBeenCalledTimes(1);
    expect(usage.record).toHaveBeenCalledWith(
      expect.objectContaining({
        outcome: 'ok',
        attempts: 3,
        inputTokens: 900,
        outputTokens: 120,
        cachedInputTokens: 400,
        detail: 'tools: find',
      }),
    );
  });

  it('rebuilds the instructions before each step from what the tools found', async () => {
    streamTextMock.mockReturnValue(loopPass({ text: 'Done.' }));
    let guide = 'no guide yet';

    await build().service.streamToolLoop({ ...LOOP_REQUEST, instructions: () => `You are Kit. ${guide}` }, () => undefined);

    const call = streamTextMock.mock.calls[0][0] as unknown as { prepareStep: () => { instructions: string } };
    guide = 'guide: utility runs';
    expect(call.prepareStep().instructions).toBe('You are Kit. guide: utility runs');
  });

  it('recovers a loop that ended without a reply with one pass that may not call tools', async () => {
    const toolTurn = { role: 'assistant', content: [{ type: 'tool-call', toolCallId: 'c1', toolName: 'find', input: {} }] };
    const toolResult = { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'c1', toolName: 'find', output: {} }] };
    const emptyTurn = { role: 'assistant', content: [{ type: 'reasoning', text: 'thinking…' }] };
    streamTextMock
      .mockReturnValueOnce(loopPass({ deltas: [], text: '   ', steps: 6, responseMessages: [toolTurn, toolResult, emptyTurn] }))
      .mockReturnValueOnce(loopPass({ text: 'Maria Santos rents Unit 101.', usage: { inputTokens: 50, outputTokens: 9 } }));

    const { service, usage } = build();
    const deltas: string[] = [];
    const result = await service.streamToolLoop(LOOP_REQUEST, (delta) => deltas.push(delta));

    expect(result).toEqual({ text: 'Maria Santos rents Unit 101.', stoppedEarly: false });
    expect(deltas).toEqual(['Maria Santos rents Unit 101.']);
    const recovery = streamTextMock.mock.calls[1][0] as unknown as Record<string, unknown>;
    expect(recovery.toolChoice).toBe('none');
    expect(recovery).not.toHaveProperty('stopWhen');
    expect(recovery.messages).toEqual([...REQUEST.messages, toolTurn, toolResult]);
    expect(recovery.instructions).toContain('Do not call a tool.');
    expect(usage.record).toHaveBeenCalledWith(
      expect.objectContaining({ outcome: 'ok', attempts: 7, inputTokens: 60, outputTokens: 14 }),
    );
  });

  it('throws when the recovery pass is empty too, and logs the turn as invalid', async () => {
    streamTextMock.mockReturnValue(loopPass({ text: '' }));

    const { service, usage } = build();
    await expect(service.streamToolLoop(LOOP_REQUEST, () => undefined)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(streamTextMock).toHaveBeenCalledTimes(2);
    expect(usage.record).toHaveBeenCalledWith(
      expect.objectContaining({ outcome: 'invalid', detail: 'empty reply; tools: find' }),
    );
  });

  it('hands the reply back to the caller when its stop condition ended the loop', async () => {
    streamTextMock.mockReturnValue(loopPass({ text: '', steps: 2 }));
    const stopWhen = jest.fn().mockReturnValue(true);

    const result = await build().service.streamToolLoop({ ...LOOP_REQUEST, stopWhen }, () => undefined);

    expect(result).toEqual({ text: '', stoppedEarly: true });
    expect(streamTextMock).toHaveBeenCalledTimes(1);
    const call = streamTextMock.mock.calls[0][0] as unknown as { stopWhen: unknown[] };
    expect(call.stopWhen).toEqual([{ stepCount: 6 }, stopWhen]);
  });

  it('records a provider failure mid-stream and answers with the unreachable error', async () => {
    streamTextMock.mockImplementation(((options: { onError: (event: { error: unknown }) => void }) => {
      options.onError({ error: new Error('socket hang up') });
      return loopPass({ text: '' });
    }) as never);

    const { service, usage } = build();
    await expect(service.streamToolLoop(LOOP_REQUEST, () => undefined)).rejects.toThrow(
      'Kit could not be reached. Try again in a moment.',
    );
    expect(usage.record).toHaveBeenCalledWith(expect.objectContaining({ outcome: 'error' }));
  });
});

describe('AiService.streamToolLoop status', () => {
  type ChunkHandler = (event: { chunk: Record<string, unknown> }) => void;

  /** One pass whose stream yields these chunks through onChunk, as the SDK does. */
  function passWithChunks(chunks: Record<string, unknown>[], text: string) {
    return ((options: { onChunk?: ChunkHandler }) => {
      for (const chunk of chunks) options.onChunk?.({ chunk });
      return loopPass({ text });
    }) as never;
  }

  it('reports each step, each tool call with its input, and the first reply text of a step', async () => {
    streamTextMock.mockImplementation(
      passWithChunks(
        [
          { type: 'start-step' },
          { type: 'text-delta', id: 't0', text: '   ' },
          { type: 'tool-call', toolCallId: 'c1', toolName: 'find', input: { query: 'Patrick Toledo' } },
          { type: 'tool-result', toolCallId: 'c1', toolName: 'find', output: {} },
          { type: 'start-step' },
          { type: 'text-delta', id: 't1', text: 'Patrick ' },
          { type: 'text-delta', id: 't1', text: 'holds ₱4,500.00.' },
        ],
        'Patrick holds ₱4,500.00.',
      ),
    );
    const statuses: unknown[] = [];

    await build().service.streamToolLoop({ ...LOOP_REQUEST, onStatus: (status) => statuses.push(status) }, () => undefined);

    expect(statuses).toEqual([
      { phase: 'thinking', step: 0 },
      { phase: 'tool', toolName: 'find', input: { query: 'Patrick Toledo' } },
      { phase: 'thinking', step: 1 },
      { phase: 'writing' },
    ]);
  });

  it('keeps counting steps into the recovery pass', async () => {
    streamTextMock
      .mockImplementationOnce(passWithChunks([{ type: 'start-step' }, { type: 'start-step' }], ''))
      .mockImplementationOnce(passWithChunks([{ type: 'start-step' }, { type: 'text-delta', id: 't', text: 'Done.' }], 'Done.'));
    const statuses: unknown[] = [];

    await build().service.streamToolLoop({ ...LOOP_REQUEST, onStatus: (status) => statuses.push(status) }, () => undefined);

    expect(statuses).toEqual([
      { phase: 'thinking', step: 0 },
      { phase: 'thinking', step: 1 },
      { phase: 'thinking', step: 2 },
      { phase: 'writing' },
    ]);
  });

  it('answers even when reporting a status throws', async () => {
    streamTextMock.mockImplementation(passWithChunks([{ type: 'start-step' }], 'Answer'));
    const onStatus = jest.fn(() => {
      throw new Error('client went away');
    });

    const result = await build().service.streamToolLoop({ ...LOOP_REQUEST, onStatus }, () => undefined);

    expect(result).toEqual({ text: 'Answer', stoppedEarly: false });
    expect(onStatus).toHaveBeenCalledTimes(1);
  });

  it('passes no chunk handler when nobody listens for status', async () => {
    streamTextMock.mockReturnValue(loopPass({ text: 'Answer' }));

    await build().service.streamToolLoop(LOOP_REQUEST, () => undefined);

    expect(streamTextMock.mock.calls[0][0]).not.toHaveProperty('onChunk');
  });
});
