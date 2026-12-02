import type { EventData, Prompt } from '@agent-bridge/protocol';

type PermissionOption = EventData<'permission.request'>['options'][number];
type ToolStatus = EventData<'tool.result'>['status'];

/** One scripted step of a mock turn. Build with the helpers below rather than by hand. */
export type Step =
  | { kind: 'text'; text: string; chunkSize: number; chunkDelayMs: number }
  | { kind: 'delay'; ms: number }
  | {
      kind: 'tool';
      name: string;
      summary: string;
      input?: unknown;
      output?: string;
      status: ToolStatus;
      /** `Infinity` = runs until the turn is interrupted. */
      durationMs: number;
    }
  | {
      kind: 'permission';
      action: string;
      detail: string;
      options: PermissionOption[];
      onAllow: Step[];
      onDeny: Step[];
    }
  | { kind: 'error'; message: string; fatal: boolean }
  | { kind: 'hang' };

export interface Scenario {
  description: string;
  steps: (prompt: Prompt) => Step[];
}

/** One assistant message, streamed in `chunkSize`-character deltas. */
export function text(
  value: string,
  { chunkSize = 12, chunkDelayMs = 30 }: { chunkSize?: number; chunkDelayMs?: number } = {},
): Step {
  return { kind: 'text', text: value, chunkSize: Math.max(1, chunkSize), chunkDelayMs };
}

export function delay(ms: number): Step {
  return { kind: 'delay', ms };
}

export function tool(
  name: string,
  summary: string,
  opts: { input?: unknown; output?: string; status?: ToolStatus; durationMs?: number } = {},
): Step {
  const { status = 'ok', durationMs = 300, ...rest } = opts;
  return { kind: 'tool', name, summary, status, durationMs, ...rest };
}

export const DEFAULT_PERMISSION_OPTIONS: PermissionOption[] = [
  { id: 'allow', label: 'Allow', decision: 'allow' },
  { id: 'deny', label: 'Deny', decision: 'deny' },
];

/** Pause the turn until a device answers, then run `onAllow` or `onDeny`. */
export function permission(
  action: string,
  detail: string,
  opts: { options?: PermissionOption[]; onAllow?: Step[]; onDeny?: Step[] } = {},
): Step {
  return {
    kind: 'permission',
    action,
    detail,
    options: opts.options ?? DEFAULT_PERMISSION_OPTIONS,
    onAllow: opts.onAllow ?? [],
    onDeny: opts.onDeny ?? [text("Okay, I won't do that.")],
  };
}

/** Non-fatal: ends the turn with `status: error`. Fatal: ends the session with reason `error`. */
export function error(message: string, { fatal = false }: { fatal?: boolean } = {}): Step {
  return { kind: 'error', message, fatal };
}

/** Wait until the turn is interrupted or the session disposed. */
export function hang(): Step {
  return { kind: 'hang' };
}
