import { DIKey } from '../distage/index.js';

/** Ends a line of the output. */
const LINE_END = '\n';

/**
 * Where the roles of an application print what they are asked for, such as the text of `:help` or
 * the report of a task. The log of the launcher goes elsewhere, so the output of a task can be
 * piped.
 */
export interface Output {
  /** Writes the text as it is. */
  write(text: string): void;
  /** Writes the text and ends the line. */
  line(text: string): void;
  /** Tells that the output is shown where ANSI colours work. */
  readonly colors: boolean;
}

/** The key of the {@link Output}. */
export const Output: DIKey<Output> = DIKey.token<Output>('Output');

/** The output that hands every text to a function. */
export function outputTo(sink: (text: string) => void, colors: boolean): Output {
  return Object.freeze({
    write: (text: string): void => sink(text),
    line: (text: string): void => sink(`${text}${LINE_END}`),
    colors,
  });
}
