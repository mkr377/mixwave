# MixWave — 多源聚合音乐 App（Android 优先）架构与设计方案

## 1. 产品定位与技术栈

- **产品形态**：Android 优先的多源聚合音乐客户端，功能完备度对标网易云音乐 / QQ 音乐（发现、聚合搜索、收藏与歌单、在线/本地下载播放、同步歌词、WebDAV 云同步），视觉与交互严格遵循 Apple Human Interface Guidelines（参考 `dickwu/apple-design-skill`）。
- **技术栈选型**：
  - **框架**：React Native (Expo SDK 52+) + TypeScript + Expo Router（面向 Android 优先，兼容 iOS；支持 EAS Build 或本地 Android prebuild 打包 APK，同时可在当前 Node 22 环境完整运行 TypeScript 检查与自动化测试）。
  - **状态管理**：`zustand`（按 player / library / source / sync / download / settings 分模块）。
  - **音频与本地存储**：`expo-av`（封装可替换的 `AudioEngine` 接口）+ `expo-file-system`（本地音频、封面、LRC 歌词下载与离线管理）+ `@react-native-async-storage/async-storage`。
  - **UI 材质与图标**：`expo-blur`（Liquid Glass 毛玻璃控制层）+ `@expo/vector-icons`（统一字重图标系统）+ `react-native-safe-area-context`。
  - **测试框架**：`vitest`（覆盖多源聚合、失效换源状态机、WebDAV 同步合并、LRC 歌词解析、下载离线回退与 Apple HIG 对比度校验）。

## 2. 多源聚合引擎（`src/core/sources/`）

参考 `Meting`、`guohuiyuan/go-music-api`、`cdyUuu/music-api`、`musicdl` 与 `UnblockNeteaseMusic` 的设计，采用可插拔 `MusicSourceAdapter` 接口：

### 2.1 统一数据模型
- `TrackMeta`：`title`, `artists`, `album`, `durationMs`, `coverUrl?`, `lrcUrl?`
- `SourceBinding`：`providerId`, `sourceTrackId`, `subSource?`, `quality`, `playUrl?`, `expiresAt?`, `verifiedAt?`, `latencyMs?`
- `UnifiedTrack`：`canonicalKey`（规范化曲目指纹）, `meta: TrackMeta`, `primaryBinding: SourceBinding`, `bindings: SourceBinding[]`

### 2.2 内置音源适配器
1. **`MetingAdapter`**：兼容 Meting / GD 音乐台风格聚合 API（支持 `netease` / `tencent` / `kugou` / `kuwo` 等子源，Endpoint 可在设置中自定义）。
2. **`GoMusicApiAdapter`**：兼容 `go-music-api` REST 接口协议（并发搜索与解析）。
3. **`NeteasePublicAdapter`**：网易云公开元数据、搜索与 LRC 歌词解析接口。
4. **`BilibiliAudioAdapter`**：B 站音频/投稿音频提取适配器（作为高可用兜底源，借鉴 UnblockNeteaseMusic）。
5. **`CustomAggregatorAdapter`**：支持用户填写自建后端（如 `cdyUuu/music-api`、`go-music-api`、`Meting`）地址并置为最高优先级。

### 2.3 并发搜索与跨源去重（`SourceAggregator`）
- `Promise.allSettled` 并发请求所有已启用且未熔断的音源，单源超时控制（默认 4000ms）。
- **指纹去重合并**：对歌名做归一化（去括号内非关键版本标注或区分 Live/伴奏/DJ，统一全半角与大小写），结合主歌手名 + 时长容差（±5s）合并同曲多源结果，将多个 `SourceBinding` 聚合到同一 `UnifiedTrack`。

## 3. 源失效检测与自动换源规划（`src/core/fallback/`）

借鉴 `UnblockNeteaseMusic` 的多源匹配与兜底思想，构建四层防失效体系：

1. **源健康度与熔断器（`SourceHealthTracker`）**：
   - 实时记录每个音源的成功数、失败数、连续失败数与平均延迟；
   - 连续失败 ≥ 3 次触发熔断冷却（默认 5 分钟），冷却期内跳过该源，冷却结束后半开探测恢复。
