import type { Credentials } from '../state/persist.js';

export type PairResult = { ok: true; credentials: Credentials } | { ok: false; message: string };

const MESSAGES: Record<number, string> = {
  400: 'Enter the pairing code shown in VS Code.',
  401: 'That code is invalid or has expired. Generate a new one in VS Code.',
  403: 'This page is not allowed to pair with the host.',
  429: 'Too many attempts. Wait a minute and try again.',
};

/**
 * The QR code opens `https://<host>/#pair=<code>`. The code lives in the fragment so it never reaches
 * server logs or a Referer header.
 */
export function pairingCodeFromHash(hash: string): string | undefined {
  const code = new URLSearchParams(hash.replace(/^#/, '')).get('pair')?.trim();
  return code ? code : undefined;
}

/** A readable default device name, e.g. "iPhone" or "Android phone". */
export function guessDeviceName(userAgent: string): string {
  if (/iPad/.test(userAgent)) return 'iPad';
  if (/iPhone/.test(userAgent)) return 'iPhone';
  if (/Android/.test(userAgent)) return 'Android phone';
  return 'Browser';
}

/** `POST /api/pair` (same origin) → device credentials. */
export async function pairDevice(
  fetchFn: typeof fetch,
  code: string,
  deviceName: string,
): Promise<PairResult> {
  let res: Response;
  try {
    res = await fetchFn('/api/pair', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: code.trim(), deviceName: deviceName.trim() || 'Device' }),
      credentials: 'omit',
      cache: 'no-store',
    });
  } catch {
    return { ok: false, message: 'Cannot reach your computer. Check the network and try again.' };
  }
  if (!res.ok) {
    return { ok: false, message: MESSAGES[res.status] ?? `Pairing failed (HTTP ${res.status}).` };
  }
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    body = undefined;
  }
  if (
    typeof body === 'object' &&
    body !== null &&
    'deviceId' in body &&
    'token' in body &&
    typeof body.deviceId === 'string' &&
    typeof body.token === 'string'
  ) {
    return { ok: true, credentials: { deviceId: body.deviceId, token: body.token } };
  }
  return { ok: false, message: 'Unexpected reply from the host.' };
}
