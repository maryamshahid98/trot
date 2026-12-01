import { Inject, Injectable, RequestMethod } from '@nestjs/common';
import { DiscoveryService, MetadataScanner } from '@nestjs/core';
import { ROLE } from '../config/constants.ts';
import type { Role } from '../config/constants.ts';
import { APP_CONFIG } from '../config/env.ts';
import type { AppConfig } from '../config/env.ts';
import { IS_PUBLIC, ROLES_KEY, SELF_SERVICE } from './decorators.ts';
import { actingRole } from './titles.ts';

interface Route { method: string; path: string; roles: Role[] | undefined; selfService: boolean }

/**
 * What a person may ask for, read from the same @Roles marks and title rules the guard checks on every request, so the
 * screens never offer something that will be refused. A route is written "POST /schedule/:/publish".
 */
@Injectable()
export class PermissionsService {
  private routes: Route[] | undefined;

  constructor(
    @Inject(DiscoveryService) private readonly discovery: DiscoveryService,
    @Inject(MetadataScanner) private readonly scanner: MetadataScanner,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  forTitle(title: Role): string[] {
    this.routes ??= this.read();
    const allowed = this.routes.filter((r) => {
      const acting = actingRole(title, r.method, r.path.replaceAll(':', 'x'));
      if (acting === ROLE.CUSTOMER && r.selfService && !this.config.auth.customerSelfService) return false;
      return acting !== null && (!r.roles || r.roles.includes(acting));
    });
    return [...new Set(allowed.map((r) => `${r.method} ${r.path}`))].sort();
  }

  private read(): Route[] {
    const out: Route[] = [];
    for (const { instance, metatype } of this.discovery.getControllers()) {
      if (!instance || !metatype) continue;
      const base = (Reflect.getMetadata('path', metatype) as string | undefined) ?? '';
      const proto = Object.getPrototypeOf(instance) as Record<string, object>;
      for (const name of this.scanner.getAllMethodNames(proto)) {
        const handler = proto[name]!;
        const verb = Reflect.getMetadata('method', handler) as RequestMethod | undefined;
        if (verb === undefined || Reflect.getMetadata(IS_PUBLIC, handler) || Reflect.getMetadata(IS_PUBLIC, metatype)) continue;
        const own = (Reflect.getMetadata('path', handler) as string | undefined) ?? '';
        const parts = `${base}/${own}`.split('/').filter(Boolean).map((p) => (p.startsWith(':') ? ':' : p));
        const roles = (Reflect.getMetadata(ROLES_KEY, handler) ?? Reflect.getMetadata(ROLES_KEY, metatype)) as Role[] | undefined;
        out.push({ method: RequestMethod[verb], path: `/${parts.join('/')}`, roles, selfService: Reflect.getMetadata(SELF_SERVICE, handler) === true });
      }
    }
    return out;
  }
}
