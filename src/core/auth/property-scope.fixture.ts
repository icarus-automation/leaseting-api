import { PropertyScope } from './property-scope';
import { PropertyScopeService } from './property-scope.service';

/** A member scope limited to these properties, for tests. */
export const limitedTo = (...propertyIds: string[]): PropertyScope => PropertyScope.forMember('member', propertyIds);

interface TenantCounter {
  client: { tenant: { count(args: unknown): Promise<number> } };
}

/**
 * The real PropertyScopeService over a fixed scope, for unit tests of the
 * services that inject it. `assertTenant` counts through `tenantPrisma`,
 * which by default finds the tenant within scope.
 */
export function propertyScopeServiceFor(
  scope: PropertyScope = PropertyScope.ALL,
  tenantPrisma: TenantCounter = { client: { tenant: { count: () => Promise.resolve(1) } } },
): PropertyScopeService {
  const accessContext = { resolve: () => Promise.resolve({ propertyScope: scope }) };
  return new PropertyScopeService({} as never, accessContext as never, tenantPrisma as never);
}
