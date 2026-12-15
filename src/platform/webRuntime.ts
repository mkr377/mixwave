import { Alert } from 'react-native';
import { seekTo, togglePlayPause } from '../services/playbackService';
import { usePlayerStore } from '../store/playerStore';

const FORBIDDEN_BROWSER_HEADERS = new Set([
  'accept-charset',
  'accept-encoding',
  'access-control-request-headers',
  'access-control-request-method',
  'connection',
  'content-length',
  'cookie',
  'cookie2',
  'date',
  'dnt',
  'expect',
  'host',
  'keep-alive',
  'origin',
  'referer',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'user-agent',
  'via',
]);

interface AlertCompatButton {
  text?: string;
  onPress?: () => void;
  style?: 'default' | 'cancel' | 'destructive';
}

let initialized = false;
let toastHost: HTMLDivElement | null = null;
let toastTimer: ReturnType<typeof setTimeout> | null = null;

function toPlainHeaders(input: HeadersInit | undefined | null): Record<string, string> {
  const result: Record<string, string> = {};
  if (!input) return result;
  if (typeof Headers !== 'undefined' && input instanceof Headers) {
    input.forEach((value: string, key: string) => {
      result[key] = value;
    });
  } else if (Array.isArray(input)) {
    for (const pair of input) {
      if (pair && pair.length >= 2) result[String(pair[0])] = String(pair[1]);
    }
  } else {
    for (const [key, value] of Object.entries(input)) {
      if (value !== undefined && value !== null) result[key] = String(value);
    }
  }
  return result;
}

function installFetchProxy(): void {
  if (typeof window === 'undefined' || typeof window.fetch !== 'function') return;
  const nativeFetch = window.fetch.bind(window);

  window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    try {
      const isRequest = typeof Request !== 'undefined' && input instanceof Request;
      const rawUrl =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.href
            : isRequest
              ? input.url
              : String(input);
      const resolved = new URL(rawUrl, window.location.href);
      const isHttp = resolved.protocol === 'http:' || resolved.protocol === 'https:';
      if (!isHttp || resolved.origin === window.location.origin) {
        return nativeFetch(input as RequestInfo, init);
      }

      const mergedHeaders: Record<string, string> = {};
      if (isRequest) Object.assign(mergedHeaders, toPlainHeaders(input.headers));
      Object.assign(mergedHeaders, toPlainHeaders(init?.headers));

      const proxyHeaders: Record<string, string> = {};
      const safeHeaders: Record<string, string> = {};
      for (const [key, value] of Object.entries(mergedHeaders)) {
        const lower = key.toLowerCase();
        if (lower === 'x-mixwave-proxy-headers') continue;
        if (FORBIDDEN_BROWSER_HEADERS.has(lower)) {
          proxyHeaders[key] = value;
        } else {
          safeHeaders[key] = value;
        }
      }

      const nextInit: RequestInit = { ...init };
      if (isRequest && !nextInit.method) nextInit.method = input.method;
      const method = (nextInit.method ?? 'GET').toUpperCase();
      if (
        isRequest &&
        nextInit.body === undefined &&
        method !== 'GET' &&
        method !== 'HEAD'
      ) {
        try {
          nextInit.body = await input.clone().arrayBuffer();
        } catch {
          // Ignore unreadable request bodies and forward the request as-is.
        }
      }
      const headers: Record<string, string> = { ...safeHeaders };
      if (Object.keys(proxyHeaders).length > 0) {
        headers['X-MixWave-Proxy-Headers'] = JSON.stringify(proxyHeaders);
      }
      nextInit.headers = headers;

      const proxyUrl = `${window.location.origin}/__proxy?url=${encodeURIComponent(resolved.href)}`;
      return nativeFetch(proxyUrl, nextInit);
    } catch {
      return nativeFetch(input as RequestInfo, init);
    }
  };
}

function ensureToastStyle(): void {
  if (document.getElementById('mixwave-toast-style')) return;
  const style = document.createElement('style');
  style.id = 'mixwave-toast-style';
  style.textContent = `
    .mixwave-toast {
      position: fixed;
      top: 20px;
      left: 50%;
      transform: translateX(-50%) translateY(-8px);
      z-index: 2147483647;
      max-width: min(520px, calc(100vw - 32px));
      padding: 12px 20px;
      border-radius: 14px;
      background: rgba(28, 28, 30, 0.94);
      color: #ffffff;
      box-shadow: 0 12px 32px rgba(0, 0, 0, 0.28);
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
      font-size: 14px;
      line-height: 20px;
      text-align: center;
      pointer-events: none;
      opacity: 0;
      transition: opacity 180ms ease, transform 180ms ease;
      word-break: break-word;
    }
    .mixwave-toast.visible {
      opacity: 1;
      transform: translateX(-50%) translateY(0);
    }
    .mixwave-toast-title {
      font-weight: 600;
    }
    .mixwave-toast-message {
      margin-top: 2px;
      font-size: 13px;
      opacity: 0.88;
    }
  `;
  document.head.appendChild(style);
}

