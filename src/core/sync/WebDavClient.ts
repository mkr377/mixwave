const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** Dependency-free base64 encoder that works in Node and React Native. */
export function encodeBase64(input: string): string {
  const bytes: number[] = [];
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    if (code < 0x80) {
      bytes.push(code);
    } else if (code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < input.length) {
      const next = input.charCodeAt(i + 1);
      const cp = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00);
      bytes.push(
        0xf0 | (cp >> 18),
        0x80 | ((cp >> 12) & 0x3f),
        0x80 | ((cp >> 6) & 0x3f),
        0x80 | (cp & 0x3f),
      );
      i += 1;
    } else {
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    }
  }
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const b1 = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const b2 = i + 2 < bytes.length ? bytes[i + 2] : 0;
    out += BASE64_ALPHABET[b0 >> 2];
    out += BASE64_ALPHABET[((b0 & 0x03) << 4) | (b1 >> 4)];
    out += i + 1 < bytes.length ? BASE64_ALPHABET[((b1 & 0x0f) << 2) | (b2 >> 6)] : '=';
    out += i + 2 < bytes.length ? BASE64_ALPHABET[b2 & 0x3f] : '=';
  }
  return out;
}

export class WebDavError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'WebDavError';
  }
}

export interface WebDavClientOptions {
  baseUrl: string;
  username: string;
  password: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export interface WebDavFile {
  content: string;
  etag?: string;
  status: number;
}

export interface WebDavPutOptions {
  /** Optimistic concurrency: only overwrite if remote ETag matches. */
  ifMatch?: string;
  /** Only create when the file does not exist yet. */
  ifNoneMatch?: string;
  contentType?: string;
}

export interface WebDavPutResult {
  ok: boolean;
  status: number;
  etag?: string;
  conflict?: boolean;
}

/**
 * Minimal standard WebDAV client (Basic Auth) supporting MKCOL / GET / PUT
 * and ETag preconditions. Works with Nextcloud, Jianguoyun, AList, etc.
 */
export class WebDavClient {
  readonly baseUrl: string;
  private readonly username: string;
  private readonly password: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  constructor(options: WebDavClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.username = options.username;
    this.password = options.password;
    if (options.fetchImpl) {
      this.fetchImpl = options.fetchImpl;
    } else if (typeof fetch === 'function') {
      this.fetchImpl = fetch.bind(globalThis);
    } else {
      throw new Error('No fetch implementation available for WebDavClient');
    }
    this.timeoutMs = options.timeoutMs ?? 15_000;
  }

  private authHeader(): string {
    return `Basic ${encodeBase64(`${this.username}:${this.password}`)}`;
  }

  resolveUrl(path: string): string {
    if (/^https?:\/\//i.test(path)) return path;
    const normalized = path.startsWith('/') ? path : `/${path}`;
    const encoded = normalized
      .split('/')
      .map((segment) => encodeURIComponent(segment))
      .join('/');
    return `${this.baseUrl}${encoded}`;
  }

  private async request(
    method: string,
    path: string,
    init: RequestInit = {},
  ): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    const external = init.signal;
    const onAbort = () => controller.abort();
    if (external) {
      if (external.aborted) controller.abort();
      else external.addEventListener('abort', onAbort, { once: true });
    }
    try {
      return await this.fetchImpl(this.resolveUrl(path), {
        ...init,
        method,
        signal: controller.signal,
        headers: {
          Authorization: this.authHeader(),
          ...(init.headers as Record<string, string> | undefined),
        },
      });
    } catch (err) {
      throw new WebDavError(
        `WebDAV ${method} ${path} failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      clearTimeout(timer);
      if (external) external.removeEventListener('abort', onAbort);
    }
  }

  async testConnection(): Promise<boolean> {
    try {
      const res = await this.request('PROPFIND', '/', {
        headers: { Depth: '0' },
      });
      return (
        res.status === 207 ||
        res.status === 200 ||
        res.status === 204 ||
        res.status === 301 ||
        res.status === 302 ||
        res.status === 405
      );
    } catch {
      return false;
    }
  }

  async mkcol(path: string): Promise<void> {
    const res = await this.request('MKCOL', path);
    if (res.status === 201 || res.status === 200 || res.status === 204) return;
    // 405 Method Not Allowed / 301: collection already exists.
    if (res.status === 405 || res.status === 301) return;
    throw new WebDavError(`MKCOL ${path} failed with HTTP ${res.status}`, res.status);
  }

  /** Recursively ensure a collection path exists. */
  async ensureCollection(collectionPath: string): Promise<void> {
    const segments = collectionPath.split('/').filter(Boolean);
    let current = '';
    for (const segment of segments) {
      current += `/${segment}`;
      await this.mkcol(current);
    }
  }

  async ensureParentDirectory(filePath: string): Promise<void> {
    const normalized = filePath.startsWith('/') ? filePath : `/${filePath}`;
    const idx = normalized.lastIndexOf('/');
    if (idx <= 0) return;
    await this.ensureCollection(normalized.slice(0, idx));
  }

  async getFile(path: string): Promise<WebDavFile | null> {
    const res = await this.request('GET', path);
    if (res.status === 404) return null;
    if (!res.ok) {
      throw new WebDavError(`GET ${path} failed with HTTP ${res.status}`, res.status);
    }
    const content = await res.text();
    const etag = res.headers?.get?.('etag') ?? res.headers?.get?.('ETag') ?? undefined;
    return { content, etag: etag ?? undefined, status: res.status };
  }

  async putFile(
    path: string,
    content: string,
    options: WebDavPutOptions = {},
  ): Promise<WebDavPutResult> {
    const headers: Record<string, string> = {
      'Content-Type': options.contentType ?? 'application/json; charset=utf-8',
    };
    if (options.ifMatch) headers['If-Match'] = options.ifMatch;
    if (options.ifNoneMatch) headers['If-None-Match'] = options.ifNoneMatch;
    const res = await this.request('PUT', path, {
      headers,
      body: content,
    });
    if (res.status === 412) {
      return { ok: false, status: 412, conflict: true };
    }
    if (!res.ok) {
      throw new WebDavError(`PUT ${path} failed with HTTP ${res.status}`, res.status);
    }
    const etag = res.headers?.get?.('etag') ?? res.headers?.get?.('ETag') ?? undefined;
    return { ok: true, status: res.status, etag: etag ?? undefined };
  }
}
