import { derivedKeyFor, publicMediaUrl, resolveMediaTarget } from './media-registry';

describe('media-registry', () => {
  describe('derivedKeyFor', () => {
    it('places the variant beside the original under the same prefix', () => {
      expect(derivedKeyFor('floor-plans/550e8400-e29b-41d4-a716-446655440000.png', 'map')).toBe(
        'floor-plans/550e8400-e29b-41d4-a716-446655440000.map.r1.webp',
      );
      expect(derivedKeyFor('properties/550e8400-e29b-41d4-a716-446655440000.jpg', 'thumb')).toBe(
        'properties/550e8400-e29b-41d4-a716-446655440000.thumb.r1.webp',
      );
    });
  });

  describe('publicMediaUrl', () => {
    it('emits a sized media URL and stays null when the key is null', () => {
      expect(publicMediaUrl(null, 'thumb')).toBeNull();
      expect(publicMediaUrl('properties/photo.png', 'thumb')).toBe(
        'http://localhost:8000/api/v1/media/properties/photo.png?v=thumb&r=1',
      );
    });
  });

  describe('resolveMediaTarget', () => {
    it('404s private prefixes before any variant lookup', () => {
      expect(resolveMediaTarget('payment-proofs/abc.png', 'thumb')).toEqual({ kind: 'not-found' });
      expect(resolveMediaTarget('maintenance-request-photos/abc.jpg', 'map')).toEqual({ kind: 'not-found' });
      expect(resolveMediaTarget('resident-documents/abc.pdf')).toEqual({ kind: 'not-found' });
    });

    it('rejects unknown variants and map on property photos', () => {
      expect(resolveMediaTarget('properties/photo.png', 'full')).toEqual({
        kind: 'bad-request',
        reason: 'unknown-variant',
      });
      expect(resolveMediaTarget('properties/photo.png', 'map')).toEqual({
        kind: 'bad-request',
        reason: 'variant-not-allowed',
      });
    });

    it('serves the original when v is omitted', () => {
      expect(resolveMediaTarget('residents/photo.png')).toEqual({ kind: 'original', key: 'residents/photo.png' });
      expect(resolveMediaTarget('properties/photo.png')).toEqual({ kind: 'original', key: 'properties/photo.png' });
    });

    it('resolves a floor-plan map onto a sibling webp key', () => {
      const target = resolveMediaTarget('floor-plans/plan.png', 'map');
      expect(target).toMatchObject({
        kind: 'variant',
        sourceKey: 'floor-plans/plan.png',
        derivedKey: 'floor-plans/plan.map.r1.webp',
      });
    });
  });
});
