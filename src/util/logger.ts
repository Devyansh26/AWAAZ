/**
 * Logging for the JS layer, with secret redaction.
 *
 * Awaaz keeps an LLM API key on the device and sends it in an `Authorization` header.
 * Request/response logging is genuinely useful while building an agent, so rather than
 * banning it, every message goes through [redact] first. `logger` is the only logging
 * entry point in `src/`; nothing calls `console.*` directly.
 *
 * There is no telemetry: logs stay in logcat and in the in-app run history.
 */

const SECRET_PATTERNS: readonly RegExp[] = [
  /(Bearer\s+)[\w.-]{8,}/gi,
  /(["']?api[-_]?key["']?\s*[:=]\s*["']?)[\w.-]{8,}/gi,
  /(["']?authorization["']?\s*[:=]\s*["']?)[\w.-]{8,}/gi,
  // Bare Azure/OpenAI-shaped keys: long unbroken runs of key alphabet.
  /\b[A-Za-z0-9]{32,}\b/g,
];

/** Replaces anything secret-shaped in [value] with `***`. */
export function redact(value: string): string {
  return SECRET_PATTERNS.reduce(
    (out, pattern) =>
      out.replace(pattern, (_match, prefix) => `${prefix ?? ''}***`),
    value,
  );
}

function format(args: readonly unknown[]): string {
  return args
    .map(arg => {
      if (typeof arg === 'string') {
        return arg;
      }
      if (arg instanceof Error) {
        return `${arg.name}: ${arg.message}`;
      }
      try {
        return JSON.stringify(arg);
      } catch {
        return String(arg);
      }
    })
    .join(' ');
}

const PREFIX = '[Awaaz]';

export const logger = {
  debug(...args: unknown[]): void {
    if (__DEV__) {
      console.log(PREFIX, redact(format(args)));
    }
  },
  info(...args: unknown[]): void {
    console.log(PREFIX, redact(format(args)));
  },
  warn(...args: unknown[]): void {
    console.warn(PREFIX, redact(format(args)));
  },
  error(...args: unknown[]): void {
    console.error(PREFIX, redact(format(args)));
  },
};
