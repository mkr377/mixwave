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
  private var coverTask: URLSessionDataTask?
  private var latestPayload: [String: Any] = [:]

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
      self.applyNowPlayingInfo(dict)
      self.updateLiveActivityIfAvailable(dict)

      let coverUrl = (dict["coverUrl"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      if coverUrl != self.cachedCoverUrl {
        self.fetchAndCacheCover(coverUrl)
      }
    }
  }

  @objc(endActivity)
  func endActivity() {
    DispatchQueue.main.async { [weak self] in
      self?.coverTask?.cancel()
      self?.latestPayload = [:]
      MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
      self?.endLiveActivityIfAvailable()
    }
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

  private func fetchAndCacheCover(_ rawUrl: String) {
    coverTask?.cancel()
    cachedCoverUrl = rawUrl
    cachedArtwork = nil
    cachedCoverFileName = ""

    guard !rawUrl.isEmpty, let url = URL(string: rawUrl) else { return }

    var request = URLRequest(url: url, timeoutInterval: 10)
    if let host = url.host?.lowercased() {
      if host.hasSuffix("kuwo.cn") {
        request.setValue("https://www.kuwo.cn/", forHTTPHeaderField: "Referer")
      } else if host.hasSuffix("126.net") || host.hasSuffix("163.com") {
        request.setValue("https://music.163.com/", forHTTPHeaderField: "Referer")
      } else if host.hasSuffix("gtimg.cn") || host.hasSuffix("qq.com") {
        request.setValue("https://y.qq.com/", forHTTPHeaderField: "Referer")
      }
    }

    coverTask = URLSession.shared.dataTask(with: request) { [weak self] data, _, _ in
      guard let self = self, let data = data, let image = UIImage(data: data) else { return }
      let artwork = MPMediaItemArtwork(boundsSize: image.size) { _ in image }
      let savedFileName = self.saveSharedCover(image: image, sourceUrl: rawUrl)

      DispatchQueue.main.async {
        guard self.cachedCoverUrl == rawUrl else { return }
        self.cachedArtwork = artwork
        self.cachedCoverFileName = savedFileName
        if !self.latestPayload.isEmpty {
          self.applyNowPlayingInfo(self.latestPayload)
          self.updateLiveActivityIfAvailable(self.latestPayload)
        }
      }
    }
    coverTask?.resume()
  }

  private func saveSharedCover(image: UIImage, sourceUrl: String) -> String {
    #if canImport(ActivityKit)
    guard let container = MixWaveSharedContainer.directoryURL else { return "" }
    let targetSize = CGSize(width: 160, height: 160)
    let renderer = UIGraphicsImageRenderer(size: targetSize)
    let resized = renderer.image { _ in
      image.draw(in: CGRect(origin: .zero, size: targetSize))
    }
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
        coverFileName: cachedCoverFileName
      )
      let content = ActivityContent(state: state, staleDate: nil)

      if let existing = Activity<MixWaveActivityAttributes>.activities.first {
        Task {
          await existing.update(content)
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
