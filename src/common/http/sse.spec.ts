import { isSseResponse, writeSse } from './sse';

describe('sse', () => {
  it('recognizes an event-stream content type', () => {
    expect(isSseResponse({ getHeader: () => 'text/event-stream; charset=utf-8' })).toBe(true);
    expect(isSseResponse({ getHeader: () => 'application/json' })).toBe(false);
  });

  it('writes one event block the client can parse', () => {
    const chunks: string[] = [];
    writeSse(
      { writableEnded: false, write: (chunk: string) => chunks.push(chunk) } as never,
      'delta',
      { text: 'Hi' },
    );
    expect(chunks).toEqual(['event: delta\ndata: {"text":"Hi"}\n\n']);
  });

  it('does not write after the response has ended', () => {
    const write = jest.fn();
    writeSse({ writableEnded: true, write } as never, 'delta', { text: 'Hi' });
    expect(write).not.toHaveBeenCalled();
  });
});
