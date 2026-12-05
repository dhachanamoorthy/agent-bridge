import { createHash } from 'node:crypto';
import { chmod, mkdir, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import type { Logger } from '@agent-bridge/server';

/**
 * Download-on-first-use of `cloudflared` for `agentBridge.tunnel: cloudflare-quick` (ADR 0011). The
 * release and its SHA-256 digests are pinned here: a download that does not match is discarded, so a
 * compromised mirror or release cannot swap the binary. To update, change the version and every
 * digest (take them from the GitHub release's asset digests and check them by hashing the files).
 */
export const CLOUDFLARED_VERSION = '2026.12.0';

export interface CloudflaredAsset {
  /** Release asset file name. */
  file: string;
  sha256: string;
  /** `tgz`: a gzipped tar holding `cloudflared`; `raw`: the executable itself. */
  format: 'tgz' | 'raw';
}

/** Keyed by `${process.platform}-${process.arch}`. */
const ASSETS: Readonly<Record<string, CloudflaredAsset>> = {
  'darwin-arm64': {
    file: 'cloudflared-darwin-arm64.tgz',
    sha256: '898c3fbb9660b56c1badc03e9cb978e9c503c206dc9ce611126da681de726d60',
    format: 'tgz',
  },
  'darwin-x64': {
    file: 'cloudflared-darwin-amd64.tgz',
    sha256: '09d1bf18ac1659e14d008e4111be2e312b0227173ace39f96219c8e1fa3bf5a7',
    format: 'tgz',
  },
  'linux-x64': {
    file: 'cloudflared-linux-amd64',
    sha256: '55a73f40dfac9bee4a3bde83d8e8ff9364ba35816c4921adca949dc4fb9ba3ef',
    format: 'raw',
  },
  'linux-arm64': {
    file: 'cloudflared-linux-arm64',
    sha256: '113022beb797eb4bb1fa4a32f451aac7ea013dbfad1a55ee22b59c424bf2d373',
    format: 'raw',
  },
  'linux-arm': {
    file: 'cloudflared-linux-arm',
    sha256: 'df03c66aee487f6b4e51329ae170eb1179ccfd967bf0bca9e992966bc36a04a0',
    format: 'raw',
  },
  'linux-ia32': {
    file: 'cloudflared-linux-386',
    sha256: '91f85383f7e22e59c0dd0ff6cbb5063bb4784c34cb9905c4aa5b76cd82205a7c',
    format: 'raw',
  },
  'win32-x64': {
    file: 'cloudflared-windows-amd64.exe',
    sha256: 'd0e5ea55d46d0d28e5b55029f5a960b08751594634eb75e43652aeeb0082bcba',
    format: 'raw',
  },
  // No arm64 Windows build is published; Windows 11 on Arm runs the x64 one.
  'win32-arm64': {
    file: 'cloudflared-windows-amd64.exe',
    sha256: 'd0e5ea55d46d0d28e5b55029f5a960b08751594634eb75e43652aeeb0082bcba',
    format: 'raw',
  },
  'win32-ia32': {
    file: 'cloudflared-windows-386.exe',
    sha256: '77b5d4ca359c6672b8a4904777cdb073f868cad23c52d5bedf7d245ed545e7c4',
    format: 'raw',
  },
};

export function cloudflaredAsset(platform: string, arch: string): CloudflaredAsset | undefined {
  return ASSETS[`${platform}-${arch}`];
}

export function cloudflaredDownloadUrl(asset: CloudflaredAsset, version = CLOUDFLARED_VERSION) {
  return `https://github.com/cloudflare/cloudflared/releases/download/${version}/${asset.file}`;
}

/** Where the downloaded copy lives: one folder per version under the extension's storage. */
export function downloadedCloudflaredPath(
  storageDir: string,
  platform: string,
  version = CLOUDFLARED_VERSION,
): string {
  return join(
    storageDir,
    'cloudflared',
    version,
    platform === 'win32' ? 'cloudflared.exe' : 'cloudflared',
  );
}

/** Largest download accepted; the real files are 20–60 MB. */
const MAX_BYTES = 128 * 1024 * 1024;

/**
 * The bytes of the regular file `name` in a gzipped (ustar/pax) tar, or undefined when absent.
 * Only what the cloudflared archive needs: no links, no sparse files.
 */
export function extractFromTgz(tgz: Uint8Array, name: string): Buffer | undefined {
  const tar = gunzipSync(tgz);
  let offset = 0;
  let longName: string | undefined;
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every((b) => b === 0)) return undefined;
    const field = (start: number, length: number): string =>
      header
        .subarray(start, start + length)
        .toString('utf8')
        .replace(/\0.*$/s, '');
    const size = Number.parseInt(field(124, 12).trim() || '0', 8);
    if (!Number.isFinite(size) || size < 0) return undefined;
    const type = field(156, 1);
    const prefix = field(345, 155);
    const dataStart = offset + 512;
    const data = tar.subarray(dataStart, dataStart + size);
    const entry = longName ?? (prefix ? `${prefix}/${field(0, 100)}` : field(0, 100));
    longName = undefined;
    if (type === 'x') {
      // pax extended header: `len path=value\n` records; only `path` matters here.
      const path = /\d+ path=([^\n]*)\n/.exec(data.toString('utf8'))?.[1];
      if (path) longName = path;
    } else if (type === 'L') {
      longName = data.toString('utf8').replace(/\0.*$/s, '');
    } else if ((type === '0' || type === '') && entry.replace(/^\.\//, '') === name) {
      return Buffer.from(data);
    }
    offset = dataStart + Math.ceil(size / 512) * 512;
  }
  return undefined;
}

