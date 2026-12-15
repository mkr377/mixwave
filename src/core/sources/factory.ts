import type { QualityLevel, SourceBinding, TrackMeta } from '../models';
import type { SourceAdapter } from './adapter';
import type { SourceHealthTracker } from '../fallback/SourceHealthTracker';
import { SourceAggregator } from './SourceAggregator';
import { KuwoAdapter } from './KuwoAdapter';
import { MetingAdapter } from './MetingAdapter';
import { MetingMirrorAdapter } from './MetingMirrorAdapter';
import { FiveSingAdapter } from './FiveSingAdapter';
import { AudiusAdapter } from './AudiusAdapter';
import { GoMusicApiAdapter } from './GoMusicApiAdapter';
import { CustomAggregatorAdapter } from './CustomAggregatorAdapter';

export interface ProviderConfig {
  id: string;
  name: string;
  enabled: boolean;
  priority: number;
  baseUrl?: string;
  subSources?: string[];
}

export interface CreateAdaptersOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  customUrl?: string;
}

export const RETIRED_PROVIDER_IDS = new Set(['netease', 'bilibili']);

export function defaultProviderConfigs(): ProviderConfig[] {
  return [
    { id: 'custom', name: '自定义后端', enabled: false, priority: 100, baseUrl: '' },
    { id: 'kuwo', name: '酷我音乐', enabled: true, priority: 85 },
    { id: 'meting', name: 'GD 聚合音乐', enabled: true, priority: 75 },
    { id: 'meting_mirror', name: '多节点镜像源', enabled: true, priority: 70 },
    { id: 'fivesing', name: '5sing 音乐', enabled: true, priority: 55 },
    { id: 'audius', name: 'Audius 音乐', enabled: true, priority: 40 },
    { id: 'gomusic', name: 'Go Music API', enabled: false, priority: 30 },
  ];
}

/**
 * Normalize persisted provider configs by removing retired sources
 * (e.g. netease/bilibili) and appending any newly introduced default providers.
 */
export function normalizeProviderConfigs(persisted?: ProviderConfig[]): ProviderConfig[] {
  const defaults = defaultProviderConfigs();
  if (!Array.isArray(persisted) || persisted.length === 0) return defaults;
  const kept = persisted.filter((item) => item && !RETIRED_PROVIDER_IDS.has(item.id));
  const keptIds = new Set(kept.map((item) => item.id));
  for (const def of defaults) {
    if (!keptIds.has(def.id)) {
      kept.push(def);
    }
  }
  return kept.length > 0 ? kept : defaults;
}

export function createAdaptersFromConfigs(
  configs: ProviderConfig[],
  options: CreateAdaptersOptions = {},
): SourceAdapter[] {
  const adapters: SourceAdapter[] = [];
  for (const config of configs) {
    if (!config.enabled) continue;
    const shared = {
      fetchImpl: options.fetchImpl,
      timeoutMs: options.timeoutMs,
      priority: config.priority,
    };
    switch (config.id) {
      case 'kuwo':
        adapters.push(
          new KuwoAdapter({
            ...shared,
            baseUrl: config.baseUrl || undefined,
          }),
        );
        break;
      case 'meting':
        adapters.push(
          new MetingAdapter({
            ...shared,
            baseUrl: config.baseUrl || undefined,
            subSources: config.subSources,
          }),
        );
        break;
      case 'meting_mirror':
        adapters.push(
          new MetingMirrorAdapter({
            ...shared,
            endpoints: config.baseUrl ? [config.baseUrl] : undefined,
          }),
        );
        break;
      case 'fivesing':
        adapters.push(
          new FiveSingAdapter({
            ...shared,
            baseUrl: config.baseUrl || undefined,
          }),
        );
        break;
      case 'audius':
        adapters.push(
          new AudiusAdapter({
            ...shared,
            baseUrl: config.baseUrl || undefined,
          }),
        );
        break;
      case 'gomusic':
        adapters.push(new GoMusicApiAdapter({ ...shared, baseUrl: config.baseUrl || undefined }));
        break;
      case 'custom': {
        const baseUrl = config.baseUrl || options.customUrl;
        if (baseUrl) {
          adapters.push(
            new CustomAggregatorAdapter({
              ...shared,
              id: config.id,
              name: config.name,
              baseUrl,
            }),
          );
        }
        break;
      }
      default:
        break;
    }
  }
  return adapters;
}

export function createAggregator(
  configs: ProviderConfig[],
  options: CreateAdaptersOptions & { healthTracker?: SourceHealthTracker; timeoutMs?: number } = {},
): SourceAggregator {
  const adapters = createAdaptersFromConfigs(configs, options);
  return new SourceAggregator(adapters, {
    healthTracker: options.healthTracker,
    timeoutMs: options.timeoutMs ?? 4000,
  });
}

// Re-export models for convenience in tests/services.
export type { QualityLevel, SourceBinding, TrackMeta };
