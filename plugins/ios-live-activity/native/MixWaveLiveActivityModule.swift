import AVFoundation
import Foundation
import MediaPlayer
import UIKit
#if canImport(React)
import React
#endif

#if canImport(ActivityKit)
import ActivityKit
#endif

@objc(MixWaveLiveActivity)
class MixWaveLiveActivityModule: RCTEventEmitter {
  private var hasListeners = false
  private var remoteCommandsRegistered = false
  private var cachedCoverUrl: String = ""
  private var cachedArtwork: MPMediaItemArtwork?
  private var cachedCoverFileName: String = ""
  private var cachedCoverThumbData: Data?
  private var coverTask: URLSessionDataTask?
  private var coverRequestGeneration: UInt64 = 0
  private var lastFailedCoverUrl: String = ""
  private var lastFailedCoverAt: TimeInterval = 0
  private var latestPayload: [String: Any] = [:]

  private static let coverRetryCooldownSec: TimeInterval = 5.0
  private static let maxInlineThumbBytes: Int = 1800

  override init() {
    super.init()
    DispatchQueue.main.async { [weak self] in
      self?.registerRemoteCommands()
    }
  }

  deinit {
    coverTask?.cancel()
  }

  @objc
  override static func requiresMainQueueSetup() -> Bool {
    return false
  }

  override func supportedEvents() -> [String]! {
    return ["onRemoteCommand"]
  }

  override func startObserving() {
    hasListeners = true
  }

  override func stopObserving() {
    hasListeners = false
  }

  private func emitRemoteCommand(_ command: String, extra: [String: Any] = [:]) {
    guard hasListeners else { return }
    var body: [String: Any] = ["command": command]
    for (k, v) in extra {
      body[k] = v
    }
    sendEvent(withName: "onRemoteCommand", body: body)
  }

  private func activatePlaybackAudioSession() {
    let session = AVAudioSession.sharedInstance()
    do {
      try session.setCategory(.playback, mode: .default, options: [])
      try session.setActive(true)
    } catch {
      // Ignore if already configured by expo-av.
    }
    UIApplication.shared.beginReceivingRemoteControlEvents()
  }

  private func registerRemoteCommands() {
    guard !remoteCommandsRegistered else { return }
    remoteCommandsRegistered = true
    activatePlaybackAudioSession()
    let center = MPRemoteCommandCenter.shared()

    center.playCommand.isEnabled = true
    center.playCommand.addTarget { [weak self] _ in
      self?.emitRemoteCommand("play")
      return .success
    }

    center.pauseCommand.isEnabled = true
    center.pauseCommand.addTarget { [weak self] _ in
      self?.emitRemoteCommand("pause")
      return .success
    }

    center.togglePlayPauseCommand.isEnabled = true
    center.togglePlayPauseCommand.addTarget { [weak self] _ in
      self?.emitRemoteCommand("togglePlayPause")
      return .success
    }

    center.nextTrackCommand.isEnabled = true
    center.nextTrackCommand.addTarget { [weak self] _ in
      self?.emitRemoteCommand("next")
      return .success
    }

    center.previousTrackCommand.isEnabled = true
    center.previousTrackCommand.addTarget { [weak self] _ in
      self?.emitRemoteCommand("previous")
      return .success
    }

    center.changePlaybackPositionCommand.isEnabled = true
    center.changePlaybackPositionCommand.addTarget { [weak self] event in
      guard let posEvent = event as? MPChangePlaybackPositionCommandEvent else {
        return .commandFailed
      }
      self?.emitRemoteCommand("seek", extra: ["positionSec": posEvent.positionTime])
      return .success
    }
  }

