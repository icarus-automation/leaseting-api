import { renderPdf } from './pdf-renderer.util';
import { fixtureRenderInput, fixtureSpec } from './render-fixture';

describe('renderPdf', () => {
  // One render, both assertions: loading pdfmake and its fonts is by far the
  // most expensive thing in this suite, and rendering twice to check two
  // things doubles it for nothing.
  it('renders every block type without disturbing the spec it was given', async () => {
    const input = fixtureRenderInput();

    const bytes = await renderPdf(input);

    expect(bytes.subarray(0, 5).toString('latin1')).toBe('%PDF-');
    expect(bytes.byteLength).toBeGreaterThan(2000);
    // pdfmake rewrites the arrays handed to `ul`/`ol` in place, replacing each
    // string with an inline object of its own. The renderer copies them for
    // that reason; without the copy the caller's spec comes back corrupted and
    // anything reading it afterwards sees "[object Object]".
    expect(input.spec).toEqual(fixtureSpec());
  }, 60000);
});
