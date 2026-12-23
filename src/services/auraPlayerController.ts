import { useEffect, useState } from 'react';
import {
  DeviceEventEmitter,
  NativeEventEmitter,
  NativeModules,
  Platform,
} from 'react-native';

export interface AuraPlayerHostConfig {
  enabled: boolean;
  hasTrack: boolean;
  isDark: boolean;
  isCapsule: boolean;
  modalBlocked: boolean;
  miniRadiusDp: number;
  miniCoverRadiusDp: number;
  fullCoverRadiusDp: number;
  miniOffsetYDp: number;
  immediateOffset: boolean;
}

export interface AuraPlayerRuntimeState {
  open: boolean;
  interactive: boolean;
}

const isMobileNative = Platform.OS === 'android' || Platform.OS === 'ios';

let currentState: AuraPlayerRuntimeState = { open: false, interactive: false };
const listeners = new Set<(state: AuraPlayerRuntimeState) => void>();
let nativeSubscriptionAttached = false;
let iosEmitter: NativeEventEmitter | null = null;

function getIOSNativeModule():
  | {
      configureAuraPlayerHost?: (config: AuraPlayerHostConfig) => void;
      setAuraPlayerExpanded?: (expanded: boolean, animated: boolean) => void;
      configureClassicPlayerPull?: (enabled: boolean, modalBlocked: boolean) => void;
      addListener?: (eventName: string) => void;
      removeListeners?: (count: number) => void;
    }
  | undefined {
  if (Platform.OS !== 'ios') return undefined;
  return NativeModules.MixWaveAuraPlayer;
}

function getIOSEmitter(): NativeEventEmitter | null {
  if (Platform.OS !== 'ios') return null;
  if (iosEmitter) return iosEmitter;
  const mod = getIOSNativeModule();
  if (!mod) return null;
  iosEmitter = new NativeEventEmitter(mod as never);
  return iosEmitter;
}

function notifyListeners(next: AuraPlayerRuntimeState): void {
  if (
    currentState.open === next.open &&
    currentState.interactive === next.interactive
  ) {
    return;
  }
  currentState = next;
  listeners.forEach((listener) => listener(currentState));
}

function ensureNativeListener(): void {
  if (!isMobileNative || nativeSubscriptionAttached) return;
  if (Platform.OS === 'android') {
    nativeSubscriptionAttached = true;
    DeviceEventEmitter.addListener(
      'onAndroidAuraPlayerState',
      (evt: { open?: boolean; interactive?: boolean } | null | undefined) => {
        if (!evt) return;
        notifyListeners({
          open: Boolean(evt.open),
          interactive: Boolean(evt.interactive),
        });
      },
    );
    return;
  }
  const emitter = getIOSEmitter();
  if (!emitter) return;
  nativeSubscriptionAttached = true;
  emitter.addListener(
    'onIOSAuraPlayerState',
    (evt: { open?: boolean; interactive?: boolean } | null | undefined) => {
      if (!evt) return;
      notifyListeners({
        open: Boolean(evt.open),
        interactive: Boolean(evt.interactive),
      });
    },
  );
}

export function isAuraPlayerNativeSupported(): boolean {
  if (Platform.OS === 'android') {
    return Boolean(NativeModules.MixWaveMediaControl?.configureAuraPlayerHost);
  }
  if (Platform.OS === 'ios') {
    return Boolean(getIOSNativeModule()?.configureAuraPlayerHost);
  }
  return false;
}

export function configureAuraPlayerHost(config: AuraPlayerHostConfig): void {
  if (!isMobileNative) return;
  ensureNativeListener();
  if (!config.enabled || !config.hasTrack) {
    notifyListeners({ open: false, interactive: false });
  }
  if (Platform.OS === 'android') {
    NativeModules.MixWaveMediaControl?.configureAuraPlayerHost?.(config);
  } else {
    getIOSNativeModule()?.configureAuraPlayerHost?.(config);
  }
}

export function openAuraPlayer(animated = true): void {
  if (!isMobileNative) return;
  ensureNativeListener();
  if (Platform.OS === 'android') {
    NativeModules.MixWaveMediaControl?.setAuraPlayerExpanded?.(true, animated);
  } else {
    getIOSNativeModule()?.setAuraPlayerExpanded?.(true, animated);
  }
}

export function closeAuraPlayer(animated = true): void {
  if (!isMobileNative) return;
  ensureNativeListener();
  if (Platform.OS === 'android') {
    NativeModules.MixWaveMediaControl?.setAuraPlayerExpanded?.(false, animated);
  } else {
    getIOSNativeModule()?.setAuraPlayerExpanded?.(false, animated);
  }
}

export function configureClassicPlayerPull(
  enabled: boolean,
  modalBlocked: boolean,
): void {
  if (Platform.OS === 'android') {
    NativeModules.MixWaveMediaControl?.setPlayerPullListenEnabled?.(false);
    NativeModules.MixWaveMediaControl?.configureClassicPlayerPull?.(
      enabled,
      modalBlocked,
    );
  } else if (Platform.OS === 'ios') {
    getIOSNativeModule()?.configureClassicPlayerPull?.(enabled, modalBlocked);
  }
}

export function addClassicPlayerDismissListener(
  callback: () => void,
): () => void {
  if (Platform.OS === 'android') {
    const sub = DeviceEventEmitter.addListener(
      'onAndroidClassicPlayerDismiss',
      callback,
    );
    return () => sub.remove();
  }
  if (Platform.OS === 'ios') {
    const emitter = getIOSEmitter();
    if (!emitter) return () => undefined;
    const sub = emitter.addListener('onIOSClassicPlayerDismiss', callback);
    return () => sub.remove();
  }
  return () => undefined;
}

export function useAuraPlayerRuntimeState(): AuraPlayerRuntimeState {
  const [state, setState] = useState<AuraPlayerRuntimeState>(currentState);
  useEffect(() => {
    if (!isMobileNative) return undefined;
    ensureNativeListener();
    setState(currentState);
    const onChange = (next: AuraPlayerRuntimeState) => setState(next);
    listeners.add(onChange);
    return () => {
      listeners.delete(onChange);
    };
  }, []);
  return state;
}
