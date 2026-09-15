import { isPrivateMediaKey } from './private-object.util';

describe('isPrivateMediaKey', () => {
  it('blocks payment proofs, receipts, and destination QR objects', () => {
    expect(isPrivateMediaKey('payment-proofs/abc.png')).toBe(true);
    expect(isPrivateMediaKey('payment-receipts/abc.jpg')).toBe(true);
    expect(isPrivateMediaKey('payment-destination-qr/abc.webp')).toBe(true);
  });

  it('blocks maintenance request photos, which show the inside of a home', () => {
    expect(isPrivateMediaKey('maintenance-request-photos/abc.jpg')).toBe(true);
  });

  it('allows existing public property and floor imagery', () => {
    expect(isPrivateMediaKey('properties/abc.png')).toBe(false);
    expect(isPrivateMediaKey('floor-plans/abc.png')).toBe(false);
  });
});
