# packages/context — host-side context (hard rule 5)

`createFsContextService({ roots, ignore?, maxFileBytes?, maxTotalBytes?, maxSearchEntries? })` returns a
`ContextService` (`resolve(refs)`, `search(query, limit)`). The VS Code implementation lives in
`vscode-extension` (`createWorkspaceContextService`) and reuses this one for reads and `rankPaths` for search.

| File         | Holds                                                                                   |
| ------------ | --------------------------------------------------------------------------------------- |
| `service.ts` | `ContextService`, `ContextError` (+ codes), fs implementation, `matchTier`, `rankPaths` |
| `ignore.ts`  | `DEFAULT_IGNORE`, `createIgnoreMatcher`, `gitignorePatterns` (no negation)              |

## Rules

- Paths are workspace-relative. With several roots, the first segment is the root name (search results are
  prefixed the same way).
- A ref is rejected if it is malformed, ignored (checked on the requested **and** the symlink-resolved path),
  outside the root after `realpath`, not a regular file, binary (NUL byte) or over the size limits.
- Ignore matching is case-insensitive. This package reads no ignore files; callers pass patterns via
  `ignore` (the extension passes root `.gitignore`s through `gitignorePatterns`, dropping `!` lines).
- Search walks breadth-first, skips ignored paths and all symlinks, ranks basename-prefix > basename >
  path substring > subsequence, then shorter paths.
