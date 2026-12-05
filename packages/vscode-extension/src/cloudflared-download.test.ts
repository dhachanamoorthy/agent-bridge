import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { createLogger, type LogRecord } from '@agent-bridge/server';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  CLOUDFLARED_VERSION,
  type CloudflaredAsset,
  cloudflaredAsset,
  cloudflaredDownloadUrl,
  downloadedCloudflaredPath,
  type EnsureCloudflaredOptions,
  ensureCloudflared,
  extractFromTgz,
} from './cloudflared-download.js';

/** One tar entry: a 512-byte ustar header plus data padded to 512 bytes. */
function tarEntry(name: string, data: Buffer, type = '0', prefix = ''): Buffer {
  const header = Buffer.alloc(512);
  header.write(name, 0, 100, 'utf8');
  header.write('0000755\0', 100);
  header.write(`${data.length.toString(8).padStart(11, '0')}\0`, 124);
  header.write(type, 156);
  header.write('ustar\0', 257);
  header.write('00', 263);
  header.write(prefix, 345, 155, 'utf8');
  header.fill(' ', 148, 156);
  let sum = 0;
  for (const b of header) sum += b;
  header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148);
  const pad = Buffer.alloc((512 - (data.length % 512)) % 512);
  return Buffer.concat([header, data, pad]);
}

function tgz(...entries: Buffer[]): Buffer {
  return gzipSync(Buffer.concat([...entries, Buffer.alloc(1024)]));
}

const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

describe('extractFromTgz', () => {
  const body = Buffer.from('#!/bin/sh\necho cloudflared\n');

  it('finds the file among others', () => {
    const archive = tgz(
      tarEntry('README', Buffer.from('x'.repeat(700))),
      tarEntry('./cloudflared', body),
    );
    expect(extractFromTgz(archive, 'cloudflared')).toEqual(body);
  });

  it('follows ustar prefixes, pax and GNU long names', () => {
    expect(extractFromTgz(tgz(tarEntry('cloudflared', body, '0', '.')), 'cloudflared')).toEqual(
      body,
    );
    const pax = Buffer.from('20 path=cloudflared\n');
    expect(
      extractFromTgz(
        tgz(tarEntry('PaxHeader', pax, 'x'), tarEntry('truncated', body)),
        'cloudflared',
      ),
    ).toEqual(body);
    expect(
      extractFromTgz(
        tgz(tarEntry('././@LongLink', Buffer.from('cloudflared\0'), 'L'), tarEntry('t', body)),
        'cloudflared',
      ),
    ).toEqual(body);
  });

  it('ignores directories, links and other names', () => {
    expect(
      extractFromTgz(
        tgz(
          tarEntry('cloudflared', Buffer.alloc(0), '5'),
          tarEntry('cloudflared', Buffer.alloc(0), '2'),
          tarEntry('cloudflared-other', body),
        ),
        'cloudflared',
      ),
    ).toBeUndefined();
    expect(extractFromTgz(gzipSync(Buffer.alloc(100)), 'cloudflared')).toBeUndefined();
  });
});

