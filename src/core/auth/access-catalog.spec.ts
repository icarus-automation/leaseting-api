import { Reflector } from '@nestjs/core';

import { ACCESS_CATALOG } from './access-catalog';
import { AccessController } from './access.controller';
import { ORGANIZATION_MEMBER_ROLES } from './organization-roles';
import { ALL_PERMISSIONS, PERMISSION_GROUPS, permissionsOf } from './permissions';
import { REQUIRED_PERMISSIONS_KEY } from './require-permission.decorator';
import { collectRoutes } from './route-inventory';

describe('access catalog', () => {
  it('lists the groups in display order, with their labels', () => {
    expect(ACCESS_CATALOG.groups.map(({ id, label }) => ({ id, label }))).toEqual(
      PERMISSION_GROUPS.map(({ id, label }) => ({ id, label })),
    );
  });

  it('places every permission in exactly one group', () => {
    const codes = ACCESS_CATALOG.groups.flatMap((group) => group.permissions.map((permission) => permission.code));

    expect([...codes].sort()).toEqual([...ALL_PERMISSIONS].sort());
    expect(new Set(codes).size).toBe(codes.length);
  });

  it('labels and describes every permission under its area:action code', () => {
    for (const permission of ACCESS_CATALOG.groups.flatMap((group) => group.permissions)) {
      expect(Object.keys(permission).sort()).toEqual(['code', 'description', 'grantable', 'label', 'scopable']);
      expect(permission.code).toMatch(/^[a-z_]+:[a-z_]+$/);
      expect(permission.label.trim()).not.toBe('');
      expect(permission.description.trim()).not.toBe('');
      expect(typeof permission.scopable).toBe('boolean');
      expect(typeof permission.grantable).toBe('boolean');
    }
  });

  it('keeps team and role management out of custom roles', () => {
    const notGrantable = ACCESS_CATALOG.groups
      .flatMap((group) => group.permissions)
      .filter((permission) => !permission.grantable)
      .map((permission) => permission.code);

    expect(notGrantable).toEqual(['members:invite', 'members:update', 'members:deactivate', 'roles:manage']);
  });

  it('marks property-bound permissions as scopable and organization-wide ones as not', () => {
    const scopable = Object.fromEntries(
      ACCESS_CATALOG.groups.flatMap((group) => group.permissions).map(({ code, scopable }) => [code, scopable]),
    );

    expect(scopable).toMatchObject({
      'residents:manage': true,
      'payments:void': true,
      'parking_shifts:verify': true,
      'billing_setup:manage': false,
      'property_types:manage': false,
      'parking_rates:manage': false,
      'parking_terminals:manage': false,
      'reports:view_parking': true,
      'organization:update': false,
      'members:invite': false,
    });
  });

  it('lists the system roles with their audience and permissions', () => {
    expect(ACCESS_CATALOG.roles.map((role) => role.id)).toEqual(ORGANIZATION_MEMBER_ROLES);
    for (const role of ACCESS_CATALOG.roles) {
      expect(role.permissions).toEqual(permissionsOf(role.id));
      expect(role.label.trim()).not.toBe('');
    }
    expect(ACCESS_CATALOG.roles.map(({ id, audience }) => [id, audience])).toEqual([
      ['owner', 'staff'],
      ['admin', 'staff'],
      ['member', 'staff'],
      ['resident', 'resident'],
      ['parking_attendant', 'parking'],
    ]);
  });
});

describe('AccessController', () => {
  it('serves the catalog at GET /access/catalog to callers who can view roles', () => {
    const [route] = collectRoutes([AccessController]);

    expect(new AccessController().getAccessCatalog()).toBe(ACCESS_CATALOG);
    expect(route.key).toBe('GET /access/catalog');
    expect(new Reflector().get(REQUIRED_PERMISSIONS_KEY, route.handler)).toEqual(['roles:view']);
  });
});