2. **播放链接有效性判定（`PlaybackValidator`）**：
   - 判定条件：`expiresAt` 过期、HTTP 403/404/410、响应 `Content-Type` 非音频流、试听版截断（实际音频时长 < 标称时长 50% 且标称 > 90s）、播放器解码错误。
3. **静默自动换源（`FallbackResolver`）**：
   - **阶段 A**：优先按健康度顺序尝试该曲已缓存的其他 `bindings`；
   - **阶段 B**：若全部失效，基于 `title + primaryArtist + durationMs` 并发搜索其他健康源，使用**综合匹配打分器**（标题相似度 45% + 歌手匹配度 35% + 时长接近度 20%，对伴奏/翻唱/DJ 错配进行惩罚，合格阈值 ≥ 0.68）挑选最佳替代源；
   - **阶段 C**：换源成功后自动更新该曲的 `primaryBinding` 与 `bindings` 并标记待同步，界面轻提示“已自动切换至 [源名]”。
4. **手动换源与本地离线兜底**：
   - 播放页与歌曲菜单支持“切换音源”弹窗（展示各源状态、音质、延迟，可一键指定）；
   - 若歌曲已下载到本地，网络异常或全源失效时自动无缝切换至本地文件播放。

## 4. WebDAV 元数据同步方案（`src/core/sync/`）

- **同步原则**：**绝不上传 MP3/FLAC 音频文件**，仅同步轻量化 JSON 元数据，兼容坚果云、Nextcloud、AList 等标准 WebDAV 服务。
- **远端路径**：`/MixWave/library.v1.json`（自动 `MKCOL` 创建目录，支持 `ETag` 增量校验）。
- **核心 Schema（`SyncLibraryDocument`）**：
  - `schemaVersion: 1`, `deviceId`, `updatedAt`
  - `favorites: SyncTrackRecord[]`
  - `playlists: SyncPlaylistRecord[]`
  - `SyncTrackRecord` 包含：`canonicalKey`, `title`, `artists`, `album`, `durationMs`, `coverUrl?`, `primarySource: { providerId, sourceTrackId, subSource?, quality? }`, `fallbackSources`, `addedAt`, `updatedAt`, `deletedAt?`（墓碑字段）
- **冲突解决**：
  - 项级 Last-Write-Wins (LWW) + 墓碑（Tombstone）合并算法：对比本地与远端同一 `canonicalKey` 的 `updatedAt`，保留较新记录；正确传播删除（`deletedAt`）与自动换源后的新 `primarySource`，避免多端同步时已删歌曲复活或覆盖他端新增收藏。

## 5. 本地下载与离线播放（`src/core/download/`）

- 使用 `expo-file-system` 将音频文件、封面与 LRC 歌词持久化到应用沙盒目录，并维护 `downloads` 索引表；
- 支持音质偏好（`128k` / `320k` / `flac`，高音质不可用时自动降级）、并发队列控制、进度回调、失败重试、单曲删除与缓存清理；
- 播放解析器优先检查本地已完成文件，存在且文件完整时直接播放本地 URI。

## 6. UI/UX 与 Apple HIG 设计规范（遵循 `dickwu/apple-design-skill`）

- **设计原则**：贯彻 Apple 8 大原则（Purpose, Agency, Responsibility, Familiarity, Flexibility, Simplicity, Craft, Delight）。
- **Design Tokens（`src/theme/tokens.ts`）**：
  - **字体层级**：严格对齐 Apple HIG Type Scale（Large Title 34/41, Title 1 28/34, Title 2 22/28, Title 3 20/25, Headline 17/22 Semibold, Body 17/22, Callout 16/21, Subhead 15/20, Footnote 13/18, Caption 1 12/16, Caption 2 11/13）；保持 `allowFontScaling` 开启，小字不使用 Thin/Light。
  - **语义色板（浅色/深色双模）**：
    - 浅色：`bgGrouped: #F2F2F7`, `bgCell: #FFFFFF`, `label: #000000`, `label2: rgba(60,60,67,0.73)`, `separator: rgba(60,60,67,0.22)`, `accentFill: #D70022`（音乐品牌红，白字对比度 ≥ 4.5:1）, `accentText: #C4001E`。
    - 深色：`bgGrouped: #000000`, `bgCell: #1C1C1E`, `label: #FFFFFF`, `label2: rgba(235,235,245,0.68)`, `separator: rgba(84,84,88,0.65)`, `accentFill: #E0243C`, `accentText: #FF5C72`。
    - 所有文本组合对比度 ≥ 4.5:1，通过自动化测试校验。
  - **间距与圆角**：4 / 8 / 12 / 16 / 20 / 24 / 32 dp；同心圆角 10 / 14 / 22 dp；所有可点击按钮触控热区 ≥ 48×48 dp；全面适配 SafeArea。
  - **Liquid Glass 材质**：悬浮 MiniPlayer 与底部导航栏采用 `expo-blur` 半透明毛玻璃控制层，与下方内容层清晰分离。
