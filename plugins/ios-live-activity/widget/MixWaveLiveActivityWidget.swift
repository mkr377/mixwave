import ActivityKit
import SwiftUI
import WidgetKit

@available(iOS 16.2, *)
private struct CoverThumbnailView: View {
  let fileName: String
  let thumbData: Data?
  let size: CGFloat
  let cornerRadius: CGFloat

  private var uiImage: UIImage? {
    if let url = MixWaveSharedContainer.coverFileURL(for: fileName),
       let diskImage = UIImage(contentsOfFile: url.path) {
      return diskImage
    }
    if let data = thumbData, let inlineImage = UIImage(data: data) {
      return inlineImage
    }
    return nil
  }

  var body: some View {
    if let image = uiImage {
      Image(uiImage: image)
        .resizable()
        .scaledToFill()
        .frame(width: size, height: size)
        .clipShape(RoundedRectangle(cornerRadius: cornerRadius, style: .continuous))
    } else {
      ZStack {
        RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
          .fill(Color(red: 0.843, green: 0.0, blue: 0.133).opacity(0.22))
        Image(systemName: "music.note")
          .font(.system(size: size * 0.44, weight: .semibold))
          .foregroundStyle(Color(red: 1.0, green: 0.27, blue: 0.36))
      }
      .frame(width: size, height: size)
    }
  }
}

@available(iOS 16.2, *)
private func formatSeconds(_ total: Int) -> String {
  let safe = max(0, total)
  let mins = safe / 60
  let secs = safe % 60
  return String(format: "%d:%02d", mins, secs)
}

@available(iOS 16.2, *)
private let mixWaveAccent = Color(red: 1.0, green: 0.27, blue: 0.36)

@available(iOS 16.2, *)
struct MixWaveLiveActivityWidget: Widget {
  var body: some WidgetConfiguration {
    ActivityConfiguration(for: MixWaveActivityAttributes.self) { context in
      // Lock Screen / Banner Live Activity
      VStack(spacing: 10) {
        HStack(spacing: 12) {
          CoverThumbnailView(
            fileName: context.state.coverFileName,
            thumbData: context.state.coverThumbData,
            size: 46,
            cornerRadius: 10
          )
          VStack(alignment: .leading, spacing: 3) {
            Text(context.state.title)
              .font(.system(size: 15, weight: .semibold))
              .foregroundStyle(.white)
              .lineLimit(1)
            Text(context.state.artist)
              .font(.system(size: 12, weight: .regular))
              .foregroundStyle(.white.opacity(0.72))
              .lineLimit(1)
          }
          Spacer(minLength: 8)
          Image(systemName: context.state.isPlaying ? "waveform" : "pause.fill")
            .font(.system(size: 15, weight: .semibold))
            .foregroundStyle(context.state.isPlaying ? mixWaveAccent : .white.opacity(0.65))
        }

        VStack(spacing: 4) {
          ProgressView(value: context.state.progress)
            .tint(mixWaveAccent)
          HStack {
            Text(formatSeconds(context.state.elapsedSeconds))
            Spacer()
            Text(formatSeconds(context.state.durationSeconds))
          }
          .font(.system(size: 10, weight: .medium).monospacedDigit())
          .foregroundStyle(.white.opacity(0.6))
        }
      }
      .padding(.horizontal, 16)
      .padding(.vertical, 14)
      .activityBackgroundTint(Color(red: 0.08, green: 0.08, blue: 0.10).opacity(0.92))
      .activitySystemActionForegroundColor(.white)
      .widgetURL(URL(string: "mixwave://player"))
    } dynamicIsland: { context in
      DynamicIsland {
        DynamicIslandExpandedRegion(.leading) {
          CoverThumbnailView(
            fileName: context.state.coverFileName,
            thumbData: context.state.coverThumbData,
            size: 50,
            cornerRadius: 12
          )
          .padding(.leading, 4)
        }

        DynamicIslandExpandedRegion(.center) {
          VStack(alignment: .leading, spacing: 3) {
            Text(context.state.title)
              .font(.system(size: 15, weight: .semibold))
              .foregroundStyle(.white)
              .lineLimit(1)
            Text(context.state.artist)
              .font(.system(size: 12, weight: .regular))
              .foregroundStyle(.white.opacity(0.72))
              .lineLimit(1)
          }
          .frame(maxWidth: .infinity, alignment: .leading)
        }

        DynamicIslandExpandedRegion(.trailing) {
          Image(systemName: context.state.isPlaying ? "waveform" : "pause.fill")
            .font(.system(size: 16, weight: .semibold))
            .foregroundStyle(context.state.isPlaying ? mixWaveAccent : .white.opacity(0.65))
            .padding(.trailing, 6)
        }

        DynamicIslandExpandedRegion(.bottom) {
          VStack(spacing: 4) {
            ProgressView(value: context.state.progress)
              .tint(mixWaveAccent)
            HStack {
              Text(formatSeconds(context.state.elapsedSeconds))
              Spacer()
              Text(context.state.isPlaying ? "正在播放" : "已暂停")
                .foregroundStyle(context.state.isPlaying ? mixWaveAccent : .white.opacity(0.55))
              Spacer()
              Text(formatSeconds(context.state.durationSeconds))
            }
            .font(.system(size: 10, weight: .medium).monospacedDigit())
            .foregroundStyle(.white.opacity(0.62))
          }
          .padding(.horizontal, 6)
          .padding(.top, 4)
        }
      } compactLeading: {
        CoverThumbnailView(
          fileName: context.state.coverFileName,
          thumbData: context.state.coverThumbData,
          size: 22,
          cornerRadius: 6
        )
      } compactTrailing: {
        Image(systemName: context.state.isPlaying ? "waveform" : "pause.fill")
          .font(.system(size: 12, weight: .semibold))
          .foregroundStyle(context.state.isPlaying ? mixWaveAccent : .white.opacity(0.65))
      } minimal: {
        CoverThumbnailView(
          fileName: context.state.coverFileName,
          thumbData: context.state.coverThumbData,
          size: 22,
          cornerRadius: 11
        )
      }
      .widgetURL(URL(string: "mixwave://player"))
      .keylineTint(mixWaveAccent)
    }
  }
}