  @objc(updateNowPlaying:)
  func updateNowPlaying(_ payload: NSDictionary) {
    let dict = payload as? [String: Any] ?? [:]
    DispatchQueue.main.async { [weak self] in
      guard let self = self else { return }
      self.registerRemoteCommands()
      self.activatePlaybackAudioSession()
      self.latestPayload = dict

      let coverUrl = (dict["coverUrl"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      let shouldFetchCover = self.shouldFetchCover(for: coverUrl)
      if shouldFetchCover {
        self.fetchAndCacheCover(coverUrl)
      }

      self.applyNowPlayingInfo(dict)
      self.updateLiveActivityIfAvailable(dict)
    }
  }

  @objc(endActivity)
  func endActivity() {
    DispatchQueue.main.async { [weak self] in
      self?.coverTask?.cancel()
      self?.coverRequestGeneration &+= 1
      self?.latestPayload = [:]
      self?.cachedCoverUrl = ""
      self?.cachedArtwork = nil
      self?.cachedCoverFileName = ""
      self?.cachedCoverThumbData = nil
      MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
      self?.endLiveActivityIfAvailable()
    }
  }

  private func shouldFetchCover(for rawUrl: String) -> Bool {
    if rawUrl.isEmpty {
      return !cachedCoverUrl.isEmpty || cachedArtwork != nil || cachedCoverThumbData != nil
    }
    if rawUrl != cachedCoverUrl {
      return true
    }
    if cachedArtwork != nil || cachedCoverThumbData != nil {
      return false
    }
    if rawUrl == lastFailedCoverUrl {
      let elapsed = Date().timeIntervalSince1970 - lastFailedCoverAt
      return elapsed >= Self.coverRetryCooldownSec
    }
    return false
  }

  private func applyNowPlayingInfo(_ dict: [String: Any]) {
    let title = dict["title"] as? String ?? "MixWave"
    let artist = dict["artist"] as? String ?? ""
    let album = dict["album"] as? String ?? ""
    let isPlaying = dict["isPlaying"] as? Bool ?? false
    let positionSec = (dict["positionSec"] as? NSNumber)?.doubleValue ?? 0
    let durationSec = (dict["durationSec"] as? NSNumber)?.doubleValue ?? 0

    var info: [String: Any] = [
      MPMediaItemPropertyTitle: title,
      MPMediaItemPropertyArtist: artist,
      MPNowPlayingInfoPropertyElapsedPlaybackTime: positionSec,
      MPNowPlayingInfoPropertyPlaybackRate: isPlaying ? 1.0 : 0.0,
    ]
    if !album.isEmpty {
      info[MPMediaItemPropertyAlbumTitle] = album
    }
    if durationSec > 0 {
      info[MPMediaItemPropertyPlaybackDuration] = durationSec
    }
    if let artwork = cachedArtwork {
      info[MPMediaItemPropertyArtwork] = artwork
    }

    let center = MPNowPlayingInfoCenter.default()
    center.nowPlayingInfo = info
    center.playbackState = isPlaying ? .playing : .paused
  }

  private func normalizeCoverUrl(_ rawUrl: String) -> String {
    var trimmed = rawUrl.trimmingCharacters(in: .whitespacesAndNewlines)
    if trimmed.hasPrefix("//") {
      trimmed = "https:" + trimmed
    }
    if let regex = try? NSRegularExpression(
      pattern: "^https?://([^/]+)\\.kwcdn\\.kuwo\\.cn(/.*)$",
      options: [.caseInsensitive]
    ) {
      let range = NSRange(trimmed.startIndex..<trimmed.endIndex, in: trimmed)
      if let match = regex.firstMatch(in: trimmed, options: [], range: range),
         let subRange = Range(match.range(at: 1), in: trimmed),
         let pathRange = Range(match.range(at: 2), in: trimmed) {
        return "https://\(trimmed[subRange]).kuwo.cn\(trimmed[pathRange])"
      }
    }
    return trimmed
  }

  private func buildCandidateUrls(_ rawUrl: String) -> [URL] {
    let normalized = normalizeCoverUrl(rawUrl)
    var strings: [String] = [normalized]
    if normalized.lowercased().hasPrefix("http://") {
      strings.append("https://" + String(normalized.dropFirst(7)))
    } else if normalized.lowercased().hasPrefix("https://") {
      strings.append("http://" + String(normalized.dropFirst(8)))
    }

    var urls: [URL] = []
    for item in strings {
      if let direct = URL(string: item) {
        if !urls.contains(direct) { urls.append(direct) }
      } else if let encoded = item.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed),
                let parsed = URL(string: encoded),
                !urls.contains(parsed) {
        urls.append(parsed)
      }
    }
    return urls
  }

  private func makeCoverRequest(url: URL) -> URLRequest {
    var request = URLRequest(url: url, timeoutInterval: 10)
    request.setValue(
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
      forHTTPHeaderField: "User-Agent"
    )
    request.setValue("image/png,image/jpeg,image/webp,image/*;q=0.8,*/*;q=0.5", forHTTPHeaderField: "Accept")
    if let host = url.host?.lowercased() {
      if host.hasSuffix("kuwo.cn") {
        request.setValue("https://www.kuwo.cn/", forHTTPHeaderField: "Referer")
      } else if host.hasSuffix("126.net") || host.hasSuffix("163.com") {
        request.setValue("https://music.163.com/", forHTTPHeaderField: "Referer")
      } else if host.hasSuffix("gtimg.cn") || host.hasSuffix("qq.com") {
        request.setValue("https://y.qq.com/", forHTTPHeaderField: "Referer")
      } else if host.hasSuffix("kugou.com") {
        request.setValue("https://www.kugou.com/", forHTTPHeaderField: "Referer")
      } else if host.hasSuffix("migu.cn") {
        request.setValue("https://music.migu.cn/", forHTTPHeaderField: "Referer")
      }
    }
    return request
  }

  private func fetchAndCacheCover(_ rawUrl: String) {
    coverTask?.cancel()
    coverRequestGeneration &+= 1
    let generation = coverRequestGeneration

    if rawUrl != cachedCoverUrl {
      cachedCoverUrl = rawUrl
      cachedArtwork = nil
      cachedCoverFileName = ""
      cachedCoverThumbData = nil
    }

    guard !rawUrl.isEmpty else { return }

    // Support local file:// and data:image URIs directly.
    if rawUrl.hasPrefix("file://"), let fileUrl = URL(string: rawUrl) {
      DispatchQueue.global(qos: .userInitiated).async { [weak self] in
        guard let self = self else { return }
        if let image = UIImage(contentsOfFile: fileUrl.path) {
          self.finishCoverImage(image, rawUrl: rawUrl, generation: generation)
        } else {
          self.markCoverLoadFailed(rawUrl: rawUrl, generation: generation)
        }
      }
      return
    }

    if rawUrl.hasPrefix("data:image"), let commaIdx = rawUrl.firstIndex(of: ",") {
      let base64 = String(rawUrl[rawUrl.index(after: commaIdx)...])
      if let data = Data(base64Encoded: base64), let image = UIImage(data: data) {
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
          self?.finishCoverImage(image, rawUrl: rawUrl, generation: generation)
        }
        return
      }
    }

    let candidates = buildCandidateUrls(rawUrl)
    guard !candidates.isEmpty else {
      markCoverLoadFailed(rawUrl: rawUrl, generation: generation)
      return
    }

    downloadCoverCandidate(candidates: candidates, index: 0, rawUrl: rawUrl, generation: generation)
  }

