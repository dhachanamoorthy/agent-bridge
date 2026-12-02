/** Hard rule 8: secrets are never logged. Every log call goes through `redact`. */

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface LogRecord {
  ts: number;
  level: LogLevel;
  msg: string;
  fields?: unknown;
}

export interface Logger {
  debug(msg: string, fields?: Record<string, unknown>): void;
  info(msg: string, fields?: Record<string, unknown>): void;
  warn(msg: string, fields?: Record<string, unknown>): void;
  error(msg: string, fields?: Record<string, unknown>): void;
  /** Same sink and level, with `fields` merged into every record. */
  child(fields: Record<string, unknown>): Logger;
}

export interface LoggerOptions {
  level?: LogLevel;
  /** Receives already-redacted records. Default: one JSON line per record on stderr. */
  sink?: (record: LogRecord) => void;
  now?: () => number;
}

const ORDER: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };
const REDACTED = '[redacted]';

/** Keys whose values are always dropped, whatever they contain. */
const SECRET_KEY =
  /^(token|secret|password|passwd|pass|code|pairingCode|authorization|cookie|apiKey|api_key|key|privateKey|credentials?)$/i;

/** Secret-looking substrings inside free text. */
const SECRET_TEXT: readonly RegExp[] = [
  /\bab1_[A-Za-z0-9_-]{16,}/g, // our device tokens
  /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi,
  /\bsk-[A-Za-z0-9_-]{16,}/g, // common API key shape
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g, // GitHub tokens
  /\bAKIA[0-9A-Z]{16}\b/g, // AWS access key id
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
];

/** Deep-copy `value` with secret keys and secret-looking strings replaced. Cycles become `[circular]`. */
export function redact(value: unknown, seen = new WeakSet<object>()): unknown {
  if (typeof value === 'string') return redactText(value);
  if (typeof value !== 'object' || value === null) return value;
  if (seen.has(value)) return '[circular]';
  seen.add(value);
  if (value instanceof Error) {
    return { name: value.name, message: redactText(value.message) };
  }
  if (Array.isArray(value)) return value.map((v) => redact(v, seen));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    out[k] = SECRET_KEY.test(k) ? REDACTED : redact(v, seen);
  }
  return out;
}

export function redactText(text: string): string {
  return SECRET_TEXT.reduce((acc, re) => acc.replace(re, REDACTED), text);
}

function stderrSink(record: LogRecord): void {
  process.stderr.write(`${JSON.stringify(record)}\n`);
}

export function createLogger(opts: LoggerOptions = {}, base: Record<string, unknown> = {}): Logger {
  const min = ORDER[opts.level ?? 'info'];
  const sink = opts.sink ?? stderrSink;
  const now = opts.now ?? Date.now;
  const log =
    (level: LogLevel) =>
    (msg: string, fields?: Record<string, unknown>): void => {
      if (ORDER[level] < min) return;
      const merged = fields ? { ...base, ...fields } : base;
      const record: LogRecord = { ts: now(), level, msg: redactText(msg) };
      if (Object.keys(merged).length > 0) record.fields = redact(merged);
      sink(record);
    };
  return {
    debug: log('debug'),
    info: log('info'),
    warn: log('warn'),
    error: log('error'),
    child: (fields) => createLogger(opts, { ...base, ...fields }),
  };
}

/** Discards everything; for tests and embedding. */
export const silentLogger: Logger = createLogger({ sink: () => {} });
