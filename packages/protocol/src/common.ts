import { z } from 'zod';

/** Opaque identifier (session, message, call, request, device...). */
export const Id = z.string().min(1).max(256);

/** Flat capability flags reported in `session.started` and `agents.list`. UI branches on these only. */
export const Capabilities = z.object({
  interrupt: z.boolean(),
  resume: z.boolean(),
  permissions: z.boolean(),
  attachments: z.boolean(),
  diffs: z.boolean(),
  modelSwitch: z.boolean(),
});
export type Capabilities = z.infer<typeof Capabilities>;

export const ModelInfo = z.object({
  id: Id,
  displayName: z.string().min(1),
});
export type ModelInfo = z.infer<typeof ModelInfo>;

/**
 * Workspace-relative path. Rejects obviously unsafe shapes (absolute, drive letters, `..` segments,
 * NUL). The host still enforces workspace roots and ignore rules (AGENTS.md hard rule 5).
 */
export const RelativePath = z
  .string()
  .min(1)
  .max(4096)
  .refine((p) => isSafeRelativePath(p), { message: 'path must be workspace-relative' });

function isSafeRelativePath(p: string): boolean {
  if (p.includes('\0')) return false;
  if (p.startsWith('/') || p.startsWith('\\') || /^[a-zA-Z]:/.test(p)) return false;
  return !p.split(/[\\/]/).includes('..');
}

const Line = z.int().min(1);

/** A reference the phone sends; never file contents. */
export const ContextRef = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('file'), path: RelativePath }),
  z
    .object({ kind: z.literal('range'), path: RelativePath, startLine: Line, endLine: Line })
    .refine((r) => r.endLine >= r.startLine, { message: 'endLine must be >= startLine' }),
]);
export type ContextRef = z.infer<typeof ContextRef>;
