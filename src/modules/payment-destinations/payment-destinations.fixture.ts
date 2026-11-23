import { PaymentDestinationType } from '@prisma/client';

import { PaymentDestinationResponse, PaymentDestinationsService } from './payment-destinations.service';

/** An enabled organization-wide e-wallet destination, for tests. */
export function destinationResponse(overrides: Partial<PaymentDestinationResponse> = {}): PaymentDestinationResponse {
  return {
    id: 'dest-1',
    displayName: 'GCash Main',
    type: PaymentDestinationType.E_WALLET,
    providerName: 'GCash',
    accountName: 'Brickstone',
    accountNumber: '09170000000',
    network: null,
    walletAddress: null,
    instructions: null,
    isEnabled: true,
    displayOrder: 0,
    propertyId: null,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
    ...overrides,
  };
}

/**
 * The real PaymentDestinationsService, for unit tests of the services that inject it:
 * its method rules run as written, over the destinations `effective` gives a property.
 */
export function paymentDestinationsServiceFor(
  effective: (propertyId: string) => Promise<PaymentDestinationResponse[]> = () => Promise.resolve([]),
): PaymentDestinationsService {
  const service = new PaymentDestinationsService({} as never, {} as never, {} as never, {} as never, {} as never);
  service.getEffectiveDestinations = effective;
  return service;
}
