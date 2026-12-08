/** Where a definition was written: the position of the DSL call. */
export interface Origin {
  readonly file: string;
  readonly line: number;
  readonly column: number;
}

export function formatOrigin(origin: Origin | undefined): string {
  return origin === undefined ? 'unknown position' : `${origin.file}:${origin.line}:${origin.column}`;
}

type CaptureStackTrace = (target: { stack?: string }, above: Function) => void;

// V8 and the engines that follow it can cut a stack trace above a given function
const captureStackTrace = (Error as unknown as { readonly captureStackTrace?: CaptureStackTrace }).captureStackTrace;
const SCHEME = 'file://';
const FRAME = /(?:\(|\s)([^()\s]+):(\d+):(\d+)\)?\s*$/;

/**
 * The position from which a function of the DSL was called. It is read from a stack trace that
 * starts above that function, so it does not depend on how the library is packaged. Where the
 * engine cannot make such a trace the origin is undefined, and messages say so.
 */
export function captureOrigin(entry: Function): Origin | undefined {
  if (captureStackTrace === undefined) {
    return undefined;
  }
  const holder: { stack?: string } = {};
  captureStackTrace(holder, entry);
  for (const frame of (holder.stack ?? '').split('\n')) {
    const match = FRAME.exec(frame);
    if (match !== null) {
      const location = match[1] as string;
      return { file: location.startsWith(SCHEME) ? decodeURIComponent(location.slice(SCHEME.length)) : location, line: Number(match[2]), column: Number(match[3]) };
    }
  }
  return undefined;
}
