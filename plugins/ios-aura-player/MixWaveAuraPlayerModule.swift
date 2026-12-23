import Foundation
import UIKit
#if canImport(React)
import React
#endif

@objc(MixWaveAuraPlayer)
final class MixWaveAuraPlayerModule: RCTEventEmitter {
  private static weak var sharedInstance: MixWaveAuraPlayerModule?
  private var hasListeners = false

  override init() {
    super.init()
    MixWaveAuraPlayerModule.sharedInstance = self
  }

  deinit {
    if MixWaveAuraPlayerModule.sharedInstance === self {
      MixWaveAuraPlayerModule.sharedInstance = nil
    }
  }

  @objc
  override static func requiresMainQueueSetup() -> Bool {
    return true
  }

  override var methodQueue: DispatchQueue! {
    return DispatchQueue.main
  }

  override func supportedEvents() -> [String]! {
    return [
      "onIOSAuraPlayerState",
      "onIOSClassicPlayerDismiss",
    ]
  }

  override func startObserving() {
    MixWaveAuraPlayerModule.sharedInstance = self
    hasListeners = true
  }

  override func stopObserving() {
    hasListeners = false
  }

  static func emitAuraPlayerState(open: Bool, interactive: Bool) {
    DispatchQueue.main.async {
      guard let instance = sharedInstance, instance.hasListeners else { return }
      instance.sendEvent(
        withName: "onIOSAuraPlayerState",
        body: [
          "open": open,
          "interactive": interactive,
        ]
      )
    }
  }

  static func emitClassicPlayerDismiss() {
    DispatchQueue.main.async {
      guard let instance = sharedInstance, instance.hasListeners else { return }
      instance.sendEvent(withName: "onIOSClassicPlayerDismiss", body: [:])
    }
  }

  @objc(configureAuraPlayerHost:)
  func configureAuraPlayerHost(_ config: NSDictionary) {
    MixWaveAuraPlayerModule.sharedInstance = self
    let enabled = (config["enabled"] as? Bool) ?? false
    let hasTrack = (config["hasTrack"] as? Bool) ?? false
    let isDark = (config["isDark"] as? Bool) ?? true
    let isCapsule = (config["isCapsule"] as? Bool) ?? true
    let modalBlocked = (config["modalBlocked"] as? Bool) ?? false
    let miniRadiusPt = CGFloat((config["miniRadiusDp"] as? NSNumber)?.doubleValue ?? 27.0)
    let miniCoverRadiusPt = CGFloat((config["miniCoverRadiusDp"] as? NSNumber)?.doubleValue ?? 16.0)
    let fullCoverRadiusPt = CGFloat((config["fullCoverRadiusDp"] as? NSNumber)?.doubleValue ?? 22.0)
    let miniOffsetYPt = CGFloat((config["miniOffsetYDp"] as? NSNumber)?.doubleValue ?? 0.0)
    let immediateOffset = (config["immediateOffset"] as? Bool) ?? false

    MixWaveAuraPlayerAnimator.shared.configure(
      enabled: enabled,
      hasTrack: hasTrack,
      isDark: isDark,
      isCapsule: isCapsule,
      modalBlocked: modalBlocked,
      miniRadiusPt: miniRadiusPt,
      miniCoverRadiusPt: miniCoverRadiusPt,
      fullCoverRadiusPt: fullCoverRadiusPt,
      miniOffsetYPt: miniOffsetYPt,
      immediateOffset: immediateOffset
    )
  }

  @objc(setAuraPlayerExpanded:animated:)
  func setAuraPlayerExpanded(_ expanded: Bool, animated: Bool) {
    MixWaveAuraPlayerModule.sharedInstance = self
    MixWaveAuraPlayerAnimator.shared.setExpanded(expanded, animated: animated)
  }

  @objc(configureClassicPlayerPull:modalBlocked:)
  func configureClassicPlayerPull(_ enabled: Bool, modalBlocked: Bool) {
    MixWaveAuraPlayerModule.sharedInstance = self
    MixWaveClassicPullAnimator.shared.configure(enabled: enabled, modalBlocked: modalBlocked)
  }
}
