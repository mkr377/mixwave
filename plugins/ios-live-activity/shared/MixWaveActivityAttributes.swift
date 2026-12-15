import Foundation

#if canImport(ActivityKit)
import ActivityKit

public enum MixWaveSharedContainer {
  public static let appGroupId = "group.com.mixwave.app"

  public static var directoryURL: URL? {
    FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: appGroupId)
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

    public init(
      title: String,
      artist: String,
      isPlaying: Bool,
      progress: Double,
      elapsedSeconds: Int,
      durationSeconds: Int,
      coverFileName: String = ""
    ) {
      self.title = title
      self.artist = artist
      self.isPlaying = isPlaying
      self.progress = progress
      self.elapsedSeconds = elapsedSeconds
      self.durationSeconds = durationSeconds
      self.coverFileName = coverFileName
    }
  }

  public var trackKey: String

  public init(trackKey: String) {
    self.trackKey = trackKey
  }
}
#endif
