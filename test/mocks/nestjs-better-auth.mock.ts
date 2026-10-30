// Jest stand-in for '@thallesp/nestjs-better-auth' (ESM-only, which ts-jest's
// CJS transform cannot parse). Wired up via moduleNameMapper in package.json.
// Access decorators write the same metadata keys as the real package, so
// guards and route checks under test read the same declarations as runtime.
import { SetMetadata } from '@nestjs/common';

export const Session = (): ParameterDecorator => () => undefined;

export const Roles = (roles: string[]) => SetMetadata('ROLES', roles);

export const AllowAnonymous = () => SetMetadata('PUBLIC', true);

export const OrgRoles = (roles: string[]) => SetMetadata('ORG_ROLES', roles);

export interface UserSession {
  user: unknown;
  session: { activeOrganizationId?: string | null };
}

export const AuthModule = {
  forRoot: (): { module: object } => ({ module: AuthModule }),
};
