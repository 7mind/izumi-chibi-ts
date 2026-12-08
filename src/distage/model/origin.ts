/** Where a definition was written: the position of the DSL call. */
export interface Origin {
  readonly file: string;
  readonly line: number;
  readonly column: number;
}

export function formatOrigin(origin: Origin | undefined): string {
  return origin === undefined ? 'unknown position' : `${origin.file}:${origin.line}:${origin.column}`;
}

type CaptureStackTrace = (target: { stack?: unknown }, above: Function) => void;

// V8 and the engines that follow it can cut a stack trace above a given function
const captureStackTrace = (Error as unknown as { readonly captureStackTrace?: CaptureStackTrace }).captureStackTrace;
const AT = /^\s*at /;
const POSITION = /^(.*):(\d+):(\d+)$/;

/**
 * Reads the position from one line of a V8 stack trace: "at function (location:line:column)" or
 * "at location:line:column". A location may contain spaces and parentheses, as paths do. A line
 * without a position gives undefined.
 */
export function parseFrame(frame: string): Origin | undefined {
  if (!AT.test(frame)) {
    return undefined;
  }
  const text = frame.replace(AT, '').trimEnd();
  // with a function name, the location is what the first " (" opens and the last ")" closes
  const open = text.indexOf(' (');
  const location = text.endsWith(')') && open >= 0 ? text.slice(open + 2, -1) : text.replace(/^async /, '');
  const match = POSITION.exec(location);
  return match === null ? undefined : Object.freeze({ file: match[1] as string, line: Number(match[2]), column: Number(match[3]) });
}

/**
 * The position from which a function of the DSL was called. It is read from a stack trace that
 * starts above that function, so it does not depend on how the library is packaged. Where the
 * engine cannot make such a trace the origin is undefined, and messages say so.
 */
export function captureOrigin(entry: Function): Origin | undefined {
  if (captureStackTrace === undefined) {
    return undefined;
  }
  const holder: { stack?: unknown } = {};
  captureStackTrace(holder, entry);
  // a program may replace the formatting of stack traces by something that is not text
  if (typeof holder.stack !== 'string') {
    return undefined;
  }
  for (const frame of holder.stack.split('\n')) {
    const origin = parseFrame(frame);
    if (origin !== undefined) {
      return origin;
    }
  }
  return undefined;
}
