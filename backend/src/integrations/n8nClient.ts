export interface N8nLookupRequest {
  requestId: string;
  source: 'open_beauty_facts';
  barcode: string;
  timestamp: string;
}

export interface N8nCallbackPayload {
  requestId: string;
  source: 'open_beauty_facts';
  barcode: string;
  retrievedAt: string;
  rawResponse: unknown;
}

export type N8nDispatchResult =
  | { kind: 'accepted'; attempts: number }
  | { kind: 'result'; attempts: number; payload: N8nCallbackPayload };

export class N8nDispatchError extends Error {
  constructor(
    public readonly code: 'N8N_NOT_CONFIGURED' | 'N8N_UNAVAILABLE' | 'N8N_REJECTED' | 'N8N_INVALID_RESPONSE',
    message: string,
    public readonly retryable = false,
    public readonly attempts = 0,
  ) {
    super(message);
    this.name = 'N8nDispatchError';
  }
}

export interface N8nClientConfig {
  webhookUrl?: string;
  webhookSecret?: string;
  timeoutMs?: number;
  maxAttempts?: number;
  fetchImpl?: typeof fetch;
  sleep?: (milliseconds: number) => Promise<void>;
}

function isCallbackPayload(value: unknown): value is N8nCallbackPayload {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const body = value as Record<string, unknown>;
  return (
    typeof body.requestId === 'string' &&
    body.source === 'open_beauty_facts' &&
    typeof body.barcode === 'string' &&
    typeof body.retrievedAt === 'string' &&
    Object.prototype.hasOwnProperty.call(body, 'rawResponse')
  );
}

export async function dispatchLookupToN8n(
  lookup: N8nLookupRequest,
  config: N8nClientConfig = {},
): Promise<N8nDispatchResult> {
  const webhookUrl = config.webhookUrl ?? process.env.N8N_WEBHOOK_URL?.trim();
  const webhookSecret = config.webhookSecret ?? process.env.N8N_WEBHOOK_SECRET?.trim();
  if (!webhookUrl || !webhookSecret) {
    throw new N8nDispatchError(
      'N8N_NOT_CONFIGURED',
      'n8n product lookup is not configured.',
    );
  }
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(webhookUrl);
  } catch {
    throw new N8nDispatchError('N8N_NOT_CONFIGURED', 'n8n webhook URL is invalid.');
  }
  if (parsedUrl.protocol !== 'https:' && parsedUrl.hostname !== 'localhost' && parsedUrl.hostname !== '127.0.0.1') {
    throw new N8nDispatchError('N8N_NOT_CONFIGURED', 'n8n webhook URL must use HTTPS.');
  }

  const maxAttempts = Math.max(1, Math.min(config.maxAttempts ?? 3, 3));
  const fetchImpl = config.fetchImpl ?? fetch;
  const sleep = config.sleep ?? ((milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)));
  const configuredTimeout = Number(process.env.N8N_TIMEOUT_MS);
  const timeoutMs =
    config.timeoutMs ??
    (Number.isFinite(configuredTimeout) && configuredTimeout > 0 ? configuredTimeout : 8000);
  let lastError: N8nDispatchError | null = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(webhookUrl, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          Authorization: `Bearer ${webhookSecret}`,
          'X-CARE-Request-ID': lookup.requestId,
        },
        body: JSON.stringify(lookup),
        signal: controller.signal,
      });

      if (response.status === 202 || response.status === 204) {
        return { kind: 'accepted', attempts: attempt };
      }

      const text = await response.text();
      if (!response.ok) {
        const retryable = response.status === 429 || response.status >= 500;
        lastError = new N8nDispatchError(
          retryable ? 'N8N_UNAVAILABLE' : 'N8N_REJECTED',
          retryable ? 'n8n is unavailable right now.' : 'n8n rejected the lookup request.',
          retryable,
          attempt,
        );
      } else {
        let payload: unknown;
        try {
          payload = text ? JSON.parse(text) : null;
        } catch {
          throw new N8nDispatchError(
            'N8N_INVALID_RESPONSE',
            'n8n returned an invalid response.',
            false,
            attempt,
          );
        }
        if (
          payload &&
          typeof payload === 'object' &&
          !Array.isArray(payload) &&
          (payload as Record<string, unknown>).accepted === true
        ) {
          return { kind: 'accepted', attempts: attempt };
        }
        if (!isCallbackPayload(payload)) {
          throw new N8nDispatchError(
            'N8N_INVALID_RESPONSE',
            'n8n returned an invalid response.',
            false,
            attempt,
          );
        }
        return { kind: 'result', attempts: attempt, payload };
      }
    } catch (error) {
      if (error instanceof N8nDispatchError) {
        if (!error.retryable) throw error;
        lastError = new N8nDispatchError(
          error.code,
          error.message,
          true,
          attempt,
        );
      } else {
        lastError = new N8nDispatchError(
          controller.signal.aborted ? 'N8N_UNAVAILABLE' : 'N8N_UNAVAILABLE',
          controller.signal.aborted ? 'n8n request timed out.' : 'n8n is unavailable right now.',
          true,
          attempt,
        );
      }
    } finally {
      clearTimeout(timeout);
    }

    if (attempt < maxAttempts && lastError?.retryable) {
      await sleep(Math.min(250 * 2 ** (attempt - 1), 1000));
    }
  }

  throw lastError ?? new N8nDispatchError('N8N_UNAVAILABLE', 'n8n is unavailable right now.', true, maxAttempts);
}
