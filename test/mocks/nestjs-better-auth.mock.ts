// Jest stand-in for '@thallesp/nestjs-better-auth' (ESM-only, which ts-jest's
// CJS transform cannot parse). Wired up via moduleNameMapper in package.json.
// Only the decorators referenced by code under test need real signatures.

export const Session = (): ParameterDecorator => () => undefined;

export const Roles = (): ClassDecorator & MethodDecorator => () => undefined;

export const AllowAnonymous = (): ClassDecorator & MethodDecorator => () => undefined;

export const OrgRoles = (): ClassDecorator & MethodDecorator => () => undefined;

export interface UserSession {
  user: unknown;
  session: { activeOrganizationId?: string | null };
}

export const AuthModule = {
  forRoot: (): { module: object } => ({ module: AuthModule }),
};