  private func downloadCoverCandidate(
    candidates: [URL],
    index: Int,
    rawUrl: String,
    generation: UInt64
  ) {
    guard index < candidates.count else {
      markCoverLoadFailed(rawUrl: rawUrl, generation: generation)
      return
    }

    let request = makeCoverRequest(url: candidates[index])
    let task = URLSession.shared.dataTask(with: request) { [weak self] data, response, _ in
      guard let self = self else { return }
      let statusCode = (response as? HTTPURLResponse)?.statusCode ?? 200
      if (200...299).contains(statusCode), let data = data, let image = UIImage(data: data) {
        self.finishCoverImage(image, rawUrl: rawUrl, generation: generation)
        return
      }
      DispatchQueue.main.async {
        guard self.coverRequestGeneration == generation, self.cachedCoverUrl == rawUrl else { return }
        self.downloadCoverCandidate(
          candidates: candidates,
          index: index + 1,
          rawUrl: rawUrl,
          generation: generation
        )
      }
    }
    coverTask = task
    task.resume()
  }

  private func finishCoverImage(_ image: UIImage, rawUrl: String, generation: UInt64) {
    let artworkImage = renderSquareImage(image, side: 512)
    let artwork = MPMediaItemArtwork(boundsSize: artworkImage.size) { _ in artworkImage }
    let savedFileName = saveSharedCover(image: artworkImage, sourceUrl: rawUrl)
    let inlineThumb = makeInlineLiveCoverData(image: artworkImage)

    DispatchQueue.main.async { [weak self] in
      guard let self = self else { return }
      guard self.coverRequestGeneration == generation, self.cachedCoverUrl == rawUrl else { return }
      self.cachedArtwork = artwork
      self.cachedCoverFileName = savedFileName
      self.cachedCoverThumbData = inlineThumb
      self.lastFailedCoverUrl = ""
      self.lastFailedCoverAt = 0
      if !self.latestPayload.isEmpty {
        self.applyNowPlayingInfo(self.latestPayload)
        self.updateLiveActivityIfAvailable(self.latestPayload)
      }
    }
  }

  private func markCoverLoadFailed(rawUrl: String, generation: UInt64) {
    DispatchQueue.main.async { [weak self] in
      guard let self = self else { return }
      guard self.coverRequestGeneration == generation, self.cachedCoverUrl == rawUrl else { return }
      self.lastFailedCoverUrl = rawUrl
      self.lastFailedCoverAt = Date().timeIntervalSince1970
    }
  }

