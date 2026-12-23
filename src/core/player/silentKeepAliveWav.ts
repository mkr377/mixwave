import { Platform } from 'react-native';
import * as FileSystem from 'expo-file-system';

const KEEP_ALIVE_FILENAME = 'mixwave-silent-keepalive.wav';
let cachedKeepAliveUri: string | null = null;
let pendingUriPromise: Promise<string | null> | null = null;

/**
 * Generates a tiny 1-second 8kHz mono 8-bit unsigned PCM silent WAV as base64.
 * Sample value 0x80 is digital silence for 8-bit unsigned PCM (zero audible noise),
 * while keeping iOS AVAudioSession continuously active across track transitions.
 */
function buildSilentWavBase64(): string {
  const sampleRate = 8000;
  const numSamples = sampleRate; // 1.0 second
  const byteLength = 44 + numSamples;
  const bytes = new Uint8Array(byteLength);
  const view = new DataView(bytes.buffer);

  // "RIFF"
  bytes[0] = 0x52;
  bytes[1] = 0x49;
  bytes[2] = 0x46;
  bytes[3] = 0x46;
  view.setUint32(4, 36 + numSamples, true);
  // "WAVE"
  bytes[8] = 0x57;
  bytes[9] = 0x41;
  bytes[10] = 0x56;
  bytes[11] = 0x45;
  // "fmt "
  bytes[12] = 0x66;
  bytes[13] = 0x6d;
  bytes[14] = 0x74;
  bytes[15] = 0x20;
  view.setUint32(16, 16, true); // PCM subchunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate, true); // byte rate = sampleRate * 1 * 1
  view.setUint16(32, 1, true); // block align
  view.setUint16(34, 8, true); // 8 bits per sample
  // "data"
  bytes[36] = 0x64;
  bytes[37] = 0x61;
  bytes[38] = 0x74;
  bytes[39] = 0x61;
  view.setUint32(40, numSamples, true);

  // Fill PCM payload with 0x80 (exact center / silence for unsigned 8-bit PCM).
  bytes.fill(0x80, 44);

  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i];
    const b = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const c = i + 2 < bytes.length ? bytes[i + 2] : 0;
    const triple = (a << 16) | (b << 8) | c;
    out += alphabet[(triple >> 18) & 0x3f];
    out += alphabet[(triple >> 12) & 0x3f];
    out += i + 1 < bytes.length ? alphabet[(triple >> 6) & 0x3f] : '=';
    out += i + 2 < bytes.length ? alphabet[triple & 0x3f] : '=';
  }
  return out;
}

/**
 * Returns a local file URI to a tiny 1-second silent WAV file on iOS so
 * ExpoAvBackend can bridge track-switch gaps without losing background audio.
 */
export async function getSilentKeepAliveWavUri(): Promise<string | null> {
  if (Platform.OS !== 'ios') return null;
  if (cachedKeepAliveUri) return cachedKeepAliveUri;
  if (pendingUriPromise) return pendingUriPromise;

  pendingUriPromise = (async () => {
    try {
      const dir = FileSystem.cacheDirectory ?? FileSystem.documentDirectory;
      if (!dir) return null;
      const targetUri = `${dir}${KEEP_ALIVE_FILENAME}`;
      const info = await FileSystem.getInfoAsync(targetUri);
      if (!info.exists || (typeof info.size === 'number' && info.size < 4000)) {
        await FileSystem.writeAsStringAsync(targetUri, buildSilentWavBase64(), {
          encoding: FileSystem.EncodingType.Base64,
        });
      }
      cachedKeepAliveUri = targetUri;
      return targetUri;
    } catch {
      return null;
    } finally {
      pendingUriPromise = null;
    }
  })();

  return pendingUriPromise;
}