describe('pinned assets', () => {
  it.each([
    ['darwin', 'arm64', 'cloudflared-darwin-arm64.tgz'],
    ['darwin', 'x64', 'cloudflared-darwin-amd64.tgz'],
    ['linux', 'x64', 'cloudflared-linux-amd64'],
    ['linux', 'arm64', 'cloudflared-linux-arm64'],
    ['win32', 'x64', 'cloudflared-windows-amd64.exe'],
    ['win32', 'arm64', 'cloudflared-windows-amd64.exe'],
  ])('%s-%s downloads %s with a sha256', (platform, arch, file) => {
    const asset = cloudflaredAsset(platform, arch);
    expect(asset?.file).toBe(file);
    expect(asset?.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(asset?.format).toBe(file.endsWith('.tgz') ? 'tgz' : 'raw');
  });

  it('has no entry for other systems, and builds release URLs', () => {
    expect(cloudflaredAsset('freebsd', 'x64')).toBeUndefined();
    const asset = cloudflaredAsset('linux', 'x64');
    if (!asset) throw new Error('missing');
    expect(cloudflaredDownloadUrl(asset)).toBe(
      `https://github.com/cloudflare/cloudflared/releases/download/${CLOUDFLARED_VERSION}/cloudflared-linux-amd64`,
    );
    expect(downloadedCloudflaredPath('/s', 'win32', '1')).toMatch(
      /cloudflared[\\/]1[\\/]cloudflared\.exe$/,
    );
  });
});

describe('ensureCloudflared', () => {
  let dir: string;
  let records: LogRecord[];
  let fetched: string[];
  let asked: number;
  const binary = Buffer.from('fake cloudflared binary');

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'ab-cf-'));
    records = [];
    fetched = [];
    asked = 0;
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  const respond =
    (body: Buffer | undefined, init: ResponseInit = {}): typeof fetch =>
    async (input) => {
      fetched.push(String(input));
      return new Response(body ? new Uint8Array(body) : null, init);
    };

  function options(
    asset: CloudflaredAsset,
    over: Partial<EnsureCloudflaredOptions> = {},
  ): EnsureCloudflaredOptions {
    return {
      storageDir: dir,
      platform: 'linux',
      arch: 'x64',
      log: createLogger({ level: 'debug', sink: (r) => records.push(r) }),
      isExecutable: (f) => existsSync(f),
      confirm: async () => {
        asked += 1;
        return true;
      },
      asset,
      version: '9.9.9',
      fetch: respond(binary),
      ...over,
    };
  }

  const raw: CloudflaredAsset = {
    file: 'cloudflared-linux-amd64',
    sha256: sha(binary),
    format: 'raw',
  };

  it('downloads, verifies and installs an executable after asking', async () => {
    const path = await ensureCloudflared(options(raw));
    expect(path).toBe(downloadedCloudflaredPath(dir, 'linux', '9.9.9'));
    expect(await readFile(path)).toEqual(binary);
    if (process.platform !== 'win32') expect((await stat(path)).mode & 0o111).not.toBe(0);
    expect(asked).toBe(1);
    expect(fetched).toEqual([
      'https://github.com/cloudflare/cloudflared/releases/download/9.9.9/cloudflared-linux-amd64',
    ]);
    // Second start: already there, no question, no download.
    await ensureCloudflared(options(raw));
    expect(asked).toBe(1);
    expect(fetched).toHaveLength(1);
  });

  it('unpacks the macOS archive', async () => {
    const archive = tgz(tarEntry('cloudflared', binary));
    const asset: CloudflaredAsset = { file: 'x.tgz', sha256: sha(archive), format: 'tgz' };
    const path = await ensureCloudflared(
      options(asset, { platform: 'darwin', arch: 'arm64', fetch: respond(archive) }),
    );
    expect(await readFile(path)).toEqual(binary);
  });

  it('discards a download that does not match the pinned checksum', async () => {
    const run = ensureCloudflared(options({ ...raw, sha256: '0'.repeat(64) }));
    await expect(run).rejects.toThrow(/pinned checksum/);
    expect(existsSync(downloadedCloudflaredPath(dir, 'linux', '9.9.9'))).toBe(false);
    expect(records.some((r) => r.msg === 'cloudflared checksum mismatch')).toBe(true);
  });

  it.each<[string, Partial<EnsureCloudflaredOptions>, RegExp]>([
    ['the user declines', { confirm: async () => false }, /Allow the download/],
    ['the server fails', { fetch: respond(Buffer.from('no'), { status: 404 }) }, /HTTP 404/],
    [
      'the network fails',
      {
        fetch: async () => {
          throw new Error('getaddrinfo ENOTFOUND');
        },
      },
      /ENOTFOUND/,
    ],
    [
      'the download is too large',
      { fetch: respond(binary, { headers: { 'content-length': String(500 * 1024 * 1024) } }) },
      /too large/,
    ],
    ['the archive lacks the binary', {}, /did not contain/],
  ])('fails when %s', async (name, over, message) => {
    const archive = tgz(tarEntry('other', binary));
    const asset: CloudflaredAsset =
      name === 'the archive lacks the binary'
        ? { file: 'x.tgz', sha256: sha(archive), format: 'tgz' }
        : raw;
    const fetchImpl = name === 'the archive lacks the binary' ? respond(archive) : undefined;
    await expect(
      ensureCloudflared(options(asset, { ...(fetchImpl ? { fetch: fetchImpl } : {}), ...over })),
    ).rejects.toThrow(message);
  });

  it('refuses systems without a published build', async () => {
    const opts = options(raw, { platform: 'freebsd' as NodeJS.Platform });
    delete opts.asset;
    await expect(ensureCloudflared(opts)).rejects.toThrow(
      /No cloudflared download for freebsd-x64/,
    );
  });

  it('runs the download inside withProgress and removes older versions', async () => {
    await mkdir(join(dir, 'cloudflared', '1.0.0'), { recursive: true });
    await writeFile(join(dir, 'cloudflared', '1.0.0', 'cloudflared'), 'old');
    let wrapped = 0;
    await ensureCloudflared(
      options(raw, {
        withProgress: (task) => {
          wrapped += 1;
          return task();
        },
      }),
    );
    expect(wrapped).toBe(1);
    expect(await readdir(join(dir, 'cloudflared'))).toEqual(['9.9.9']);
  });
});
