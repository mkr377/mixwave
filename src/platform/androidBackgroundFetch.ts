import { Platform } from 'react-native';
import { getSignalTimeout } from '../core/sources/adapter';

const DEFAULT_ANDROID_XHR_TIMEOUT_MS = 12_000;

let installed = false;

function parseRawHeaders(rawHeaders: string): Headers {
  const headers = new Headers();
  const preProcessed = rawHeaders.replace(/\r?\n[\t ]+/g, ' ');
  for (const line of preProcessed.split(/\r?\n/)) {
    const idx = line.indexOf(':');
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    if (!key) continue;
    const value = line.slice(idx + 1).trim();
    try {
      headers.append(key, value);
    } catch {
      // Ignore malformed header names returned by upstream servers.
    }
  }
  return headers;
}

function createAbortError(): Error {
  const err = new Error('Aborted');
  err.name = 'AbortError';
  return err;
}

function createTimeoutError(timeoutMs: number): Error {
  const err = new Error(`Network request timed out after ${timeoutMs}ms`);
  err.name = 'TimeoutError';
  return err;
}

function applyRequestHeaders(
  xhr: XMLHttpRequest,
  request: Request,
  init?: RequestInit,
): void {
  const seen = new Set<string>();
  const rawInitHeaders = init?.headers;
  if (
    rawInitHeaders &&
    typeof rawInitHeaders === 'object' &&
    !(rawInitHeaders instanceof Headers) &&
    !Array.isArray(rawInitHeaders)
  ) {
    for (const key of Object.getOwnPropertyNames(rawInitHeaders)) {
      const value = (rawInitHeaders as Record<string, string | undefined>)[key];
      if (value === undefined) continue;
      seen.add(key.toLowerCase());
      xhr.setRequestHeader(key, String(value));
    }
  }
  request.headers.forEach((value: string, key: string) => {
    if (!seen.has(key.toLowerCase())) {
      xhr.setRequestHeader(key, value);
    }
  });
}

/**
 * Android background-safe fetch built directly on React Native's XMLHttpRequest.
 *
 * Why this is needed:
 * React Native's bundled `whatwg-fetch` wraps `resolve(new Response(...))` inside
 * `setTimeout(..., 0)`. On Android, `JavaTimerManager.onHostPause()` halts all
 * `setTimeout` callbacks whenever the app is in the background or screen is locked,
 * causing every `await fetch(...)` (e.g. Lock Screen / Control Center next/previous
 * track switching) to hang indefinitely until the user re-opens the app.
 *
 * By resolving/rejecting directly inside XHR callbacks (no `setTimeout`) and
 * delegating timeout enforcement to native OkHttp via `xhr.timeout`, network
 * requests resolve and time out cleanly in background, lock screen, and screen-off
 * playback.
 */
export function createAndroidBackgroundFetch(): typeof fetch {
  const backgroundFetch = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    return new Promise<Response>((resolve, reject) => {
      const normalizedInput = input instanceof URL ? input.toString() : input;
      const request = new Request(normalizedInput, init);
      const signal = request.signal ?? init?.signal;

      if (signal?.aborted) {
        reject(createAbortError());
        return;
      }

      const xhr = new XMLHttpRequest();
      let settled = false;

      const onAbort = () => {
        try {
          xhr.abort();
        } catch {
          // Ignore abort errors after completion.
        }
      };

      const cleanup = () => {
        if (signal) {
          signal.removeEventListener('abort', onAbort);
        }
      };

      const finishResolve = (res: Response) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(res);
      };

      const finishReject = (err: Error) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(err);
      };

      const timeoutMs =
        getSignalTimeout(signal) ??
        getSignalTimeout(init?.signal) ??
        DEFAULT_ANDROID_XHR_TIMEOUT_MS;

      xhr.onload = () => {
        const headers = parseRawHeaders(xhr.getAllResponseHeaders() || '');
        const isFile = request.url.startsWith('file://');
        const status =
          isFile && (xhr.status < 200 || xhr.status > 599) ? 200 : xhr.status;
        if (!isFile && status === 0) {
          finishReject(new TypeError('Network request failed'));
          return;
        }
        const url =
          'responseURL' in xhr && xhr.responseURL
            ? xhr.responseURL
            : headers.get('X-Request-URL') ?? request.url;
        const rawBody =
          xhr.response !== undefined && xhr.response !== null
            ? xhr.response
            : xhr.responseText;
        const body =
          status === 204 ||
          status === 205 ||
          status === 304 ||
          request.method.toUpperCase() === 'HEAD'
            ? null
            : rawBody;
        try {
          const response = new Response(body, {
            status,
            statusText: xhr.statusText || '',
            headers,
          });
          try {
            Object.defineProperty(response, 'url', {
              value: url,
              configurable: true,
            });
          } catch {
            // Some Response implementations have non-configurable url.
          }
          finishResolve(response);
        } catch (err) {
          finishReject(err instanceof Error ? err : new TypeError(String(err)));
        }
      };

      xhr.onerror = () => {
        finishReject(new TypeError('Network request failed'));
      };

      xhr.ontimeout = () => {
        finishReject(createTimeoutError(timeoutMs));
      };

      xhr.onabort = () => {
        finishReject(createAbortError());
      };

      try {
        xhr.open(request.method, request.url, true);
        xhr.timeout = Math.max(1000, Math.round(timeoutMs));

        if (request.credentials === 'include') {
          xhr.withCredentials = true;
        } else if (request.credentials === 'omit') {
          xhr.withCredentials = false;
        }

        xhr.responseType = 'text';
        applyRequestHeaders(xhr, request, init);

        if (signal) {
          signal.addEventListener('abort', onAbort, { once: true });
        }

        const bodyInit = (request as unknown as { _bodyInit?: BodyInit | null })._bodyInit;
        const sendBody =
          bodyInit !== undefined
            ? bodyInit
            : init?.body !== undefined
              ? init.body
              : null;
        xhr.send(sendBody as XMLHttpRequestBodyInit | null);
      } catch (err) {
        finishReject(err instanceof Error ? err : new TypeError(String(err)));
      }
    });
  };

  return backgroundFetch as typeof fetch;
}

export function installAndroidBackgroundFetch(): void {
  if (installed || Platform.OS !== 'android') return;
  if (typeof XMLHttpRequest !== 'function') return;
  installed = true;
  globalThis.fetch = createAndroidBackgroundFetch();
}

// Install immediately when imported as the first module in app/_layout.tsx
// so lazy adapters & playback services capture the background-safe fetch.
installAndroidBackgroundFetch();