- **信息架构（4 Tab + 全局播放器）**：
  1. **发现（Discover）**：Large Title、快捷搜索栏、精选歌单/榜单卡片、数据源健康状态胶囊。
  2. **搜索（Search）**：实时多源聚合搜索、搜索历史、音源筛选胶囊、结果列表（展示主源标签 + 可用备用源数量）、快捷收藏/下载/换源操作。
  3. **音乐库（Library）**：我喜欢的音乐、自建歌单、本地下载、最近播放，支持歌单新建/重命名/管理与离线筛选。
  4. **设置（Settings）**：WebDAV 同步配置（服务器/路径/账号/密码/连接测试/立即同步）、音源优先级与自定义后端 URL、音质与下载存储管理、外观模式切换。
  5. **全局悬浮 MiniPlayer + 全屏播放 Sheet**：进度条、封面/模糊背景、同步滚动 LRC 歌词、当前音源胶囊（点击可手动切换音源）、收藏、下载、播放队列弹窗。

## 7. 工程目录结构

```text
mixwave/
├── app/                     # Expo Router 页面（(tabs)/discover, search, library, settings + player modal）
├── src/
│   ├── core/
│   │   ├── models/          # TrackMeta, UnifiedTrack, SourceBinding, SyncDocument 等核心类型
│   │   ├── sources/         # 多源适配器 (Meting, GoMusicApi, Netease, Bilibili, Custom) + SourceAggregator
│   │   ├── fallback/        # SourceHealthTracker, PlaybackValidator, TrackMatcher, FallbackResolver
│   │   ├── sync/            # WebDavClient, LibraryMerger, SyncManager
│   │   ├── download/        # DownloadManager, LocalFileStore
│   │   ├── lyrics/          # LRC 解析与时间轴查找
│   │   └── player/          # AudioPlayerEngine (封装 expo-av)
│   ├── store/               # Zustand stores (player, library, sources, sync, download, settings)
│   ├── theme/               # Apple HIG tokens, contrast utils, ThemeProvider
│   └── components/          # MiniPlayer, TrackRow, SourceBadge, SourcePickerSheet, GlassCard 等
├── tests/                   # Vitest 单元测试与集成测试
├── DESIGN_PLAN.md
├── package.json
├── tsconfig.json
└── vitest.config.ts
```

## 8. 测试与验收标准

1. `pnpm tsc --noEmit` 通过，零类型错误。
2. `pnpm test` 全部通过，至少覆盖以下核心测试套件：
   - `source-aggregator.test.ts`：并发搜索、单源超时隔离、跨源指纹去重合并；
   - `fallback-resolver.test.ts`：熔断器触发与冷却恢复、链接失效判定（403/非音频/试听截断）、跨源相似度打分与自动换源回写；
   - `webdav-sync.test.ts`：双向合并（新增/删除墓碑/源变更冲突解决）及 Mock WebDAV HTTP 流程（MKCOL/GET/PUT/ETag）；
   - `download-manager.test.ts`：音质降级、下载状态流转、离线优先回退；
   - `lrc-parser.test.ts`：标准/多时间戳 LRC 解析与当前行二分查找；
   - `apple-hig-contrast.test.ts`：浅色/深色语义色板文本对比度 ≥ 4.5:1 自动校验。