function showToast(title: string, message?: string): void {
  ensureToastStyle();
  if (!toastHost) {
    toastHost = document.createElement('div');
    toastHost.className = 'mixwave-toast';
    toastHost.setAttribute('role', 'status');
    toastHost.setAttribute('aria-live', 'polite');
    document.body.appendChild(toastHost);
  }
  toastHost.textContent = '';
  const titleEl = document.createElement('div');
  titleEl.className = 'mixwave-toast-title';
  titleEl.textContent = title || '';
  toastHost.appendChild(titleEl);
  if (message) {
    const messageEl = document.createElement('div');
    messageEl.className = 'mixwave-toast-message';
    messageEl.textContent = message;
    toastHost.appendChild(messageEl);
  }
  // Force reflow so the entry transition restarts for consecutive toasts.
  void toastHost.offsetWidth;
  toastHost.classList.add('visible');
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toastHost?.classList.remove('visible');
  }, 3000);
}

function installAlertCompat(): void {
  const alertHost = Alert as unknown as {
    alert: (
      title?: string,
      message?: string,
      buttons?: AlertCompatButton[],
      options?: unknown,
    ) => void;
  };
  alertHost.alert = (title = '', message?: string, buttons?: AlertCompatButton[]): void => {
    if (buttons && buttons.length > 1) {
      const prompt = message ? `${title}\n\n${message}` : title;
      const confirmed = window.confirm(prompt);
      if (confirmed) {
        const target =
          buttons.find((b) => b.style === 'destructive') ??
          buttons.find((b) => b.style !== 'cancel' && !/取消|cancel/i.test(b.text ?? '')) ??
          buttons[buttons.length - 1];
        target?.onPress?.();
      } else {
        const cancel = buttons.find((b) => b.style === 'cancel' || /取消|cancel/i.test(b.text ?? ''));
        cancel?.onPress?.();
      }
      return;
    }
    showToast(title, message);
    if (buttons && buttons.length === 1) {
      buttons[0]?.onPress?.();
    }
  };
}

function installKeyboardShortcuts(): void {
  document.addEventListener('keydown', (event) => {
    if (event.defaultPrevented) return;
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const target = event.target as HTMLElement | null;
    if (target) {
      const tag = target.tagName;
      if (
        tag === 'INPUT' ||
        tag === 'TEXTAREA' ||
        tag === 'SELECT' ||
        target.isContentEditable ||
        target.getAttribute('contenteditable') === 'true'
      ) {
        return;
      }
    }
    if (event.code === 'Space' || event.key === ' ') {
      event.preventDefault();
      togglePlayPause();
      return;
    }
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      const state = usePlayerStore.getState();
      if (!state.currentTrack) return;
      event.preventDefault();
      const delta = event.key === 'ArrowLeft' ? -5000 : 5000;
      const max = state.durationMs > 0 ? state.durationMs : Number.MAX_SAFE_INTEGER;
      const next = Math.max(0, Math.min(max, state.positionMs + delta));
      seekTo(next);
    }
  });
}

export function initWebRuntime(): void {
  if (initialized) return;
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  initialized = true;

  document.title = 'MixWave';
  const referrerMeta = document.querySelector('meta[name="referrer"]');
  if (!referrerMeta) {
    const meta = document.createElement('meta');
    meta.name = 'referrer';
    meta.content = 'no-referrer';
    document.head.appendChild(meta);
  } else {
    referrerMeta.setAttribute('content', 'no-referrer');
  }
  const viewport = document.querySelector('meta[name="viewport"]');
  if (!viewport) {
    const meta = document.createElement('meta');
    meta.name = 'viewport';
    meta.content = 'width=device-width, initial-scale=1, maximum-scale=1';
    document.head.appendChild(meta);
  }
  const baseStyle = document.createElement('style');
  baseStyle.id = 'mixwave-web-base-style';
  baseStyle.textContent = `
    html, body { height: 100%; margin: 0; padding: 0; }
    body { overflow: hidden; -webkit-font-smoothing: antialiased; }
    #root { height: 100%; display: flex; }
  `;
  document.head.appendChild(baseStyle);

  installFetchProxy();
  installAlertCompat();
  installKeyboardShortcuts();
}
