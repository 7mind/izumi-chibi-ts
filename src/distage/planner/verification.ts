import { Activation } from '../model/axis.js';
import type { Binding } from '../model/binding.js';
import { DistageError, type PlanningIssue, describeIssue } from '../model/errors.js';
import type { DIKey } from '../model/key.js';

/** A defect that some activation shows, with one such activation. */
export interface VerificationIssue {
  readonly issue: PlanningIssue;
  /** A complete, permitted activation under which planning fails with the issue. */
  readonly example: Activation;
  /** The choices that suffice for the issue: it occurs under every permitted activation that has them. */
  readonly where: Activation;
  /** In how many separate regions of the activations the issue was found. */
  readonly regions: number;
}

/**
 * What verification found: whether the roots can be planned under every activation.
 *
 * `ok` means: the search was complete, no activation fails, and no reachable binding is left
 * unused (unless unused bindings were allowed).
 */
export class VerificationResult {
  /** @internal results are made by an injector */
  constructor(
    readonly roots: readonly DIKey<unknown>[],
    /** The defects, each once, however many activations show it. */
    readonly issues: readonly VerificationIssue[],
    /**
     * The bindings that no permitted activation selects, although their key is reached and their
     * tags are permitted: a default beside alternatives for every choice, an alternative that a
     * more specific one always beats.
     */
    readonly unused: readonly Binding[],
    /** The search ran out of its budget: nothing is known about what it did not examine. */
    readonly incomplete: boolean,
    /** How many pairs of a key and a partial activation were examined. */
    readonly examined: number,
    private readonly unusedAllowed: boolean,
  ) {
    Object.freeze(this);
  }

  get ok(): boolean {
    return !this.incomplete && this.issues.length === 0 && (this.unusedAllowed || this.unused.length === 0);
  }

  /** Returns the result when it is ok, and throws a {@link VerificationError} otherwise. */
  orThrow(): this {
    if (!this.ok) {
      throw new VerificationError(this);
    }
    return this;
  }

  toString(): string {
    const roots = `[${this.roots.join(', ')}]`;
    if (this.ok) {
      return `distage: ${roots} can be planned under every activation (${this.examined} cases examined)${this.unused.length === 0 ? '' : `; ${this.unused.length} unused bindings were allowed`}`;
    }
    const lines = [`distage: verification of ${roots} failed`];
    if (this.incomplete) {
      lines.push(`  the search stopped after ${this.examined} cases: the budget is exhausted, and the result says nothing about the rest`);
    }
    this.issues.forEach((found, i) => {
      lines.push(`  ${i + 1}. ${describeIssue(found.issue, '     ')}`);
      lines.push(`     under: ${found.where}${found.regions > 1 ? ` and ${found.regions - 1} more` : ''}; for example ${found.example}`);
    });
    if (this.unused.length > 0 && !this.unusedAllowed) {
      lines.push('  bindings that no activation selects:');
      for (const binding of this.unused) {
        lines.push(`     ${binding}`);
      }
    }
    return lines.join('\n');
  }
}

/** Verification did not succeed. `result` has the details. */
export class VerificationError extends DistageError {
  constructor(readonly result: VerificationResult) {
    super(result.toString());
  }
}
