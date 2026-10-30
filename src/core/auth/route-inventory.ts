import { RequestMethod, Type } from '@nestjs/common';
import { METHOD_METADATA, MODULE_METADATA, PATH_METADATA } from '@nestjs/common/constants';

export interface Route {
  /** `METHOD /path` under the `/api/v1` prefix, e.g. `GET /bills/:id`. */
  key: string;
  controller: Type;
  handler: (...args: unknown[]) => unknown;
  handlerName: string;
}

type ModuleEntry = Type | DynamicModuleEntry | ForwardReferenceEntry;

interface DynamicModuleEntry {
  module: Type;
  imports?: ModuleEntry[];
  controllers?: Type[];
}

interface ForwardReferenceEntry {
  forwardRef: () => ModuleEntry;
}

/**
 * Lists the controllers mounted under `rootModule` by following module imports
 * the way Nest does, so a controller no module registers is not reported.
 */
export function collectControllers(rootModule: Type): Type[] {
  const controllers = new Set<Type>();
  const visited = new Set<unknown>();

  const visit = (entry: ModuleEntry | undefined): void => {
    if (!entry || visited.has(entry)) return;
    visited.add(entry);

    if (entry instanceof Promise) {
      throw new Error('collectControllers cannot follow an async dynamic module import');
    }
    if ('forwardRef' in entry) {
      visit(entry.forwardRef());
      return;
    }
    if ('module' in entry) {
      entry.controllers?.forEach((controller) => controllers.add(controller));
      entry.imports?.forEach(visit);
      visit(entry.module);
      return;
    }

    readModuleMetadata<Type[]>(entry, MODULE_METADATA.CONTROLLERS).forEach((controller) =>
      controllers.add(controller),
    );
    readModuleMetadata<ModuleEntry[]>(entry, MODULE_METADATA.IMPORTS).forEach(visit);
  };

  visit(rootModule);
  return [...controllers];
}

/** Expands controllers into one entry per HTTP route, in declaration order. */
export function collectRoutes(controllers: Type[]): Route[] {
  return controllers.flatMap((controller) => {
    const prototype = controller.prototype as Record<string, Route['handler']>;
    const basePaths = readPaths(controller);

    return handlerNames(prototype).flatMap((handlerName) => {
      const handler = prototype[handlerName];
      const method = Reflect.getMetadata(METHOD_METADATA, handler) as RequestMethod | undefined;
      if (method === undefined) return [];

      return basePaths.flatMap((basePath) =>
        readPaths(handler).map((path) => ({
          key: `${RequestMethod[method]} ${joinPaths(basePath, path)}`,
          controller,
          handler,
          handlerName,
        })),
      );
    });
  });
}

function readModuleMetadata<T extends unknown[]>(target: object, key: string): T {
  return (Reflect.getMetadata(key, target) as T | undefined) ?? ([] as unknown as T);
}

function readPaths(target: object): string[] {
  const path = Reflect.getMetadata(PATH_METADATA, target) as string | string[] | undefined;
  if (path === undefined) return ['/'];
  return Array.isArray(path) ? path : [path];
}

function handlerNames(prototype: object): string[] {
  const names = new Set<string>();
  for (
    let current: object | null = prototype;
    current && current !== Object.prototype;
    current = Object.getPrototypeOf(current) as object | null
  ) {
    for (const name of Object.getOwnPropertyNames(current)) {
      const descriptor = Object.getOwnPropertyDescriptor(current, name);
      if (name !== 'constructor' && typeof descriptor?.value === 'function') names.add(name);
    }
  }
  return [...names];
}

function joinPaths(...segments: string[]): string {
  const joined = segments
    .map((segment) => segment.replace(/^\/+|\/+$/g, ''))
    .filter(Boolean)
    .join('/');
  return `/${joined}`;
}
