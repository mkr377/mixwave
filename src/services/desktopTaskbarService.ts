import { Platform } from 'react-native';
import { usePlayerStore } from '../store/playerStore';
import { playNext, playPrevious, togglePlayPause } from './playbackService';

interface WebView2Bridge {
  postMessage: (message: unknown) => void;
  addEventListener: (
    type: 'message',
    listener: (event: { data: unknown }) => void,
  ) => void;
  removeEventListener: (
    type: 'message',
    listener: (event: { data: unknown }) => void,
  ) => void;
}

function getWebView2Bridge(): WebView2Bridge | null {
  if (Platform.OS !== 'web' || typeof window === 'undefined') return null;
  const chromeObj = (window as unknown as { chrome?: { webview?: WebView2Bridge } }).chrome;
  return chromeObj?.webview ?? null;
}

/**
 * Bridges MixWave playback state and controls with the Windows Desktop
 * WebView2 shell's ITaskbarList3 thumbnail toolbar buttons (Prev / Play-Pause / Next).
 */
export function startDesktopTaskbarLifecycle(): () => void {
  const webview = getWebView2Bridge();
  if (!webview) return () => undefined;

  let lastKey = '';

  const pushState = () => {
    const { isPlaying, currentTrack } = usePlayerStore.getState();
    const title = currentTrack?.meta.title ?? '';
    const artist = currentTrack?.meta.artists.join(' / ') ?? '';
    const hasTrack = Boolean(currentTrack);
    const key = `${isPlaying ? 1 : 0}|${hasTrack ? 1 : 0}|${title}|${artist}`;
    if (key === lastKey) return;
    lastKey = key;
    try {
      webview.postMessage(
        JSON.stringify({
          type: 'playbackState',
          isPlaying,
          hasTrack,
          title,
          artist,
        }),
      );
    } catch {
      // Ignore postMessage failures when host is closing.
    }
  };

  const onHostMessage = (event: { data: unknown }) => {
    let payload: { type?: string; action?: string } | null = null;
    if (typeof event.data === 'string') {
      try {
        payload = JSON.parse(event.data) as { type?: string; action?: string };
      } catch {
        return;
      }
    } else if (event.data && typeof event.data === 'object') {
      payload = event.data as { type?: string; action?: string };
    }
    if (!payload || payload.type !== 'taskbarControl') return;
    switch (payload.action) {
      case 'prev':
        void playPrevious();
        break;
      case 'toggle':
        void togglePlayPause();
        break;
      case 'next':
        void playNext();
        break;
      default:
        break;
    }
  };

  webview.addEventListener('message', onHostMessage);
  const unsubscribe = usePlayerStore.subscribe(pushState);
  pushState();

  return () => {
    unsubscribe();
    webview.removeEventListener('message', onHostMessage);
  };
}
