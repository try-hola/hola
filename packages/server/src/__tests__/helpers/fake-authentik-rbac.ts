/**
 * A stateful stand-in for the Authentik endpoints the provisioner grants
 * permissions through: roles, a role's permission assignment, groups that carry
 * roles, group membership, and the user list by path. Test-only; never imported by
 * production code.
 *
 * It answers only what both Authentik 2025.10.4 and 2026.11.1 serve, and refuses
 * what either one would:
 * - the direct user grant `POST /rbac/permissions/assigned_by_users/{id}/assign/`
 *   (removed in 2025.12) answers 404;
 * - a permission 2026.2 removed (`authentik_core.assign_user_permissions`) answers
 *   400, as 2026.11's assign validation does for an unknown permission;
 * - a role carried by a second group answers 400, as 2025.10 does ("Roles can only
 *   be used with a single group.");
 * - the permission list filtered by an unknown role answers 400, as both versions'
 *   role filter (a model choice) does;
 * - creating or granting a role, or attaching one to a group, needs an admin token;
 *   adding a member needs an admin token or a token whose account holds
 *   `authentik_core.add_user_to_group` through a role.
 *
 * A user's permissions are the union of the roles of the groups they are in, plus
 * any role attached to them directly (the shape of an `ak-migrated-role--user-<pk>`).
 */

export interface FakeRbacCall {
  method: string;
  path: string;
  auth?: string;
  body?: Record<string, unknown>;
}

interface Role {
  uuid: string;
  name: string;
  permissions: Set<string>;
}

interface Group {
  pk: string;
  name: string;
  roles: string[];
  users: number[];
}

interface User {
  pk: number;
  username: string;
  path: string;
}

/** Codenames Authentik no longer has (assigning one is refused). */
const REMOVED_PERMISSIONS = new Set(['authentik_core.assign_user_permissions']);

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

export class FakeAuthentikRbac {
  readonly calls: FakeRbacCall[] = [];
  readonly roles = new Map<string, Role>();
  readonly groups = new Map<string, Group>();
  readonly users: User[] = [];
  /** Roles attached to a user directly (what Authentik 2025.12 migrates direct grants to). */
  readonly userRoles = new Map<number, string[]>();
  /** Tokens that act as a superuser. */
  readonly adminTokens = new Set<string>();
  /** Non-admin tokens and the account each belongs to. */
  readonly tokenUsers = new Map<string, number>();
  /** Statuses to answer per `METHOD /pathname` (uuids and pks included), consumed one per call. */
  readonly failures = new Map<string, number[]>();
  /** Page size of the user list, whatever the caller asks for. */
  userPageSize = 100;
  /** Largest page of the permission list the fake serves, whatever the caller asks for more. */
  permissionPageSize = 100;
  private nextRole = 1;
  private nextGroup = 1;

  constructor(adminToken?: string) {
    if (adminToken) this.adminTokens.add(adminToken);
  }

  addRole(name: string, permissions: string[] = []): Role {
    const role: Role = { uuid: `role-${this.nextRole++}`, name, permissions: new Set(permissions) };
    this.roles.set(role.uuid, role);
    return role;
  }

  addGroup(name: string, roles: string[] = [], users: number[] = []): Group {
    const group: Group = { pk: `group-${this.nextGroup++}`, name, roles: [...roles], users: [...users] };
    this.groups.set(group.pk, group);
    return group;
  }

  roleByName(name: string): Role | undefined {
    return [...this.roles.values()].find((r) => r.name === name);
  }

  groupByName(name: string): Group | undefined {
    return [...this.groups.values()].find((g) => g.name === name);
  }

  /** Every permission `userPk` holds through its groups' roles and its own roles. */
  permissionsOf(userPk: number): Set<string> {
    const uuids = new Set(this.userRoles.get(userPk) ?? []);
    for (const g of this.groups.values()) if (g.users.includes(userPk)) for (const r of g.roles) uuids.add(r);
    const out = new Set<string>();
    for (const uuid of uuids) for (const p of this.roles.get(uuid)?.permissions ?? []) out.add(p);
    return out;
  }

