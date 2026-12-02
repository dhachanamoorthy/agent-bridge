export {
  createIgnoreMatcher,
  DEFAULT_IGNORE,
  gitignorePatterns,
  type IgnoreMatcher,
} from './ignore.js';
export {
  ContextError,
  type ContextErrorCode,
  type ContextService,
  createFsContextService,
  type FsContextOptions,
  matchTier,
  rankPaths,
  type WorkspaceRoot,
} from './service.js';
