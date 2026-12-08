// A module that is defined in a file whose path has parentheses, for tests/core/regressions.test.ts.
import { DIKey, ModuleDef } from '../../../src/distage/index.js';

export const Name = DIKey.token<string>('Name');
export const definitions = new ModuleDef().make(Name).from().value('in a directory with parentheses');
