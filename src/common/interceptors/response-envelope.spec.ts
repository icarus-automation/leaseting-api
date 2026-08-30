import { shouldWrapApiEnvelope } from './response-envelope';

describe('shouldWrapApiEnvelope', () => {
  it('wraps ordinary JSON handler results', () => {
    expect(shouldWrapApiEnvelope({ headersSent: false }, { id: '1' })).toBe(true);
  });

  it('skips streamed responses that already wrote headers', () => {
    expect(shouldWrapApiEnvelope({ headersSent: true }, undefined)).toBe(false);
  });

  it('skips void @Res handlers so a JSON envelope cannot replace the stream', () => {
    expect(shouldWrapApiEnvelope({ headersSent: false }, undefined)).toBe(false);
  });
});
