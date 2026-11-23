import { PropertiesController } from './properties.controller';
import { PropertiesService } from './properties.service';

describe('PropertiesController', () => {
  const propertiesService = {
    createProperty: jest.fn(),
    getAllProperties: jest.fn(),
    getProperty: jest.fn(),
    updateProperty: jest.fn(),
    archiveProperty: jest.fn(),
  };

  const controller = new PropertiesController(propertiesService as unknown as PropertiesService);

  beforeEach(() => jest.clearAllMocks());

  it('delegates list queries to the service', async () => {
    const page = { data: [], meta: { total: 0, page: 1, limit: 10, lastPage: 1 } };
    propertiesService.getAllProperties.mockResolvedValue(page);

    await expect(controller.getAllProperties({ page: 1, limit: 10 })).resolves.toBe(page);
    expect(propertiesService.getAllProperties).toHaveBeenCalledWith({ page: 1, limit: 10 });
  });

  it('passes the optional upload through to createProperty', async () => {
    const body = { name: 'A', propertyTypeId: 'type-1', addressLine: 'B', city: 'C' } as never;
    const session = { user: { id: 'user-1', name: 'Ada', email: 'ada@example.com' } } as never;
    await controller.createProperty(body, session, undefined);

    expect(propertiesService.createProperty).toHaveBeenCalledWith(
      body,
      undefined,
      { id: 'user-1', name: 'Ada', email: 'ada@example.com' },
    );
  });
});
