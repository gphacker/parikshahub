import { logger } from '@ph/shared';
import type { GeneratedSheet } from './generate.js';

export interface Endpoints {
  loginUrl: string;
  scanningUrl: string;
}

export interface RunProgress {
  state: 'RUNNING' | 'BROKEN' | 'DONE';
  uploaded: number;
  skipped: number;
  failures: Array<{ sheetId: string; status: number; error?: string }>;
}

const HUB_PASSWORD = 'hub-demo';
const REQUEST_TIMEOUT_MS = 30_000;

/** Hubs log in as their demo staff account: HUB01 → hub01 / hub-demo. */
export async function hubToken(endpoints: Endpoints, hubId: string): Promise<string> {
  const res = await fetch(endpoints.loginUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: hubId.toLowerCase(), password: HUB_PASSWORD }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`hub ${hubId} login failed: HTTP ${res.status}`);
  return ((await res.json()) as { token: string }).token;
}

export class HubClient {
  constructor(
    private readonly endpoints: Endpoints,
    private readonly token: string,
  ) {}

  private async call(method: string, path: string, body?: Buffer | object) {
    const isPng = Buffer.isBuffer(body);
    const res = await fetch(`${this.endpoints.scanningUrl}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${this.token}`,
        ...(body === undefined ? {} : { 'content-type': isPng ? 'image/png' : 'application/json' }),
      },
      body: body === undefined ? undefined : isPng ? new Uint8Array(body) : JSON.stringify(body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const text = await res.text();
    return { status: res.status, body: text ? (JSON.parse(text) as Record<string, unknown>) : {} };
  }

  async openBatch(batchId: string, sheets: GeneratedSheet[]) {
    const res = await this.call('POST', '/batches', { batchId, manifest: sheets.map((s) => ({ sheetId: s.sheetId, sha256: s.sha256 })) });
    if (res.status !== 201 && res.status !== 200) throw new Error(`open batch ${batchId}: HTTP ${res.status} ${JSON.stringify(res.body)}`);
  }

  async missing(batchId: string): Promise<string[]> {
    const res = await this.call('GET', `/batches/${encodeURIComponent(batchId)}`);
    if (res.status !== 200) throw new Error(`batch ${batchId} status: HTTP ${res.status}`);
    return res.body.missing as string[];
  }

  uploadSheet(batchId: string, sheet: GeneratedSheet) {
    return this.call('PUT', `/batches/${encodeURIComponent(batchId)}/sheets/${encodeURIComponent(sheet.sheetId)}`, sheet.png);
  }
}

/**
 * Uploads sheets in order. A 201 is an upload, a 200 a sheet the server already had; anything else is
 * recorded as a failure. `breakAfter` simulates the hub's link dropping after that many uploads.
 */
export async function uploadSheets(
  client: HubClient,
  batchId: string,
  sheets: GeneratedSheet[],
  progress: RunProgress,
  breakAfter?: number,
): Promise<void> {
  for (const sheet of sheets) {
    if (breakAfter !== undefined && progress.uploaded >= breakAfter) {
      progress.state = 'BROKEN';
      logger.warn({ batchId, uploaded: progress.uploaded }, 'hub link dropped (fault)');
      return;
    }
    try {
      const res = await client.uploadSheet(batchId, sheet);
      if (res.status === 201) progress.uploaded++;
      else if (res.status === 200) progress.skipped++;
      else progress.failures.push({ sheetId: sheet.sheetId, status: res.status, error: String(res.body.error ?? '') });
    } catch (err) {
      progress.failures.push({ sheetId: sheet.sheetId, status: 0, error: (err as Error).message });
    }
  }
}
