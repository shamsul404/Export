/**
 * Studio Ultimate logger.
 *
 * Wraps console with leveled methods that scrub sensitive fields out of any
 * object arguments before printing. This is a defensive measure: providers,
 * background, and the router all log diagnostic info, and we never want a key
 * value or Authorization header to leak into the service worker console.
 *
 * Redaction is shallow: we clone each plain-object argument and replace the
 * value of any field whose name matches /apiKey|authorization|^key$|secret/i
 * with the literal string '[redacted]'. Arrays and primitives are passed
 * through. The original objects are never mutated.
 *
 * Default level is 'warn'. The build pipeline can override this by replacing
 * `process.env.STUDIO_LOG_LEVEL` via esbuild's `define` (e.g. set to 'info'
 * in dev). When the define is absent (e.g. under Node for the smoke test),
 * we fall back to the default.
 */

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };
const SECRET_RE = /apiKey|authorization|^key$|secret/i;

function resolveLevel() {
  // process.env.STUDIO_LOG_LEVEL is replaced at build time by esbuild's define.
  // In the absence of a define, `process` may not exist in the service worker;
  // guard accordingly.
  try {
    if (typeof process !== 'undefined' && process?.env?.STUDIO_LOG_LEVEL) {
      const v = String(process.env.STUDIO_LOG_LEVEL).toLowerCase();
      if (LEVELS[v] != null) return v;
    }
  } catch (_) {
    // ignore
  }
  return 'warn';
}

function redactValue(value, depth = 0) {
  if (value == null) return value;
  if (typeof value !== 'object') return value;
  if (depth > 4) return value; // prevent runaway recursion on cyclic objects
  if (Array.isArray(value)) {
    return value.map((v) => redactValue(v, depth + 1));
  }
  // Only clone plain-ish objects. Skip class instances like Error to keep
  // their stack traces intact when console prints them.
  const proto = Object.getPrototypeOf(value);
  if (proto && proto !== Object.prototype) return value;
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (SECRET_RE.test(k)) {
      out[k] = '[redacted]';
    } else if (v && typeof v === 'object') {
      out[k] = redactValue(v, depth + 1);
    } else {
      out[k] = v;
    }
  }
  return out;
}

function redactArgs(args) {
  return args.map((a) => redactValue(a));
}

export function createLogger(scope) {
  const level = resolveLevel();
  const threshold = LEVELS[level] ?? LEVELS.warn;
  const prefix = `[Studio Ultimate${scope ? ':' + scope : ''}]`;

  function emit(method, lvl, args) {
    if (LEVELS[lvl] < threshold) return;
    const safe = redactArgs(args);
    // eslint-disable-next-line no-console
    (console[method] || console.log).call(console, prefix, ...safe);
  }

  return {
    debug: (...args) => emit('debug', 'debug', args),
    info: (...args) => emit('info', 'info', args),
    warn: (...args) => emit('warn', 'warn', args),
    error: (...args) => emit('error', 'error', args),
  };
}

// Exported for tests.
export const __test__ = { redactValue, SECRET_RE };