  /** Calls that changed something (every method but GET). */
  writes(): FakeRbacCall[] {
    return this.calls.filter((c) => c.method !== 'GET');
  }

  /** Whether this fake serves `method pathname` (of the user endpoints, only the list). */
  serves(method: string, pathname: string): boolean {
    if (pathname === '/api/v3/core/users/') return method === 'GET';
    return pathname.startsWith('/api/v3/rbac/') || pathname.startsWith('/api/v3/core/groups/');
  }

  /** Answer a request this fake serves, or `undefined` for any other path. */
  answer(method: string, url: URL, body: Record<string, unknown> | undefined, auth?: string): Response | undefined {
    const p = url.pathname;
    if (!this.serves(method, p)) return undefined;
    this.calls.push({ method, path: p + url.search, auth, body });
    const failure = this.failures.get(`${method} ${p}`)?.shift();
    if (failure !== undefined) return json({ detail: 'injected failure' }, failure);
    const token = auth?.replace(/^Bearer /, '');
    const admin = token !== undefined && this.adminTokens.has(token);
    const denied = () => json({ detail: 'You do not have permission to perform this action.' }, 403);

    if (/^\/api\/v3\/rbac\/permissions\/assigned_by_users\/[^/]+\/(assign|unassign)\/$/.test(p)) {
      return json({ detail: 'Not found.' }, 404);
    }
    if (p === '/api/v3/rbac/permissions/' && method === 'GET') {
      // Global permissions, filtered by role (`?role=<uuid>`) and paged like Authentik.
      const roleId = url.searchParams.get('role');
      let perms: string[] = [];
      if (roleId !== null) {
        const role = this.roles.get(roleId);
        if (!role)
          return json({ role: ['Select a valid choice. That choice is not one of the available choices.'] }, 400);
        perms = [...role.permissions].sort();
      }
      const size = Math.min(Number(url.searchParams.get('page_size') ?? '20'), this.permissionPageSize);
      const page = Number(url.searchParams.get('page') ?? '1');
      const slice = perms.slice((page - 1) * size, page * size);
      const next = page * size < perms.length ? page + 1 : 0;
      return json({
        pagination: { next, current: page, count: perms.length },
        results: slice.map((x, i) => {
          const [app_label, codename] = [x.slice(0, x.indexOf('.')), x.slice(x.indexOf('.') + 1)];
          return { id: (page - 1) * size + i + 1, codename, app_label, model: 'model', name: x };
        }),
        autocomplete: {},
      });
    }
    const assign = /^\/api\/v3\/rbac\/permissions\/assigned_by_roles\/([^/]+)\/assign\/$/.exec(p);
    if (assign && method === 'POST') {
      if (!admin) return denied();
      const role = this.roles.get(assign[1]);
      if (!role) return json({ detail: 'Not found.' }, 404);
      const perms = (body?.permissions ?? []) as string[];
      const bad = perms.filter((x) => REMOVED_PERMISSIONS.has(x) || !x.includes('.'));
      if (bad.length) return json({ permissions: bad.map((x) => `Invalid permission: ${x}`) }, 400);
      perms.forEach((x) => role.permissions.add(x));
      return json(perms.map((_, i) => ({ id: i + 1 })));
    }
    if (p === '/api/v3/rbac/roles/') {
      if (method === 'GET') {
        const name = url.searchParams.get('name');
        const results = [...this.roles.values()]
          .filter((r) => name === null || r.name === name)
          .map((r) => ({ pk: r.uuid, name: r.name }));
        return json({ results });
      }
      if (method === 'POST') {
        if (!admin) return denied();
        const name = String(body?.name);
        if (this.roleByName(name)) return json({ name: ['role with this name already exists.'] }, 400);
        const role = this.addRole(name);
        return json({ pk: role.uuid, name }, 201);
      }
    }
    if (p === '/api/v3/core/groups/') {
      if (method === 'GET') {
        const name = url.searchParams.get('name');
        const results = [...this.groups.values()]
          .filter((g) => name === null || g.name === name)
          .map((g) => this.view(g));
        return json({ results });
      }
      if (method === 'POST') {
        const name = String(body?.name);
        const roles = (body?.roles ?? []) as string[];
        if (roles.length && !admin) return json({ roles: ['User does not have permission to assign roles.'] }, 400);
        if (this.groupByName(name)) return json({ name: ['group with this name already exists.'] }, 400);
        const problem = this.checkRoles(roles, undefined);
        if (problem) return problem;
        return json(this.view(this.addGroup(name, roles)), 201);
      }
    }
    const one = /^\/api\/v3\/core\/groups\/([^/]+)\/$/.exec(p);
    if (one) {
      const group = this.groups.get(one[1]);
      if (!group) return json({ detail: 'Not found.' }, 404);
      if (method === 'GET') return json(this.view(group));
      if (method === 'PATCH') {
        if (body?.roles !== undefined) {
          const roles = body.roles as string[];
          if (!admin) return json({ roles: ['User does not have permission to assign roles.'] }, 400);
          const problem = this.checkRoles(roles, group.pk);
          if (problem) return problem;
          group.roles = [...roles];
        }
        if (body?.users !== undefined) group.users = [...(body.users as number[])];
        return json(this.view(group));
      }
      if (method === 'DELETE') {
        this.groups.delete(group.pk);
        return new Response(null, { status: 204 });
      }
    }
    const member = /^\/api\/v3\/core\/groups\/([^/]+)\/(add_user|remove_user)\/$/.exec(p);
    if (member && method === 'POST') {
      const caller = token !== undefined ? this.tokenUsers.get(token) : undefined;
      const perm =
        member[2] === 'add_user' ? 'authentik_core.add_user_to_group' : 'authentik_core.remove_user_from_group';
      if (!admin && (caller === undefined || !this.permissionsOf(caller).has(perm))) return denied();
      const group = this.groups.get(member[1]);
      if (!group) return json({ detail: 'Not found.' }, 404);
      const pk = Number(body?.pk);
      if (member[2] === 'add_user') {
        if (!group.users.includes(pk)) group.users.push(pk);
      } else {
        group.users = group.users.filter((u) => u !== pk);
      }
      return new Response(null, { status: 204 });
    }
    if (p === '/api/v3/core/users/' && method === 'GET') {
      const path = url.searchParams.get('path');
      const page = Number(url.searchParams.get('page') ?? '1');
      const all = this.users.filter((u) => path === null || u.path === path);
      const slice = all.slice((page - 1) * this.userPageSize, page * this.userPageSize);
      const next = page * this.userPageSize < all.length ? page + 1 : 0;
      return json({ pagination: { next, current: page, count: all.length }, results: slice });
    }
    return json({ detail: `fake-authentik-rbac: unexpected ${method} ${p}` }, 500);
  }

  private view(g: Group): Record<string, unknown> {
    return { pk: g.pk, name: g.name, roles: [...g.roles], users: [...g.users] };
  }

  /** 400 when a role is unknown or already carried by another group (2025.10 allows one group per role). */
  private checkRoles(roles: string[], groupPk: string | undefined): Response | undefined {
    for (const uuid of roles) {
      if (!this.roles.has(uuid)) return json({ roles: [`Invalid pk "${uuid}" - object does not exist.`] }, 400);
      const other = [...this.groups.values()].find((g) => g.pk !== groupPk && g.roles.includes(uuid));
      if (other) return json(['Roles can only be used with a single group.'], 400);
    }
    return undefined;
  }
}
