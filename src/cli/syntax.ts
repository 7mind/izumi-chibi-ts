/**
 * The marks that give an argument of a command line its meaning.
 */

/** Starts the argument that names a role: `:role-name`. */
export const ROLE_PREFIX = ':';

/** Starts an option that is split at the value separator: `--name`, `--name=value`. */
export const LONG_PREFIX = '--';

/** Starts an option that is never split: `-name`. */
export const SHORT_PREFIX = '-';

/** Parts the name from the value in `--name=value`. */
export const VALUE_SEPARATOR = '=';

/** Ends the options of the application or of a role: what follows are free arguments. */
export const OPTIONS_END = '--';