export interface EnsureCloudflaredOptions {
  /** The extension's global storage folder. */
  storageDir: string;
  platform: NodeJS.Platform;
  arch: string;
  log: Logger;
  isExecutable(file: string): boolean;
  /** Ask the user before downloading; false = declined. */
  confirm(info: { version: string; url: string }): Promise<boolean>;
  /** Wraps the download, e.g. in a progress notification. */
  withProgress?<T>(task: () => Promise<T>): Promise<T>;
  fetch?: typeof fetch;
  /** Tests only: replace the pinned table entry and version. */
  asset?: CloudflaredAsset;
  version?: string;
}

class CloudflaredDownloadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CloudflaredDownloadError';
  }
}

async function readCapped(res: Response): Promise<Buffer> {
  const declared = Number(res.headers.get('content-length') ?? '0');
  if (declared > MAX_BYTES)
    throw new CloudflaredDownloadError('cloudflared download is too large.');
  if (!res.body) return Buffer.alloc(0);
  const chunks: Uint8Array[] = [];
  let total = 0;
  for await (const chunk of res.body) {
    total += chunk.byteLength;
    if (total > MAX_BYTES) {
      throw new CloudflaredDownloadError('cloudflared download is too large.');
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/**
 * Path of a verified `cloudflared` in extension storage, downloading it (after `confirm`) when it is
 * not there yet. Older downloaded versions are removed afterwards.
 */
export async function ensureCloudflared(opts: EnsureCloudflaredOptions): Promise<string> {
  const version = opts.version ?? CLOUDFLARED_VERSION;
  const target = downloadedCloudflaredPath(opts.storageDir, opts.platform, version);
  if (opts.isExecutable(target)) return target;

  const asset = opts.asset ?? cloudflaredAsset(opts.platform, opts.arch);
  if (!asset) {
    throw new CloudflaredDownloadError(
      `No cloudflared download for ${opts.platform}-${opts.arch}. Install cloudflared yourself and set agentBridge.cloudflaredPath.`,
    );
  }
  const url = cloudflaredDownloadUrl(asset, version);
  if (!(await opts.confirm({ version, url }))) {
    throw new CloudflaredDownloadError(
      'agentBridge.tunnel "cloudflare-quick" needs cloudflared. Allow the download, or install it and set agentBridge.cloudflaredPath.',
    );
  }

  const run = opts.withProgress ?? ((task) => task());
  await run(async () => {
    opts.log.info('downloading cloudflared', { version, url });
    let res: Response;
    try {
      res = await (opts.fetch ?? fetch)(url, { redirect: 'follow' });
    } catch (e) {
      throw new CloudflaredDownloadError(
        `Could not download cloudflared: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
    if (!res.ok) {
      throw new CloudflaredDownloadError(`Could not download cloudflared: HTTP ${res.status}.`);
    }
    const bytes = await readCapped(res);
    const digest = createHash('sha256').update(bytes).digest('hex');
    if (digest !== asset.sha256) {
      opts.log.error('cloudflared checksum mismatch', { expected: asset.sha256, actual: digest });
      throw new CloudflaredDownloadError(
        'The cloudflared download did not match its pinned checksum and was discarded.',
      );
    }
    const binary = asset.format === 'tgz' ? extractFromTgz(bytes, 'cloudflared') : bytes;
    if (!binary || binary.length === 0) {
      throw new CloudflaredDownloadError('The cloudflared archive did not contain cloudflared.');
    }
    const dir = join(opts.storageDir, 'cloudflared', version);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    // Write beside the target and rename, so a half-written file is never taken for the binary.
    const partial = `${target}.partial`;
    await writeFile(partial, binary, { mode: 0o755 });
    await chmod(partial, 0o755);
    await rename(partial, target);
    opts.log.info('cloudflared ready', { version, path: target });
  });

  await removeOtherVersions(join(opts.storageDir, 'cloudflared'), version, opts.log);
  return target;
}

async function removeOtherVersions(root: string, keep: string, log: Logger): Promise<void> {
  try {
    for (const entry of await readdir(root)) {
      if (entry !== keep) await rm(join(root, entry), { recursive: true, force: true });
    }
  } catch (e) {
    log.debug('could not clean old cloudflared downloads', { error: e });
  }
}
