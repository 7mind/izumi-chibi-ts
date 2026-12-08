/**
 * distage for TypeScript: staged dependency injection after Scala's Izumi project.
 *
 * A module says how components are made; an injector plans which of them the roots need and in
 * which order, without running anything; executing the plan gives a locator that owns the
 * components. See README.md.
 */
export { Injector } from './injector.js';
export type { PlanOptions, VerifyOptions } from './injector.js';
export { ModuleDef } from './dsl/module.js';
export type { MakeDsl, MakeFrom, ManyDsl, ManyFrom, ModifyDsl, SubcontextDsl, SubcontextFrom } from './dsl/module.js';
export { DIKey } from './model/key.js';
export type { AnyKey, ClassLike, KeyKind, KeyLike, TypeOf, TypeOfClass, TypesOf } from './model/key.js';
export { Activation, Axis, AxisPoint } from './model/axis.js';
export { Functoid } from './model/functoid.js';
export { Lifecycle, PendingRelease } from './model/lifecycle.js';
export type { Acquired } from './model/lifecycle.js';
export { ApplyReflection, Id, Reflected } from './model/reflection.js';
export { Binding } from './model/binding.js';
export { Marker } from './model/marker.js';
export type { BindingKind, SubcontextDefinition } from './model/binding.js';
export type { Provider } from './model/provider.js';
export type { Origin } from './model/origin.js';
export { DefinitionError, DistageError, LocatorError, PlanningError, ProvisioningError, ReleaseError } from './model/errors.js';
export type { DefinitionProblem, PlanningIssue, PlanningIssueKind, ProvisioningFailure, ReleaseFailure } from './model/errors.js';
export { Plan } from './planner/plan.js';
export type { PlanStep, PlanStepKind } from './planner/plan.js';
export { VerificationError, VerificationResult } from './planner/verification.js';
export type { VerificationIssue } from './planner/verification.js';
export { Locator } from './runtime/locator.js';
export { Subcontext } from './runtime/subcontext.js';