  private func renderSquareImage(_ image: UIImage, side: CGFloat) -> UIImage {
    let format = UIGraphicsImageRendererFormat()
    format.scale = 1.0
    format.opaque = true
    let targetSize = CGSize(width: side, height: side)
    let renderer = UIGraphicsImageRenderer(size: targetSize, format: format)
    return renderer.image { _ in
      let srcSize = image.size
      guard srcSize.width > 0, srcSize.height > 0 else {
        image.draw(in: CGRect(origin: .zero, size: targetSize))
        return
      }
      let scale = max(side / srcSize.width, side / srcSize.height)
      let drawW = srcSize.width * scale
      let drawH = srcSize.height * scale
      let origin = CGPoint(x: (side - drawW) / 2.0, y: (side - drawH) / 2.0)
      image.draw(in: CGRect(origin: origin, size: CGSize(width: drawW, height: drawH)))
    }
  }

  private func makeInlineLiveCoverData(image: UIImage) -> Data? {
    let candidateSizes: [CGFloat] = [56, 44, 36]
    let qualities: [CGFloat] = [0.42, 0.30, 0.20]
    for side in candidateSizes {
      let scaled = renderSquareImage(image, side: side)
      for quality in qualities {
        if let data = scaled.jpegData(compressionQuality: quality),
           data.count <= Self.maxInlineThumbBytes {
          return data
        }
      }
    }
    return nil
  }

  private func saveSharedCover(image: UIImage, sourceUrl: String) -> String {
    #if canImport(ActivityKit)
    guard let container = MixWaveSharedContainer.directoryURL else { return "" }
    let resized = renderSquareImage(image, side: 160)
    guard let jpegData = resized.jpegData(compressionQuality: 0.78) else { return "" }
    let fileName = "live_cover_\(abs(sourceUrl.hashValue)).jpg"
    let fileURL = container.appendingPathComponent(fileName)
    do {
      // Remove stale cover files so the App Group container stays tidy.
      if let files = try? FileManager.default.contentsOfDirectory(at: container, includingPropertiesForKeys: nil) {
        for item in files where item.lastPathComponent.hasPrefix("live_cover_") && item.lastPathComponent != fileName {
          try? FileManager.default.removeItem(at: item)
        }
      }
      try jpegData.write(to: fileURL, options: .atomic)
      return fileName
    } catch {
      return ""
    }
    #else
    return ""
    #endif
  }

  private func updateLiveActivityIfAvailable(_ dict: [String: Any]) {
    #if canImport(ActivityKit)
    if #available(iOS 16.2, *) {
      guard ActivityAuthorizationInfo().areActivitiesEnabled else { return }

      let trackKey = dict["trackKey"] as? String ?? "mixwave"
      let title = dict["title"] as? String ?? "MixWave"
      let artist = dict["artist"] as? String ?? ""
      let isPlaying = dict["isPlaying"] as? Bool ?? false
      let elapsed = max(0, (dict["positionSec"] as? NSNumber)?.intValue ?? 0)
      let duration = max(0, (dict["durationSec"] as? NSNumber)?.intValue ?? 0)
      let progress = duration > 0 ? min(1.0, max(0.0, Double(elapsed) / Double(duration))) : 0.0

      let state = MixWaveActivityAttributes.ContentState(
        title: title,
        artist: artist,
        isPlaying: isPlaying,
        progress: progress,
        elapsedSeconds: elapsed,
        durationSeconds: duration,
        coverFileName: cachedCoverFileName,
        coverThumbData: cachedCoverThumbData
      )
      let content = ActivityContent(state: state, staleDate: nil)

      let activities = Activity<MixWaveActivityAttributes>.activities
      if let existing = activities.first {
        Task {
          await existing.update(content)
          if activities.count > 1 {
            for extra in activities.dropFirst() {
              await extra.end(nil, dismissalPolicy: .immediate)
            }
          }
        }
      } else {
        let attributes = MixWaveActivityAttributes(trackKey: trackKey)
        do {
          _ = try Activity.request(attributes: attributes, content: content, pushType: nil)
        } catch {
          // Live Activity may fail if app is backgrounded without an existing activity; Now Playing still works.
        }
      }
    }
    #endif
  }

  private func endLiveActivityIfAvailable() {
    #if canImport(ActivityKit)
    if #available(iOS 16.2, *) {
      for activity in Activity<MixWaveActivityAttributes>.activities {
        Task {
          await activity.end(nil, dismissalPolicy: .immediate)
        }
      }
    }
    #endif
  }
}
