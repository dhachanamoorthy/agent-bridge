# packages/context — host-side context (hard rule 5)

`createFsContextService({ roots, ignore?, maxFileBytes?, maxTotalBytes?, maxSearchEntries? })` returns a
`ContextService` (`resolve(refs)`, `search(query, limit)`). Phase 6 adds a `vscode.workspace` implementation of
the same interface.

| File         | Holds                                                                      |
| ------------ | -------------------------------------------------------------------------- |
| `service.ts` | `ContextService`, `ContextError` (+ codes), fs implementation, `matchTier` |
| `ignore.ts`  | `DEFAULT_IGNORE` (VCS, node_modules, secret files), `createIgnoreMatcher`  |

## Rules

- Paths are workspace-relative. With several roots, the first segment is the root name (search results are
  prefixed the same way).
- A ref is rejected if it is malformed, ignored (checked on the requested **and** the symlink-resolved path),
  outside the root after `realpath`, not a regular file, binary (NUL byte) or over the size limits.
- Ignore matching is case-insensitive. `.gitignore` files are **not** read yet; pass extra patterns via
  `ignore`.
- Search walks breadth-first, skips ignored paths and all symlinks, ranks basename-prefix > basename >
  path substring > subsequence, then shorter paths.
