import { unwrapJson } from './ai-json.util';

describe('unwrapJson', () => {
  it('leaves a clean object alone rather than repairing it in a loop', () => {
    expect(unwrapJson('{"topic":"in_scope"}')).toBeNull();
  });

  // How Anthropic answers through OpenRouter. Without this every model but
  // DeepSeek fails on nearly every call.
  it('unwraps a ```json fence', () => {
    const fenced = '```json\n{\n  "topic": "in_scope",\n  "dataset": null\n}\n```';
    expect(unwrapJson(fenced)).toBe('{\n  "topic": "in_scope",\n  "dataset": null\n}');
  });

  it('unwraps a bare ``` fence', () => {
    expect(unwrapJson('```\n{"a":1}\n```')).toBe('{"a":1}');
  });

  it('strips a sentence of preamble', () => {
    expect(unwrapJson('Here is the JSON you asked for:\n{"a":1}')).toBe('{"a":1}');
  });

  it('strips trailing commentary', () => {
    expect(unwrapJson('{"a":1}\n\nLet me know if you need changes.')).toBe('{"a":1}');
  });

  it('keeps nested braces intact', () => {
    const text = '```json\n{"params":{"search":"Maria Santos"}}\n```';
    expect(unwrapJson(text)).toBe('{"params":{"search":"Maria Santos"}}');
  });

  it('gives up on a reply with no object, leaving the original error to stand', () => {
    expect(unwrapJson('I cannot help with that.')).toBeNull();
    expect(unwrapJson('')).toBeNull();
    expect(unwrapJson('{ unterminated')).toBeNull();
  });
});
