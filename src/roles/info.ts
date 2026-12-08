import type { Axis, Binding, DIKey, DefinitionProblem, ModuleDef, Origin } from '../distage/index.js';
import { type RoleDeclaration, type RoleDescriptor, type RoleKind, descriptorProblems, roleMarker, sameDescriptor } from './role.js';

/** A position as the messages of the core have it. */
function formatOrigin(origin: Origin | undefined): string {
  return origin === undefined ? 'unknown position' : `${origin.file}:${origin.line}:${origin.column}`;
}

/** A role that a module declares. */
export class RoleBinding {
  /** @internal roles are found by the launcher */
  constructor(
    readonly descriptor: RoleDescriptor,
    readonly kind: RoleKind,
    /** The key of the component that is the role. */
    readonly key: DIKey<unknown>,
    /** Where the role was declared; with several conditional bindings, the first. */
    readonly origin: Origin | undefined,
    /** Tells the roles that come with the launcher from those of the application. */
    readonly bundled: boolean,
  ) {
    Object.freeze(this);
  }

  /** The name of the role on the command line. */
  get id(): string {
    return this.descriptor.id;
  }

  toString(): string {
    return `${this.id}, ${this.kind} ${this.key} (at ${formatOrigin(this.origin)})`;
  }
}

/**
 * Tells which roles the application has and which of them this launch runs. The launcher provides
 * it as a component.
 */
export class RolesInfo {
  /** @internal */
  constructor(
    /** All roles of the application, sorted by name. */
    readonly available: readonly RoleBinding[],
    /** The roles of this launch, in the order in which they were asked for. */
    readonly required: readonly RoleBinding[],
  ) {
    Object.freeze(available);
    Object.freeze(required);
    Object.freeze(this);
  }

  /** The role of a name, or undefined when the application has none of that name. */
  find(id: string): RoleBinding | undefined {
    return this.available.find(role => role.id === id);
  }

  /** The available roles, one per line, with `[+]` in front of those that this launch runs. */
  toString(): string {
    const required = new Set(this.required.map(role => role.id));
    return this.available.map(role => `${required.has(role.id) ? '[+]' : '[ ]'} ${role}`).join('\n');
  }
}

/** The roles of an application, for a message about a role that it lacks. */
export function roleList(available: readonly RoleBinding[]): string {
  return available.length === 0 ? 'the application declares no roles' : `Available roles:\n${new RolesInfo(available, [])}`;
}

/** Axes as `repo:(prod|dummy) world:(real|mock)`. */
export function formatAxes(axes: readonly Axis[]): string {
  return axes.map(axis => `${axis.name}:(${axis.choices.join('|')})`).join(' ');
}

/** The axes of the application with their choices. The launcher provides it as a component. */
export class ActivationInfo {
  /** @internal */
  constructor(readonly axes: readonly Axis[]) {
    Object.freeze(axes);
    Object.freeze(this);
  }

  /** The axes as `repo:(prod|dummy) world:(real|mock)`. */
  toString(): string {
    return formatAxes(this.axes);
  }
}

/** The name and the version of the running application. The launcher provides it as a component. */
export class AppInfo {
  /** @internal */
  constructor(
    readonly name: string,
    readonly version: string,
  ) {
    Object.freeze(this);
  }
}

/** One binding of a role. A role has several when it is bound under several conditions. */
export interface RoleVariant {
  readonly role: RoleBinding;
  readonly binding: Binding;
}

/** The roles that a module declares. */
export interface DeclaredRoles {
  /** The roles, sorted by name. */
  readonly available: readonly RoleBinding[];
  /** Every binding of a role, in the order of the module. */
  readonly variants: readonly RoleVariant[];
  /** The mistakes in the declarations; the roles they concern are left out of the lists. */
  readonly problems: readonly DefinitionProblem[];
}

function sameDeclaration(role: RoleBinding, declaration: RoleDeclaration): boolean {
  return role.kind === declaration.kind && role.bundled === declaration.bundled && sameDescriptor(role.descriptor, declaration.descriptor);
}

/**
 * Reads the roles of a module from its bindings. A role is a name and a component: bindings of
 * one key under one name are the alternatives of one role and must declare it alike. Two keys
 * under one name are a mistake, as either both would be launched by the name or one of them
 * silently not at all. So are two names for one key, and a definition of the component of a role
 * that does not declare the role: the name would launch, under some activation, a component that
 * was declared as another role or as none.
 */
export function declaredRoles(module: ModuleDef): DeclaredRoles {
  const byId = new Map<string, RoleBinding>();
  // the roles by the class or token of their key: an application may have thousands of definitions
  const byIdentity = new Map<object, RoleBinding[]>();
  const rolesOf = (key: DIKey<unknown>): readonly RoleBinding[] => (byIdentity.get(key.identity) ?? []).filter(role => role.key.equals(key));
  const variants: RoleVariant[] = [];
  const problems: DefinitionProblem[] = [];
  for (const binding of module.bindings) {
    const declaration = binding.marker(roleMarker);
    if (declaration === undefined) {
      continue;
    }
    const mistakes = descriptorProblems(declaration.descriptor);
    if (mistakes.length > 0) {
      problems.push(...mistakes.map(mistake => ({ message: `the role of ${binding.key}: ${mistake}`, origin: binding.origin })));
      continue;
    }
    const id = declaration.descriptor.id;
    const first = byId.get(id);
    const sameComponent = rolesOf(binding.key).find(role => role.id !== id);
    if (sameComponent !== undefined) {
      problems.push({
        message: `the component ${binding.key} is declared as the role ${JSON.stringify(sameComponent.id)} at ${formatOrigin(sameComponent.origin)} and as the role ${JSON.stringify(id)} at ${formatOrigin(binding.origin)}; one component is one role, under one name`,
        origin: undefined,
      });
    } else if (first === undefined) {
      const role = new RoleBinding(declaration.descriptor, declaration.kind, binding.key, binding.origin, declaration.bundled);
      byId.set(id, role);
      byIdentity.set(binding.key.identity, [...(byIdentity.get(binding.key.identity) ?? []), role]);
      variants.push({ role, binding });
    } else if (!first.key.equals(binding.key)) {
      problems.push({
        message: `role name clash: ${JSON.stringify(id)} is declared by ${first.key} at ${formatOrigin(first.origin)} and by ${binding.key} at ${formatOrigin(binding.origin)}; every role needs a name of its own`,
        origin: undefined,
      });
    } else if (!sameDeclaration(first, declaration)) {
      problems.push({
        message: `the role ${JSON.stringify(id)} is declared as a ${first.kind} at ${formatOrigin(first.origin)} and differently, as a ${declaration.kind} or with another descriptor, at ${formatOrigin(binding.origin)}; the bindings of one role declare it alike`,
        origin: undefined,
      });
    } else {
      variants.push({ role: first, binding });
    }
  }
  for (const binding of module.bindings) {
    const role = binding.kind === 'make' && binding.marker(roleMarker) === undefined ? rolesOf(binding.key)[0] : undefined;
    if (role !== undefined) {
      problems.push({
        message: `the role ${JSON.stringify(role.id)}: its component ${binding.key} has a definition at ${formatOrigin(binding.origin)} that does not declare the role; every definition of the component of a role declares it, with makeTask or makeService`,
        origin: undefined,
      });
    }
  }
  // the names are the keys of a map: no two are equal
  const available = [...byId.values()].sort((a, b) => (a.id < b.id ? -1 : 1));
  return { available, variants, problems };
}
