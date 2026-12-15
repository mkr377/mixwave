import Foundation

#if canImport(ActivityKit)
import ActivityKit

public enum MixWaveSharedContainer {
  public static let appGroupId = "group.com.mixwave.app"

  private static var candidateGroupIds: [String] {
    var ids: [String] = []
    if let configured = Bundle.main.object(forInfoDictionaryKey: "MixWaveAppGroupId") as? String,
       !configured.isEmpty {
      ids.append(configured)
    }
    if let bundleId = Bundle.main.bundleIdentifier, !bundleId.isEmpty {
      let widgetSuffix = ".MixWaveLiveActivity"
      let mainBundleId = bundleId.hasSuffix(widgetSuffix)
        ? String(bundleId.dropLast(widgetSuffix.count))
        : bundleId
      if !mainBundleId.isEmpty {
        ids.append("group.\(mainBundleId)")
      }
    }
    ids.append(appGroupId)

    var unique: [String] = []
    for item in ids where !unique.contains(item) {
      unique.append(item)
    }
    return unique
  }

  public static var directoryURL: URL? {
    for groupId in candidateGroupIds {
      if let url = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: groupId) {
        return url
      }
    }
    return nil
  }

  public static func coverFileURL(for fileName: String) -> URL? {
    guard !fileName.isEmpty, let dir = directoryURL else { return nil }
    return dir.appendingPathComponent(fileName)
  }
}

@available(iOS 16.1, *)
public struct MixWaveActivityAttributes: ActivityAttributes {
  public struct ContentState: Codable, Hashable {
    public var title: String
    public var artist: String
    public var isPlaying: Bool
    public var progress: Double
    public var elapsedSeconds: Int
    public var durationSeconds: Int
    public var coverFileName: String
    public var coverThumbData: Data?

    public init(
      title: String,
      artist: String,
      isPlaying: Bool,
      progress: Double,
      elapsedSeconds: Int,
      durationSeconds: Int,
      coverFileName: String = "",
      coverThumbData: Data? = nil
    ) {
      self.title = title
      self.artist = artist
      self.isPlaying = isPlaying
      self.progress = progress
      self.elapsedSeconds = elapsedSeconds
      self.durationSeconds = durationSeconds
      self.coverFileName = coverFileName
      self.coverThumbData = coverThumbData
    }
  }

  public var trackKey: String

  public init(trackKey: String) {
    self.trackKey = trackKey
  }
}
#endif
