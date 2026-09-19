import { renderPdf } from './pdf-renderer.util';
import { fixtureRenderInput, fixtureSpec } from './render-fixture';

describe('renderPdf', () => {
  it('renders every block type without disturbing the spec it was given', async () => {
    const input = fixtureRenderInput();

    const bytes = await renderPdf(input);

    expect(bytes.subarray(0, 5).toString('latin1')).toBe('%PDF-');
    expect(bytes.byteLength).toBeGreaterThan(2000);
    expect(input.spec).toEqual(fixtureSpec());
  }, 60000);
});
