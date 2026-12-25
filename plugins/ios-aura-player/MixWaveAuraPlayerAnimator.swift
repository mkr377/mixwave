import CoreText
import Foundation
import QuartzCore
import UIKit

/// Native iOS 120Hz UI-thread morph engine porting MixWave's Android AuraPlayer
/// architecture faithfully to UIKit / Core Animation:
///
/// - Single unified outer surface (`mixwave-aura-surface`) clipped by a live
///   `CAShapeLayer` mask and stroked by a 1px highlight `CAShapeLayer` border
///   inside `CATransaction.setDisableActions(true)` for zero implicit-animation lag.
/// - Shared elements (artwork with continuous corner + shadow morph, dual-state
///   centered/mini title & artist with CoreText ink-edge alignment, and play button)
///   interpolate at 60/120Hz via `CADisplayLink` 2-substep spring physics
///   (`dampingRatio = 0.88`, `stiffness = 300/320`).
/// - Interactive `UIPanGestureRecognizer` attached to `mixwave-aura-host` handles
///   both full-screen pull-down dismiss and mini-player pull-up expand while
///   preserving taps, horizontal track swipe, seek bar drag, and scrolled lyrics.
final class MixWaveAuraPlayerAnimator: NSObject, UIGestureRecognizerDelegate {
  static let shared = MixWaveAuraPlayerAnimator()

  private enum ID {
    static let host = "mixwave-aura-host"
    static let scrim = "mixwave-aura-scrim"
    static let scrimGate = "mixwave-aura-scrim-gate"
    static let shadow = "mixwave-aura-shadow"
    static let surface = "mixwave-aura-surface"
    static let surfaceBlur = "mixwave-aura-surface-blur"
    static let fullBg = "mixwave-aura-full-bg"
    static let fullBgGate = "mixwave-aura-full-bg-gate"
    static let fullContent = "mixwave-aura-full-content"
    static let fullContentGate = "mixwave-aura-full-content-gate"
    static let fullChrome = "mixwave-aura-full-chrome"
    static let miniLayer = "mixwave-aura-mini-layer"
    static let miniLayerGate = "mixwave-aura-mini-layer-gate"
    static let sharedLayerGate = "mixwave-aura-shared-layer-gate"
    static let miniSurface = "mixwave-aura-mini-surface"
    static let miniCover = "mixwave-aura-mini-cover"
    static let miniCoverVisual = "mixwave-aura-mini-cover-visual"
    static let miniVinylRotator = "mixwave-aura-mini-vinyl-rotator"
    static let miniMeta = "mixwave-aura-mini-meta"
    static let miniTitle = "mixwave-aura-mini-title"
    static let miniArtist = "mixwave-aura-mini-artist"
    static let miniPlay = "mixwave-aura-mini-play"
    static let miniPlayHit = "mixwave-aura-mini-play-hit"
    static let fullCover = "mixwave-aura-full-cover"
    static let fullMeta = "mixwave-aura-full-meta"
    static let fullTitle = "mixwave-aura-full-title"
    static let fullArtist = "mixwave-aura-full-artist"
    static let fullPlay = "mixwave-aura-full-play"
    static let header = "mixwave-aura-header"
    static let outerScroll = "mixwave-aura-outer-scroll"
    static let lyricsScroll = "mixwave-aura-lyrics-scroll"
    static let progressBar = "mixwave-aura-progress-bar"
    static let sharedLayer = "mixwave-aura-shared-layer"
    static let sharedCover = "mixwave-aura-shared-cover"
    static let sharedCoverClip = "mixwave-aura-shared-cover-clip"
    static let sharedTitle = "mixwave-aura-shared-title"
    static let sharedArtist = "mixwave-aura-shared-artist"
    static let sharedMiniCapsule = "mixwave-aura-shared-mini-capsule"
    static let sharedMiniTitle = "mixwave-aura-shared-mini-title"
    static let sharedMiniArtist = "mixwave-aura-shared-mini-artist"
    static let sharedPlay = "mixwave-aura-shared-play"
    static let sharedPlayBg = "mixwave-aura-shared-play-bg"
    static let sharedPlayIconFull = "mixwave-aura-shared-play-icon-full"
    static let sharedPlayIconMini = "mixwave-aura-shared-play-icon-mini"
  }

  private enum DragMode {
    case none
    case collapse
    case expand
  }

  private final class WeakViewBox {
    weak var view: UIView?
    init(_ view: UIView) {
      self.view = view
    }
  }

  private static let dampingRatio: CGFloat = 0.88
  private static let openStiffness: CGFloat = 300.0
  private static let settleStiffness: CGFloat = 320.0
  private static let restDisplacement: CGFloat = 0.0008
  private static let restVelocity: CGFloat = 0.005
  private static let chromeRevealStart: CGFloat = 0.12
  private static let fullBgFadeEnd: CGFloat = 0.36
  private static let miniBlurPrewarmStart: CGFloat = 0.48
  private static let miniContentFadeEnd: CGFloat = 0.14

  private static let dismissMaxDistancePt: CGFloat = 112.0
  private static let dismissHeightRatio: CGFloat = 0.16
  private static let dismissMinFlingPt: CGFloat = 16.0
  private static let dismissFlingVelocityPtPerSec: CGFloat = 1000.0

  private var viewCache: [String: WeakViewBox] = [:]

  private var enabled: Bool = false
  private var hasTrack: Bool = false
  private var isDark: Bool = true
  private var isCapsule: Bool = true
  private var modalBlocked: Bool = false
  private var miniRadiusPt: CGFloat = 27.0
  private var miniCoverRadiusPt: CGFloat = 16.0
  private var fullCoverRadiusPt: CGFloat = 22.0
  private var miniOffsetYPt: CGFloat = 0.0

  private var expansion: CGFloat = 0.0
  private var springTarget: CGFloat = 0.0
  private var springVelocity: CGFloat = 0.0
  private var springStiffness: CGFloat = openStiffness
  private var springDisplayLink: CADisplayLink?
  private var lastSpringTimestamp: CFTimeInterval = 0

  private var lastNotifiedOpen: Bool?
  private var lastNotifiedInteractive: Bool?
  private var vinylNeedsZeroOnSettle: Bool = false

  // MiniPlayer tab <-> detail vertical offset animation
  private var hasAppliedMiniOffsetOnce: Bool = false
  private var lastAppliedMiniOffsetPt: CGFloat = 0.0
  private var currentMiniOffsetPt: CGFloat = 0.0
  private var isApplyingMiniOffsetTransform: Bool = false
  private var offsetAnimDisplayLink: CADisplayLink?
  private var offsetAnimStartPt: CGFloat = 0.0
  private var offsetAnimTargetPt: CGFloat = 0.0
  private var offsetAnimStartTime: CFTimeInterval = 0
  private let offsetAnimDuration: CFTimeInterval = 0.21

  // Surface mask, highlight border, native even-odd shadow & native UIVisualEffectView glass
  private let surfaceMaskLayer = CAShapeLayer()
  private let surfaceBorderLayer: CAShapeLayer = {
    let layer = CAShapeLayer()
    layer.fillColor = nil
    layer.zPosition = 9999
    return layer
  }()
  private let nativeShadowHostLayer = CALayer()
  private let nativeShadowAmbientLayer = CALayer()
  private let nativeShadowKeyLayer = CALayer()
  private let nativeShadowEvenOddMask: CAShapeLayer = {
    let layer = CAShapeLayer()
    layer.fillRule = .evenOdd
    return layer
  }()
  private let nativeBlurContainer: UIView = {
    let view = UIView()
    view.isUserInteractionEnabled = false
    view.clipsToBounds = true
    return view
  }()
  private let nativeBlurEffectView: UIVisualEffectView = {
    let view = UIVisualEffectView(effect: nil)
    view.isUserInteractionEnabled = false
    return view
  }()
  private var nativeBlurAnimator: UIViewPropertyAnimator?
  private var nativeBlurNeedsRebuild: Bool = true
  private var blurPostAttachRebuildScheduled: Bool = false
  private var lastNativeBlurDark: Bool?
  private static let classicBlurFraction: CGFloat = 0.42
  private var textMaskLayers: [String: CAShapeLayer] = [:]

  // Gesture & layout observers
  private weak var gestureHostView: UIView?
  private var panGesture: UIPanGestureRecognizer?
  private weak var observedMiniSurface: UIView?
  private weak var observedMiniWrapper: UIView?
  private weak var observedMiniLayer: UIView?
  private var miniLayoutObservations: [NSKeyValueObservation] = []
  private var layoutCoalesceScheduled: Bool = false
  private weak var observedSurfaceLayer: CALayer?
  private var surfaceMaskObservation: NSKeyValueObservation?
  private var expectedSurfaceMaskActive: Bool = false
  private var isUpdatingSurfaceMask: Bool = false
  private var deferredSyncScheduled: Bool = false

  private var dragMode: DragMode = .none
  private var dragStartE: CGFloat = 0.0
  private var dragAnchorY: CGFloat = 0.0
  private var swipeRangePt: CGFloat = 500.0
  private var gestureStartedInHeader: Bool = false

  // Cached measured anchors (in surface local pt coordinates)
  private var anchorsCaptured: Bool = false
  private var screenRect: CGRect = .zero
  private var miniSurfaceRect: CGRect = .zero
  private var miniCoverRect: CGRect = .zero
  private var miniMetaRect: CGRect = .zero
  private var miniTitleRect: CGRect = .zero
  private var miniArtistRect: CGRect = .zero
  private var miniPlayRect: CGRect = .zero
  private var fullCoverRect: CGRect = .zero
  private var fullMetaRect: CGRect = .zero
  private var fullTitleRect: CGRect = .zero
  private var fullArtistRect: CGRect = .zero
  private var fullPlayRect: CGRect = .zero
  private var fullTitleInkOffsetPt: CGFloat = 0.0
  private var fullArtistInkOffsetPt: CGFloat = 0.0

  // Retry while React mounts initial views
  private var retryCount: Int = 0
  private var retryScheduled: Bool = false
  private var pendingOpenRequest: Bool?

  private override init() {
    super.init()
    MWMarkObjectOwnedByAnimator(surfaceBorderLayer)
    MWMarkObjectOwnedByAnimator(nativeShadowHostLayer)
    MWMarkObjectOwnedByAnimator(nativeBlurContainer)
    nativeShadowHostLayer.mask = nativeShadowEvenOddMask
    nativeShadowHostLayer.addSublayer(nativeShadowKeyLayer)
    nativeShadowHostLayer.addSublayer(nativeShadowAmbientLayer)
    nativeBlurContainer.addSubview(nativeBlurEffectView)
    NotificationCenter.default.addObserver(
      self,
      selector: #selector(handleAppDidBecomeActive),
      name: UIApplication.didBecomeActiveNotification,
      object: nil
    )
  }

  func configure(
    enabled: Bool,
    hasTrack: Bool,
    isDark: Bool,
    isCapsule: Bool,
    modalBlocked: Bool,
    miniRadiusPt: CGFloat,
    miniCoverRadiusPt: CGFloat,
    fullCoverRadiusPt: CGFloat,
    miniOffsetYPt: CGFloat,
    immediateOffset: Bool
  ) {
    runOnMain {
      let styleChanged =
        self.isCapsule != isCapsule ||
        abs(self.miniRadiusPt - miniRadiusPt) > 0.25 ||
        abs(self.miniCoverRadiusPt - miniCoverRadiusPt) > 0.25
      let enabledChanged = self.enabled != enabled
      let trackChanged = self.hasTrack != hasTrack

      self.enabled = enabled
      self.hasTrack = hasTrack
      self.isDark = isDark
      self.isCapsule = isCapsule
      self.modalBlocked = modalBlocked
      self.miniRadiusPt = miniRadiusPt
      self.miniCoverRadiusPt = miniCoverRadiusPt
      self.fullCoverRadiusPt = fullCoverRadiusPt
      self.miniOffsetYPt = miniOffsetYPt

      if !enabled || !hasTrack {
        self.stopSpring()
        self.stopOffsetAnimation()
        self.detachMiniSurfaceObservers()
        self.detachSurfaceMaskObserver()
        self.detachPanGesture()
        self.expectedSurfaceMaskActive = false
        self.surfaceBorderLayer.removeFromSuperlayer()
        self.nativeShadowHostLayer.removeFromSuperlayer()
        self.nativeBlurAnimator?.stopAnimation(true)
        self.nativeBlurAnimator = nil
        self.nativeBlurEffectView.effect = nil
        self.nativeBlurNeedsRebuild = true
        self.blurPostAttachRebuildScheduled = false
        self.nativeBlurContainer.removeFromSuperview()
        self.lastNativeBlurDark = nil
        for box in self.viewCache.values {
          MWRestoreMutatedView(box.view)
        }
        self.dragMode = .none
        self.expansion = 0.0
        self.springTarget = 0.0
        self.springVelocity = 0.0
        self.anchorsCaptured = false
        self.viewCache.removeAll()
        self.pendingOpenRequest = nil
        self.lastNotifiedOpen = nil
        self.lastNotifiedInteractive = nil
        self.hasAppliedMiniOffsetOnce = false
        self.lastAppliedMiniOffsetPt = 0.0
        self.currentMiniOffsetPt = 0.0
        self.retryCount = 0
        self.retryScheduled = false
        self.deferredSyncScheduled = false
        self.layoutCoalesceScheduled = false
        return
      }

      if enabledChanged || trackChanged || styleChanged {
        self.anchorsCaptured = false
        self.viewCache.removeAll()
        self.detachMiniSurfaceObservers()
        self.detachSurfaceMaskObserver()
      } else {
        self.pruneStaleViewCache()
      }

      guard let surface = self.findView(ID.surface), surface.bounds.width > 0, surface.bounds.height > 0 else {
        if self.findView(ID.miniLayer) != nil {
          self.syncMiniLayerOffset(
            targetPt: miniOffsetYPt,
            immediate: immediateOffset || !self.hasAppliedMiniOffsetOnce
          )
        }
        self.scheduleRetrySync()
        return
      }

      self.attachPanGestureIfNeeded()
      self.attachMiniSurfaceObserversIfNeeded()
      self.attachSurfaceMaskObserverIfNeeded(surface: surface)
      self.syncMiniLayerOffset(
        targetPt: miniOffsetYPt,
        immediate: immediateOffset || !self.hasAppliedMiniOffsetOnce
      )
      if self.springDisplayLink == nil && self.dragMode == .none {
        // Snap any stale intermediate state to its nearest settled endpoint so anchors are never stuck hidden.
        self.expansion = self.expansion >= 0.5 ? 1.0 : 0.0
        self.springTarget = self.expansion
        self.springVelocity = 0.0
        if self.expansion <= 0.001 {
          self.anchorsCaptured = false
        }
        self.applyMorphFrame(rawE: self.expansion, isSettled: true)
      }

      // Always run a deferred pass on the next runloop turn so views mounted by Fabric
      // right after JS useLayoutEffect (e.g. prewarmed fullBg/fullContent/sharedLayer) are caught immediately.
      self.scheduleDeferredPostMountSync(forceResetCache: styleChanged || enabledChanged)
      if styleChanged {
        self.scheduleStyleFollowUpSync()
      }

      if !self.areCorePrewarmedViewsReady() {
        self.scheduleRetrySync()
      } else {
        self.retryCount = 0
      }

      if let pending = self.pendingOpenRequest {
        self.pendingOpenRequest = nil
        self.setExpandedInternal(pending, animated: true)
      }
    }
  }

  func setExpanded(_ expanded: Bool, animated: Bool) {
    runOnMain {
      guard self.enabled, self.hasTrack else { return }
      guard let surface = self.findView(ID.surface), surface.bounds.width > 0 else {
        self.pendingOpenRequest = expanded
        self.scheduleRetrySync()
        return
      }
      self.setExpandedInternal(expanded, animated: animated)
    }
  }

  private func setExpandedInternal(_ expanded: Bool, animated: Bool) {
    dragMode = .none
    if expanded && animated && !isReadyForAnimatedExpand() {
      pendingOpenRequest = true
      scheduleRetrySync()
      return
    }
    captureAnchors()
    let target: CGFloat = expanded ? 1.0 : 0.0
    if !animated {
      stopSpring()
      expansion = target
      springTarget = target
      springVelocity = 0.0
      applyMorphFrame(rawE: target, isSettled: true)
      notifyJsState(open: expanded, interactive: false)
      return
    }
    notifyJsState(open: expanded, interactive: true)
    startSpring(target: target, stiffness: Self.openStiffness, initialVelocity: 0.0)
  }

  private func areCorePrewarmedViewsReady() -> Bool {
    return findView(ID.miniSurface) != nil &&
      findView(ID.fullBg) != nil &&
      findView(ID.fullContent) != nil &&
      findView(ID.sharedLayer) != nil
  }

  private func isReadyForAnimatedExpand() -> Bool {
    guard let fullContent = findView(ID.fullContent), fullContent.bounds.width > 2.0,
          let sharedLayer = findView(ID.sharedLayer), sharedLayer.bounds.width > 2.0,
          let sharedCover = findView(ID.sharedCover), sharedCover.bounds.width > 2.0 else {
      return false
    }
    return true
  }

  private func scheduleDeferredPostMountSync(forceResetCache: Bool) {
    guard !deferredSyncScheduled else { return }
    deferredSyncScheduled = true
    DispatchQueue.main.async { [weak self] in
      guard let self = self else { return }
      self.deferredSyncScheduled = false
      guard self.enabled, self.hasTrack else { return }
      if forceResetCache {
        self.viewCache.removeAll()
      } else {
        self.pruneStaleViewCache()
      }
      self.anchorsCaptured = false
      if let surface = self.findView(ID.surface), surface.bounds.width > 0 {
        self.attachPanGestureIfNeeded()
        self.attachMiniSurfaceObserversIfNeeded()
        self.attachSurfaceMaskObserverIfNeeded(surface: surface)
        if self.springDisplayLink == nil && self.dragMode == .none {
          self.expansion = self.expansion >= 0.5 ? 1.0 : 0.0
          self.applyMorphFrame(rawE: self.expansion, isSettled: true)
        }
      }
      if !self.areCorePrewarmedViewsReady() {
        self.scheduleRetrySync()
      }
    }
  }

  private func scheduleStyleFollowUpSync() {
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.04) { [weak self] in
      guard let self = self, self.enabled, self.hasTrack else { return }
      self.viewCache.removeAll()
      self.anchorsCaptured = false
      if let surface = self.findView(ID.surface), surface.bounds.width > 0 {
        self.attachMiniSurfaceObserversIfNeeded()
        self.attachSurfaceMaskObserverIfNeeded(surface: surface)
        if self.springDisplayLink == nil && self.dragMode == .none {
          self.expansion = self.expansion >= 0.5 ? 1.0 : 0.0
          self.applyMorphFrame(rawE: self.expansion, isSettled: true)
        }
      }
    }
  }

  // MARK: - Gesture Handling

  private func attachPanGestureIfNeeded() {
    guard let host = findView(ID.host) else { return }
    if gestureHostView === host, let existing = panGesture, existing.view === host {
      return
    }
    detachPanGesture()
    let pan = UIPanGestureRecognizer(target: self, action: #selector(handlePanGesture(_:)))
    pan.delegate = self
    pan.maximumNumberOfTouches = 1
    pan.cancelsTouchesInView = true
    pan.delaysTouchesBegan = false
    pan.delaysTouchesEnded = false
    MWMarkObjectOwnedByAnimator(pan)
    MWMarkViewMutated(host, .gesture)
    host.addGestureRecognizer(pan)
    gestureHostView = host
    panGesture = pan
  }

  private func detachPanGesture() {
    if let pan = panGesture, let host = gestureHostView {
      host.removeGestureRecognizer(pan)
    }
    panGesture = nil
    gestureHostView = nil
  }

  func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
    guard gestureRecognizer === panGesture, enabled, hasTrack, !modalBlocked else {
      return false
    }
    guard let pan = gestureRecognizer as? UIPanGestureRecognizer,
          let host = gestureHostView,
          let surface = findView(ID.surface),
          surface.bounds.width > 0, surface.bounds.height > 0 else {
      return false
    }

    let locationInWindow = pan.location(in: host.window)
    let velocity = pan.velocity(in: host)
    let translation = pan.translation(in: host)
    let useTranslation = hypot(translation.x, translation.y) >= 1.5
    let dx = useTranslation ? translation.x : velocity.x
    let dy = useTranslation ? translation.y : velocity.y

    if expansion > 0.5 {
      // Expanded: pull down to collapse
      guard dy > 0, dy > abs(dx) * 1.1 else { return false }

      if let progressBar = findView(ID.progressBar),
         isPointInWindow(locationInWindow, inside: progressBar, pad: 16.0) {
        return false
      }

      let inHeader: Bool
      if let header = findView(ID.header),
         isPointInWindow(locationInWindow, inside: header, pad: 12.0) {
        inHeader = true
      } else {
        inHeader = false
      }
      gestureStartedInHeader = inHeader

      if !inHeader {
        if let outerWrap = findView(ID.outerScroll),
           let outerScroll = MWReactInnerScrollViewForView(outerWrap),
           scrollOffsetY(outerScroll) > 4.0 {
          return false
        }
        if let lyricsWrap = findView(ID.lyricsScroll),
           let lyricsScroll = MWReactInnerScrollViewForView(lyricsWrap),
           scrollOffsetY(lyricsScroll) > 4.0,
           isPointInWindow(locationInWindow, inside: lyricsWrap, pad: 0.0) {
          return false
        }
      }
      return true
    } else {
      // Collapsed: pull up from miniSurface (excluding play hit area and horizontal swipe)
      guard dy < 0, -dy > abs(dx) * 1.1 else { return false }
      guard let miniSurface = findView(ID.miniSurface),
            isPointInWindow(locationInWindow, inside: miniSurface, pad: 8.0) else {
        return false
      }
      if let playHit = findView(ID.miniPlayHit),
         isPointInWindow(locationInWindow, inside: playHit, pad: 8.0) {
        return false
      }
      gestureStartedInHeader = false
      return true
    }
  }

  func gestureRecognizer(
    _ gestureRecognizer: UIGestureRecognizer,
    shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer
  ) -> Bool {
    guard gestureRecognizer === panGesture, enabled, hasTrack, !modalBlocked else {
      return false
    }
    // Always allow simultaneous recognition with RN's root touch handler so pan isn't blocked on touch-down.
    if MWReactIsTouchHandlerGesture(otherGestureRecognizer) {
      return true
    }
    guard expansion > 0.5,
          let pan = gestureRecognizer as? UIPanGestureRecognizer,
          let host = gestureHostView else {
      // While collapsed, do NOT run simultaneously with MiniPlayer horizontal swipe.
      return false
    }
    let locationInWindow = pan.location(in: host.window)
    let inHeader: Bool
    if let header = findView(ID.header),
       isPointInWindow(locationInWindow, inside: header, pad: 12.0) {
      inHeader = true
    } else {
      inHeader = false
    }
    if let outerWrap = findView(ID.outerScroll),
       let outerScroll = MWReactInnerScrollViewForView(outerWrap),
       otherGestureRecognizer === outerScroll.panGestureRecognizer {
      return inHeader || scrollOffsetY(outerScroll) <= 4.0
    }
    if let lyricsWrap = findView(ID.lyricsScroll),
       let lyricsScroll = MWReactInnerScrollViewForView(lyricsWrap),
       otherGestureRecognizer === lyricsScroll.panGestureRecognizer {
      return inHeader || scrollOffsetY(lyricsScroll) <= 4.0
    }
    if let scrollView = otherGestureRecognizer.view as? UIScrollView,
       otherGestureRecognizer === scrollView.panGestureRecognizer,
       scrollView.isDescendant(of: host) {
      return inHeader || scrollOffsetY(scrollView) <= 4.0
    }
    return false
  }

  @objc private func handlePanGesture(_ pan: UIPanGestureRecognizer) {
    guard enabled, hasTrack, let host = gestureHostView else { return }
    let locationY = pan.location(in: host).y

    switch pan.state {
    case .began:
      stopSpring()
      captureAnchors()
      dragStartE = expansion
      dragAnchorY = locationY
      dragMode = expansion > 0.5 ? .collapse : .expand

      // Cancel any simultaneously active ScrollView bounce and RN touch handler so pull is 100% locked to finger.
      if dragMode == .collapse {
        cancelScrollBounceIfTop(findView(ID.outerScroll))
        cancelScrollBounceIfTop(findView(ID.lyricsScroll))
      }
      cancelAncestorTouchHandlers(from: host)

      notifyJsState(open: true, interactive: true)
      applyMorphFrame(rawE: expansion, isSettled: false)

    case .changed:
      guard dragMode != .none else { return }
      let deltaY = locationY - dragAnchorY
      let range = max(120.0, swipeRangePt)
      let nextE = clamp(dragStartE - deltaY / range, min: 0.0, max: 1.0)
      expansion = nextE
      applyMorphFrame(rawE: nextE, isSettled: false)

    case .ended, .cancelled, .failed:
      guard dragMode != .none else { return }
      let mode = dragMode
      dragMode = .none
      let vyPtPerSec = pan.velocity(in: host).y
      let range = max(120.0, swipeRangePt)
      let velocityE = -vyPtPerSec / range
      let screenH = max(480.0, screenRect.height)

      let target: CGFloat
      if mode == .collapse {
        let pulledDownPt = (1.0 - expansion) * range
        let distanceThreshold = min(Self.dismissMaxDistancePt, screenH * Self.dismissHeightRatio)
        let shouldDismiss =
          pulledDownPt >= distanceThreshold ||
          (pulledDownPt >= Self.dismissMinFlingPt && vyPtPerSec >= Self.dismissFlingVelocityPtPerSec)
        target = shouldDismiss ? 0.0 : 1.0
      } else {
        let pulledUpPt = expansion * range
        let shouldExpand =
          pulledUpPt >= 44.0 ||
          (pulledUpPt >= 14.0 && -vyPtPerSec >= 650.0)
        target = shouldExpand ? 1.0 : 0.0
      }

      notifyJsState(open: target >= 0.5, interactive: true)
      startSpring(target: target, stiffness: Self.settleStiffness, initialVelocity: velocityE)

    default:
      break
    }
  }

  private func cancelScrollBounceIfTop(_ container: UIView?) {
    guard let container = container,
          let sv = MWReactInnerScrollViewForView(container) else { return }
    if scrollOffsetY(sv) <= 6.0 {
      sv.panGestureRecognizer.isEnabled = false
      sv.panGestureRecognizer.isEnabled = true
      let topOffset = -sv.adjustedContentInset.top
      if sv.contentOffset.y < topOffset {
        sv.setContentOffset(CGPoint(x: sv.contentOffset.x, y: topOffset), animated: false)
      }
    }
  }

  private func cancelAncestorTouchHandlers(from view: UIView?) {
    var cursor = view
    while let current = cursor {
      if let recognizers = current.gestureRecognizers {
        for gr in recognizers where MWReactIsTouchHandlerGesture(gr) {
          MWCancelAndResetTouchHandlerGesture(gr)
        }
      }
      cursor = current.superview
    }
  }

  private func scrollOffsetY(_ sv: UIScrollView) -> CGFloat {
    return sv.contentOffset.y + sv.adjustedContentInset.top
  }

  // MARK: - 120Hz Physics Spring

  private func startSpring(target: CGFloat, stiffness: CGFloat, initialVelocity: CGFloat) {
    springTarget = target
    springStiffness = stiffness
    springVelocity = initialVelocity
    lastSpringTimestamp = 0

    if springDisplayLink == nil {
      let link = CADisplayLink(target: self, selector: #selector(handleSpringFrame(_:)))
      if #available(iOS 15.0, *) {
        link.preferredFrameRateRange = CAFrameRateRange(minimum: 80, maximum: 120, preferred: 120)
      }
      link.add(to: .main, forMode: .common)
      springDisplayLink = link
    }
  }

  private func stopSpring() {
    springDisplayLink?.invalidate()
    springDisplayLink = nil
    lastSpringTimestamp = 0
  }

  @objc private func handleSpringFrame(_ link: CADisplayLink) {
    let dt: CGFloat
    if lastSpringTimestamp == 0 {
      dt = 1.0 / 60.0
    } else {
      dt = clamp(CGFloat(link.timestamp - lastSpringTimestamp), min: 0.001, max: 0.032)
    }
    lastSpringTimestamp = link.timestamp

    let subSteps = 2
    let subDt = dt / CGFloat(subSteps)
    let damping = 2.0 * Self.dampingRatio * sqrt(springStiffness)
    var x = expansion
    var v = springVelocity
    let target = springTarget

    for _ in 0..<subSteps {
      let accel = -springStiffness * (x - target) - damping * v
      v += accel * subDt
      x += v * subDt
    }

    expansion = x
    springVelocity = v

    let settled = abs(x - target) < Self.restDisplacement && abs(v) < Self.restVelocity
    if settled {
      expansion = target
      springVelocity = 0.0
      stopSpring()
      applyMorphFrame(rawE: expansion, isSettled: true)
      notifyJsState(open: target >= 0.5, interactive: false)
    } else {
      applyMorphFrame(rawE: expansion, isSettled: false)
    }
  }

  // MARK: - MiniLayer Tab <-> Detail Offset Animation

  private func applyMiniLayerOffsetTransform(_ miniLayer: UIView, offsetPt: CGFloat) {
    let targetTransform: CGAffineTransform = abs(offsetPt) > 0.05
      ? CGAffineTransform(translationX: 0, y: offsetPt)
      : .identity
    MWMarkViewMutated(miniLayer, .transform)
    isApplyingMiniOffsetTransform = true
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    miniLayer.transform = targetTransform
    CATransaction.commit()
    isApplyingMiniOffsetTransform = false
  }

  /// Synchronously restores `miniLayer.transform` if React Native Fabric reset it during
  /// a style/layout commit (e.g. Card <-> Capsule height change when anchored on Detail).
  @discardableResult
  private func ensureMiniLayerOffsetTransform() -> Bool {
    guard hasAppliedMiniOffsetOnce,
          offsetAnimDisplayLink == nil,
          let miniLayer = findView(ID.miniLayer) else {
      return false
    }
    let expectedPt = currentMiniOffsetPt
    if abs(miniLayer.transform.ty - expectedPt) <= 0.25 {
      return false
    }
    applyMiniLayerOffsetTransform(miniLayer, offsetPt: expectedPt)
    return true
  }

  private func syncMiniLayerOffset(targetPt: CGFloat, immediate: Bool) {
    guard let miniLayer = findView(ID.miniLayer) else { return }
    let targetChanged = !hasAppliedMiniOffsetOnce || abs(lastAppliedMiniOffsetPt - targetPt) > 0.25
    let transformDrifted = abs(miniLayer.transform.ty - targetPt) > 0.25
    if !transformDrifted && !targetChanged {
      return
    }
    hasAppliedMiniOffsetOnce = true
    lastAppliedMiniOffsetPt = targetPt
    anchorsCaptured = false

    stopOffsetAnimation()

    // If the target offset did not actually change and only `miniLayer.transform` drifted
    // (e.g. Fabric reset transform during Card <-> Capsule layout), snap back synchronously
    // instead of running a CADisplayLink animation so the MiniPlayer never flashes on the TabBar.
    if immediate || !targetChanged || expansion > 0.05 {
      currentMiniOffsetPt = targetPt
      applyMiniLayerOffsetTransform(miniLayer, offsetPt: targetPt)
      if expansion <= 0.05 && springDisplayLink == nil && dragMode == .none {
        anchorsCaptured = false
        applyMorphFrame(rawE: expansion, isSettled: true)
      }
      return
    }

    offsetAnimStartPt = currentMiniOffsetPt
    offsetAnimTargetPt = targetPt
    offsetAnimStartTime = CACurrentMediaTime()

    let link = CADisplayLink(target: self, selector: #selector(handleOffsetAnimFrame(_:)))
    if #available(iOS 15.0, *) {
      link.preferredFrameRateRange = CAFrameRateRange(minimum: 80, maximum: 120, preferred: 120)
    }
    link.add(to: .main, forMode: .common)
    offsetAnimDisplayLink = link
  }

  private func stopOffsetAnimation() {
    offsetAnimDisplayLink?.invalidate()
    offsetAnimDisplayLink = nil
  }

  @objc private func handleOffsetAnimFrame(_ link: CADisplayLink) {
    let elapsed = CACurrentMediaTime() - offsetAnimStartTime
    let rawT = min(1.0, max(0.0, elapsed / offsetAnimDuration))
    let easedT = Self.cubicBezierY(t: CGFloat(rawT), p1x: 0.22, p1y: 1.0, p2x: 0.36, p2y: 1.0)
    let curPt = lerp(offsetAnimStartPt, offsetAnimTargetPt, easedT)
    currentMiniOffsetPt = curPt

    if let miniLayer = findView(ID.miniLayer) {
      applyMiniLayerOffsetTransform(miniLayer, offsetPt: curPt)
    }
    if expansion <= 0.001 && springDisplayLink == nil && dragMode == .none {
      anchorsCaptured = false
      applyMorphFrame(rawE: 0.0, isSettled: true)
    }

    if rawT >= 1.0 {
      stopOffsetAnimation()
      currentMiniOffsetPt = offsetAnimTargetPt
      anchorsCaptured = false
      if expansion <= 0.001 && springDisplayLink == nil && dragMode == .none {
        applyMorphFrame(rawE: 0.0, isSettled: true)
      }
    }
  }

  // MARK: - MiniSurface Layout Observation

  private func attachMiniSurfaceObserversIfNeeded() {
    guard let miniSurface = findView(ID.miniSurface) else { return }
    let miniWrapper = miniSurface.superview
    let miniLayer = findView(ID.miniLayer)
    if observedMiniSurface === miniSurface &&
       observedMiniWrapper === miniWrapper &&
       observedMiniLayer === miniLayer &&
       !miniLayoutObservations.isEmpty {
      return
    }
    detachMiniSurfaceObservers()
    observedMiniSurface = miniSurface
    observedMiniWrapper = miniWrapper
    observedMiniLayer = miniLayer

    let scheduleSync: () -> Void = { [weak self] in
      self?.scheduleCoalescedLayoutSync()
    }
    let targets = [miniSurface, miniWrapper, miniLayer].compactMap { $0 }
    var seen = Set<ObjectIdentifier>()
    for target in targets {
      let key = ObjectIdentifier(target)
      if seen.contains(key) { continue }
      seen.insert(key)
      miniLayoutObservations.append(
        target.observe(\.bounds, options: [.old, .new]) { _, change in
          if change.oldValue != change.newValue {
            scheduleSync()
          }
        }
      )
      miniLayoutObservations.append(
        target.observe(\.center, options: [.old, .new]) { _, change in
          if change.oldValue != change.newValue {
            scheduleSync()
          }
        }
      )
    }
    if let miniLayer = miniLayer {
      miniLayoutObservations.append(
        miniLayer.observe(\.transform, options: [.new]) { [weak self, weak miniLayer] _, _ in
          guard let self = self, let miniLayer = miniLayer else { return }
          guard self.enabled, self.hasTrack, !self.isApplyingMiniOffsetTransform,
                self.hasAppliedMiniOffsetOnce, self.offsetAnimDisplayLink == nil else {
            return
          }
          if abs(miniLayer.transform.ty - self.currentMiniOffsetPt) > 0.25 {
            self.applyMiniLayerOffsetTransform(miniLayer, offsetPt: self.currentMiniOffsetPt)
            scheduleSync()
          }
        }
      )
    }
  }

  /// Coalesces KVO bounds/center notifications to the end of the current Fabric mounting
  /// transaction so parent (`miniLayer`) and child (`miniSurface`) frames are both settled
  /// before measuring `miniSurfaceRect` (prevents 10pt offset double-outline on Capsule <-> Card).
  private func scheduleCoalescedLayoutSync() {
    guard !layoutCoalesceScheduled else { return }
    layoutCoalesceScheduled = true
    DispatchQueue.main.async { [weak self] in
      guard let self = self else { return }
      self.layoutCoalesceScheduled = false
      guard self.enabled, self.hasTrack else { return }
      self.anchorsCaptured = false
      if self.springDisplayLink == nil && self.dragMode == .none && self.expansion <= 0.001 {
        self.applyMorphFrame(rawE: 0.0, isSettled: true)
      }
    }
  }

  private func detachMiniSurfaceObservers() {
    for obs in miniLayoutObservations {
      obs.invalidate()
    }
    miniLayoutObservations.removeAll()
    observedMiniSurface = nil
    observedMiniWrapper = nil
    observedMiniLayer = nil
  }

  private func attachSurfaceMaskObserverIfNeeded(surface: UIView) {
    let layer = surface.layer
    if observedSurfaceLayer === layer && surfaceMaskObservation != nil { return }
    detachSurfaceMaskObserver()
    observedSurfaceLayer = layer
    surfaceMaskObservation = layer.observe(\.mask, options: [.new]) { [weak self, weak surface, weak layer] _, _ in
      guard let self = self, let surface = surface, let layer = layer else { return }
      guard surface.window != nil, self.enabled, self.hasTrack, self.expectedSurfaceMaskActive, !self.isUpdatingSurfaceMask else {
        return
      }
      if layer.mask !== self.surfaceMaskLayer {
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        self.isUpdatingSurfaceMask = true
        layer.mask = self.surfaceMaskLayer
        self.isUpdatingSurfaceMask = false
        CATransaction.commit()
      }
    }
  }

  private func detachSurfaceMaskObserver() {
    surfaceMaskObservation?.invalidate()
    surfaceMaskObservation = nil
    observedSurfaceLayer = nil
  }

  // MARK: - Anchor Measurement

  private func captureAnchors() {
    guard let surface = findView(ID.surface),
          surface.bounds.width > 0, surface.bounds.height > 0 else { return }

    screenRect = surface.bounds

    if let measured = measureInSurface(findView(ID.miniSurface), surface: surface) {
      miniSurfaceRect = measured
    } else {
      let h: CGFloat = isCapsule ? 54.0 : 64.0
      miniSurfaceRect = CGRect(
        x: 16.0,
        y: screenRect.height - h - 88.0,
        width: max(120.0, screenRect.width - 32.0),
        height: h
      )
    }

    if var measured = measureInSurface(findView(ID.miniCover), surface: surface) {
      if isCapsule {
        // Inset from 48pt vinyl wrapper to 32pt inner circular artwork core.
        let inset = max(0.0, (measured.width - 32.0) * 0.5)
        measured = measured.insetBy(dx: inset, dy: inset)
      }
      miniCoverRect = measured
    } else {
      let size: CGFloat = isCapsule ? 32.0 : 44.0
      miniCoverRect = CGRect(
        x: miniSurfaceRect.minX + (isCapsule ? 11.0 : 16.0),
        y: miniSurfaceRect.midY - size * 0.5,
        width: size,
        height: size
      )
    }

    if let measured = measureInSurface(findView(ID.miniMeta), surface: surface) {
      miniMetaRect = measured
    } else {
      miniMetaRect = CGRect(
        x: miniCoverRect.maxX + 14.0,
        y: miniSurfaceRect.minY + 8.0,
        width: max(80.0, miniSurfaceRect.width - 130.0),
        height: max(24.0, miniSurfaceRect.height - 16.0)
      )
    }

    miniTitleRect = measureInSurface(findView(ID.miniTitle), surface: surface) ?? miniMetaRect
    miniArtistRect = measureInSurface(findView(ID.miniArtist), surface: surface) ?? CGRect(
      x: miniMetaRect.minX,
      y: miniMetaRect.midY,
      width: miniMetaRect.width,
      height: max(14.0, miniMetaRect.height * 0.5)
    )

    if let measured = measureInSurface(findView(ID.miniPlay), surface: surface) {
      miniPlayRect = measured
    } else {
      let size: CGFloat = 44.0
      miniPlayRect = CGRect(
        x: miniSurfaceRect.maxX - 52.0,
        y: miniSurfaceRect.midY - size * 0.5,
        width: size,
        height: size
      )
    }

    // Subtract any transient fullContent vertical translation so reopening mid-collapse stays exact.
    let fullContentTy = findView(ID.fullContent)?.transform.ty ?? 0.0

    if let measured = measureInSurface(findView(ID.fullCover), surface: surface, subtractY: fullContentTy) {
      fullCoverRect = measured
    } else {
      let size = min(screenRect.width - 88.0, 300.0)
      fullCoverRect = CGRect(
        x: (screenRect.width - size) * 0.5,
        y: 120.0,
        width: size,
        height: size
      )
    }

    if let measured = measureInSurface(findView(ID.fullMeta), surface: surface, subtractY: fullContentTy) {
      fullMetaRect = measured
    } else {
      fullMetaRect = CGRect(
        x: 32.0,
        y: fullCoverRect.maxY + 24.0,
        width: screenRect.width - 64.0,
        height: 54.0
      )
    }

    let fullTitleView = findView(ID.fullTitle)
    if let measured = measureInSurface(fullTitleView, surface: surface, subtractY: fullContentTy) {
      fullTitleRect = measured
      fullTitleInkOffsetPt = getFirstTextLineLeft(in: fullTitleView)
    } else {
      fullTitleRect = CGRect(x: fullMetaRect.minX, y: fullMetaRect.minY, width: fullMetaRect.width, height: 28.0)
      fullTitleInkOffsetPt = 0.0
    }

    let fullArtistView = findView(ID.fullArtist)
    if let measured = measureInSurface(fullArtistView, surface: surface, subtractY: fullContentTy) {
      fullArtistRect = measured
      fullArtistInkOffsetPt = getFirstTextLineLeft(in: fullArtistView)
    } else {
      fullArtistRect = CGRect(x: fullMetaRect.minX, y: fullTitleRect.maxY + 4.0, width: fullMetaRect.width, height: 20.0)
      fullArtistInkOffsetPt = 0.0
    }

    if let measured = measureInSurface(findView(ID.fullPlay), surface: surface, subtractY: fullContentTy) {
      fullPlayRect = measured
    } else {
      let size: CGFloat = 64.0
      fullPlayRect = CGRect(
        x: (screenRect.width - size) * 0.5,
        y: fullMetaRect.maxY + 96.0,
        width: size,
        height: size
      )
    }

    swipeRangePt = max(120.0, miniSurfaceRect.minY)
    anchorsCaptured = miniSurfaceRect.width > 2.0 && fullCoverRect.width > 2.0
  }

  private func measureInSurface(_ view: UIView?, surface: UIView, subtractY: CGFloat = 0.0) -> CGRect? {
    guard let view = view, view.window != nil, view.bounds.width > 0, view.bounds.height > 0 else {
      return nil
    }
    var rect = view.convert(view.bounds, to: surface)
    rect.origin.y -= subtractY
    guard rect.width > 2.0, rect.height > 2.0 else { return nil }
    return rect
  }

  // MARK: - Core Frame Rendering

  private func applyMorphFrame(rawE: CGFloat, isSettled: Bool) {
    guard let surface = findView(ID.surface),
          surface.bounds.width > 0, surface.bounds.height > 0 else { return }

    if ensureMiniLayerOffsetTransform() {
      anchorsCaptured = false
    }

    if !anchorsCaptured {
      captureAnchors()
    }

    let e = clamp(rawE, min: 0.0, max: 1.0)
    let settledCollapsed = isSettled && e <= 0.001
    let settledExpanded = isSettled && e >= 0.999
    let morphing = !settledCollapsed && !settledExpanded

    attachPanGestureIfNeeded()
    attachMiniSurfaceObserversIfNeeded()
    attachSurfaceMaskObserverIfNeeded(surface: surface)

    let scrim = findView(ID.scrim)
    let scrimGate = findView(ID.scrimGate)
    let shadowView = findView(ID.shadow)
    let surfaceBlur = findView(ID.surfaceBlur)
    let fullBg = findView(ID.fullBg)
    let fullBgGate = findView(ID.fullBgGate)
    let fullContent = findView(ID.fullContent)
    let fullContentGate = findView(ID.fullContentGate)
    let fullChrome = findView(ID.fullChrome)
    let miniLayer = findView(ID.miniLayer)
    let miniLayerGate = findView(ID.miniLayerGate)
    let sharedLayer = findView(ID.sharedLayer)
    let sharedLayerGate = findView(ID.sharedLayerGate)
    let sharedCover = findView(ID.sharedCover)
    let sharedCoverClip = findView(ID.sharedCoverClip)
    let sharedTitle = findView(ID.sharedTitle)
    let sharedArtist = findView(ID.sharedArtist)
    let sharedMiniCapsule = findView(ID.sharedMiniCapsule)
    let sharedMiniTitle = findView(ID.sharedMiniTitle)
    let sharedMiniArtist = findView(ID.sharedMiniArtist)
    let sharedPlay = findView(ID.sharedPlay)
    let sharedPlayBg = findView(ID.sharedPlayBg)
    let sharedPlayIconFull = findView(ID.sharedPlayIconFull)
    let sharedPlayIconMini = findView(ID.sharedPlayIconMini)

    let fullCoverAnchor = findView(ID.fullCover)
    let fullMetaAnchor = findView(ID.fullMeta)
    let fullPlayAnchor = findView(ID.fullPlay)
    let miniCoverAnchor = findView(ID.miniCoverVisual) ?? findView(ID.miniCover)
    let miniMetaAnchor = findView(ID.miniMeta)
    let miniPlayAnchor = findView(ID.miniPlay)

    let scale = surface.window?.screen.scale ?? UIScreen.main.scale
    let screenCornerPt = resolveScreenCornerPt(surface: surface)

    CATransaction.begin()
    CATransaction.setDisableActions(true)

    // Keep JS settled-visibility gate wrappers aligned synchronously on frame 0 so
    // transitions start with zero 1-frame blank gap while JS catches up.
    scrimGate?.alpha = settledCollapsed ? 0.0 : 1.0
    fullBgGate?.alpha = settledCollapsed ? 0.0 : 1.0
    fullContentGate?.alpha = settledCollapsed ? 0.0 : 1.0
    miniLayerGate?.alpha = settledExpanded ? 0.0 : 1.0
    sharedLayerGate?.alpha = morphing ? 1.0 : 0.0

    // 1. Background scrim (drives backgroundColor alpha directly so initial transparent mount never flashes)
    if let scrim = scrim {
      MWMarkViewMutated(scrim, [.hidden, .alpha, .bgColor])
      if settledCollapsed {
        scrim.isHidden = true
        scrim.alpha = 1.0
        scrim.backgroundColor = .clear
      } else {
        scrim.isHidden = false
        scrim.alpha = 1.0
        scrim.backgroundColor = UIColor(white: 0.0, alpha: clamp(e * 0.44, min: 0.0, max: 0.44))
      }
    }

    // 2. Single unified outer boundary (CAShapeLayer mask + 1px highlight border + pixel-matched native shadow & blur)
    MWMarkViewMutated(surface, [.mask, .sublayer])
    if surfaceBorderLayer.superlayer !== surface.layer {
      surface.layer.addSublayer(surfaceBorderLayer)
    }

    let activeBoundaryRect: CGRect?
    let activeBoundaryRadius: CGFloat
    let activeShadowAlpha: CGFloat

    if settledCollapsed {
      if miniSurfaceRect.width > 2.0 && miniSurfaceRect.height > 2.0 {
        expectedSurfaceMaskActive = true
        applySurfaceBoundary(
          surface: surface,
          rect: miniSurfaceRect,
          radius: miniRadiusPt,
          borderAlpha: 1.0,
          scale: scale
        )
        activeBoundaryRect = miniSurfaceRect
        activeBoundaryRadius = miniRadiusPt
        activeShadowAlpha = 1.0
      } else {
        expectedSurfaceMaskActive = false
        isUpdatingSurfaceMask = true
        surface.layer.mask = nil
        isUpdatingSurfaceMask = false
        surfaceBorderLayer.isHidden = true
        activeBoundaryRect = nil
        activeBoundaryRadius = miniRadiusPt
        activeShadowAlpha = 0.0
        DispatchQueue.main.async { [weak self] in
          guard let self = self, self.enabled, self.hasTrack,
                self.expansion <= 0.001, self.springDisplayLink == nil, self.dragMode == .none else { return }
          self.anchorsCaptured = false
          self.applyMorphFrame(rawE: 0.0, isSettled: true)
        }
      }
    } else if settledExpanded {
      expectedSurfaceMaskActive = false
      isUpdatingSurfaceMask = true
      surface.layer.mask = nil
      isUpdatingSurfaceMask = false
      surfaceBorderLayer.isHidden = true
      activeBoundaryRect = nil
      activeBoundaryRadius = screenCornerPt
      activeShadowAlpha = 0.0
    } else {
      let curLeft = lerp(miniSurfaceRect.minX, screenRect.minX, e)
      let curTop = lerp(miniSurfaceRect.minY, screenRect.minY, e)
      let curRight = lerp(miniSurfaceRect.maxX, screenRect.maxX, e)
      let curBottom = lerp(miniSurfaceRect.maxY, screenRect.maxY, e)
      let curRect = CGRect(
        x: curLeft,
        y: curTop,
        width: max(2.0, curRight - curLeft),
        height: max(2.0, curBottom - curTop)
      )
      let curRadius = lerp(miniRadiusPt, screenCornerPt, e)
      let borderFade = clamp(1.0 - e, min: 0.0, max: 1.0)
      expectedSurfaceMaskActive = true
      applySurfaceBoundary(
        surface: surface,
        rect: curRect,
        radius: curRadius,
        borderAlpha: borderFade,
        scale: scale
      )
      activeBoundaryRect = curRect
      activeBoundaryRadius = curRadius
      activeShadowAlpha = 1.0 - smoothstep(0.0, 0.36, e)
    }

    if let shadowView = shadowView {
      applyNativeShadow(
        shadowView: shadowView,
        surface: surface,
        rect: activeBoundaryRect,
        radius: activeBoundaryRadius,
        alpha: activeShadowAlpha
      )
    }

    // 3. Native UIVisualEffectView frosted glass (positioned outside surfaceMaskLayer so iOS blur never breaks)
    //    + full-screen blurred artwork backdrop
    let showSurfaceBlur =
      activeBoundaryRect != nil &&
      (settledCollapsed || (morphing && e <= Self.miniBlurPrewarmStart))
    if let surfaceBlur = surfaceBlur {
      applyNativeBlur(
        surfaceBlur: surfaceBlur,
        surface: surface,
        rect: showSurfaceBlur ? activeBoundaryRect : nil,
        radius: activeBoundaryRadius
      )
    }
    let fullBgAlpha: CGFloat
    if settledCollapsed {
      fullBgAlpha = 0.0
    } else if settledExpanded {
      fullBgAlpha = 1.0
    } else {
      fullBgAlpha = smoothstep(0.0, Self.fullBgFadeEnd, e)
    }
    if let fullBg = fullBg {
      MWMarkViewMutated(fullBg, [.hidden, .alpha])
      if settledCollapsed || fullBgAlpha <= 0.005 {
        fullBg.isHidden = true
        fullBg.alpha = 1.0
      } else {
        fullBg.isHidden = false
        fullBg.alpha = fullBgAlpha
      }
    }

    // 4. Full player content container
    let chromeAlpha = clamp((e - Self.chromeRevealStart) / (1.0 - Self.chromeRevealStart), min: 0.0, max: 1.0)
    if let fullContent = fullContent {
      MWMarkViewMutated(fullContent, [.hidden, .alpha, .transform])
      if settledCollapsed {
        fullContent.isHidden = true
        fullContent.alpha = 1.0
        fullContent.transform = .identity
      } else {
        fullContent.isHidden = false
        fullContent.alpha = settledExpanded ? 1.0 : chromeAlpha
        let followY: CGFloat = settledExpanded ? 0.0 : (1.0 - e) * 28.0
        fullContent.transform = followY > 0.05 ? CGAffineTransform(translationX: 0, y: followY) : .identity
      }
    }
    if let fullChrome = fullChrome, fullChrome !== fullContent {
      MWMarkViewMutated(fullChrome, .alpha)
      fullChrome.alpha = settledExpanded ? 1.0 : chromeAlpha
    }

    // 5. Borderless MiniPlayer content layer
    let miniContentAlpha: CGFloat
    if settledCollapsed {
      miniContentAlpha = 1.0
    } else if settledExpanded {
      miniContentAlpha = 0.0
    } else {
      miniContentAlpha = 1.0 - smoothstep(0.0, Self.miniContentFadeEnd, e)
    }
    if let miniLayer = miniLayer {
      MWMarkViewMutated(miniLayer, [.hidden, .alpha])
      if miniContentAlpha <= 0.005 {
        miniLayer.isHidden = true
        miniLayer.alpha = 1.0
      } else {
        miniLayer.isHidden = false
        miniLayer.alpha = miniContentAlpha
      }
    }

    // 6. Anchor handoff + shared element live interpolation
    if isCapsule && !settledCollapsed {
      vinylNeedsZeroOnSettle = true
      if let vinylRotator = findView(ID.miniVinylRotator) {
        vinylRotator.transform = .identity
      }
    }
    if morphing, let sharedLayer = sharedLayer {
      MWMarkViewMutated(sharedLayer, [.hidden, .alpha])
      sharedLayer.isHidden = false
      sharedLayer.alpha = 1.0

      // Use `isHidden = true` while keeping `alpha = 1.0` so Fabric `invalidateLayer`
      // can never flash hidden anchors AND recycled views never inherit `alpha = 0`.
      for anchor in [fullCoverAnchor, fullMetaAnchor, fullPlayAnchor, miniCoverAnchor, miniMetaAnchor, miniPlayAnchor].compactMap({ $0 }) {
        MWMarkViewMutated(anchor, [.hidden, .alpha])
        anchor.isHidden = true
        anchor.alpha = 1.0
      }

      // Keep all flying text strictly below sharedCover so artwork always occludes overlapping text.
      for textEl in [sharedTitle, sharedArtist, sharedMiniCapsule, sharedMiniTitle, sharedMiniArtist].compactMap({ $0 }) {
        MWMarkViewMutated(textEl, [.hidden, .alpha, .transform, .layerZ, .mask])
        textEl.layer.zPosition = 0
      }

      // 6a. Shared Cover (outer shadow + inner continuous/circular corner clip)
      if let sharedCover = sharedCover {
        MWMarkViewMutated(sharedCover, [.hidden, .alpha, .transform, .layerZ, .shadow, .cornerRadius, .clipsBounds])
        if let sharedCoverClip = sharedCoverClip {
          MWMarkViewMutated(sharedCoverClip, .cornerRadius)
        }
        if sharedCover.bounds.width > 0, sharedCover.bounds.height > 0 {
          sharedCover.isHidden = false
          let curX = lerp(miniCoverRect.minX, fullCoverRect.minX, e)
          let curY = lerp(miniCoverRect.minY, fullCoverRect.minY, e)
          let curW = lerp(miniCoverRect.width, fullCoverRect.width, e)
          let curH = lerp(miniCoverRect.height, fullCoverRect.height, e)
          let scaleX = max(0.05, curW / sharedCover.bounds.width)
          let scaleY = max(0.05, curH / sharedCover.bounds.height)

          placeTopLeft(view: sharedCover, x: curX, y: curY, scaleX: scaleX, scaleY: scaleY)
          sharedCover.alpha = 1.0
          sharedCover.layer.zPosition = 20

          let cornerPx: CGFloat
          if isCapsule {
            let fullHalfMin = max(1.0, min(fullCoverRect.width, fullCoverRect.height) * 0.5)
            let fullFraction = clamp(fullCoverRadiusPt / fullHalfMin, min: 0.0, max: 1.0)
            let rectBlend = smoothstep(0.14, 0.90, e)
            let curFraction = lerp(1.0, fullFraction, rectBlend)
            cornerPx = min(sharedCover.bounds.width, sharedCover.bounds.height) * 0.5 * curFraction
          } else {
            let visualRadius = lerp(miniCoverRadiusPt, fullCoverRadiusPt, e)
            cornerPx = visualRadius / min(scaleX, scaleY)
          }

          let clipTarget = sharedCoverClip ?? sharedCover
          clipTarget.layer.masksToBounds = true
          clipTarget.layer.cornerRadius = cornerPx
          if #available(iOS 13.0, *) {
            clipTarget.layer.cornerCurve = .circular
          }

          // Smooth artwork shadow transition matching PlayerScreenContent coverWrap on iOS
          let shadowFactor = smoothstep(0.14, 0.86, e)
          let targetShadowOpacity: Float = isDark ? 0.36 : 0.20
          sharedCover.layer.masksToBounds = (sharedCoverClip == nil)
          if sharedCoverClip != nil {
            sharedCover.layer.shadowColor = UIColor.black.cgColor
            sharedCover.layer.shadowOffset = CGSize(width: 0, height: 12)
            sharedCover.layer.shadowRadius = 18
            sharedCover.layer.shadowOpacity = targetShadowOpacity * Float(shadowFactor)
            sharedCover.layer.shadowPath = circularRoundedRectPath(sharedCover.bounds, radius: cornerPx)
          }
        } else {
          sharedCover.isHidden = true
        }
      }

      // 6b. Dual-state Shared Title & Artist with CoreText ink-edge alignment
      let titleMiniScale: CGFloat = 15.0 / 22.0
      let titleFullScaleFromMini: CGFloat = 22.0 / 15.0
      let curSurfaceRight = lerp(miniSurfaceRect.maxX, screenRect.maxX, e)
      let rightClipBlend = smoothstep(0.0, 0.44, e)
      let textRightLimit = lerp(miniMetaRect.maxX + 1.0, curSurfaceRight - 12.0, rightClipBlend)
      let titleFullAlpha = isCapsule ? smoothstep(0.20, 0.54, e) : smoothstep(0.22, 0.62, e)
      let titleMiniAlpha = 1.0 - titleFullAlpha
      let targetTitleMiniLeft = isCapsule ? miniMetaRect.minX : miniTitleRect.minX
      let targetTitleMiniCenterY = isCapsule ? miniMetaRect.midY : miniTitleRect.midY
      let fullTitleInkLeft = fullTitleRect.minX + fullTitleInkOffsetPt
      let curTitleX = lerp(targetTitleMiniLeft, fullTitleInkLeft, e)
      let curTitleCenterY = lerp(targetTitleMiniCenterY, fullTitleRect.midY, e)
      let sharedTitleInkOffset = getFirstTextLineLeft(in: sharedTitle)
      var scaledTitleWAtMini: CGFloat = 0.0

      if let sharedTitle = sharedTitle {
        if sharedTitle.bounds.width > 0, sharedTitle.bounds.height > 0 {
          let baseW = sharedTitle.bounds.width
          let baseH = sharedTitle.bounds.height
          scaledTitleWAtMini = max(0.0, baseW - sharedTitleInkOffset * 2.0) * titleMiniScale
          let curScale = lerp(titleMiniScale, 1.0, e)
          let scaledH = baseH * curScale
          let sharedTitleTx = curTitleX - sharedTitleInkOffset * curScale
          placeTopLeft(
            view: sharedTitle,
            x: sharedTitleTx,
            y: curTitleCenterY - scaledH * 0.5,
            scaleX: curScale,
            scaleY: curScale
          )
          let hasMiniTitle = (isCapsule && sharedMiniCapsule != nil) || (!isCapsule && sharedMiniTitle != nil)
          let nextAlpha = hasMiniTitle ? titleFullAlpha : 1.0
          sharedTitle.isHidden = nextAlpha <= 0.005
          sharedTitle.alpha = nextAlpha
          applyTextRightClip(
            view: sharedTitle,
            key: ID.sharedTitle,
            clipRightLocal: (textRightLimit - sharedTitleTx) / curScale
          )
        } else {
          sharedTitle.isHidden = true
        }
      }

      let fullArtistInkLeft = fullArtistRect.minX + fullArtistInkOffsetPt
      let sharedArtistInkOffset = getFirstTextLineLeft(in: sharedArtist)

      if isCapsule {
        sharedMiniTitle?.isHidden = true
        sharedMiniTitle?.alpha = 0.0
        sharedMiniArtist?.isHidden = true
        sharedMiniArtist?.alpha = 0.0

        if let sharedMiniCapsule = sharedMiniCapsule {
          if sharedMiniCapsule.bounds.width > 0, sharedMiniCapsule.bounds.height > 0 {
            let curScale = lerp(1.0, titleFullScaleFromMini, e)
            let scaledH = sharedMiniCapsule.bounds.height * curScale
            placeTopLeft(
              view: sharedMiniCapsule,
              x: curTitleX,
              y: curTitleCenterY - scaledH * 0.5,
              scaleX: curScale,
              scaleY: curScale
            )
            sharedMiniCapsule.isHidden = titleMiniAlpha <= 0.005
            sharedMiniCapsule.alpha = titleMiniAlpha
            applyTextRightClip(
              view: sharedMiniCapsule,
              key: ID.sharedMiniCapsule,
              clipRightLocal: (textRightLimit - curTitleX) / curScale
            )
          } else {
            sharedMiniCapsule.isHidden = true
          }
        }

        if let sharedArtist = sharedArtist {
          if sharedArtist.bounds.width > 0, sharedArtist.bounds.height > 0 {
            let artistMiniScale: CGFloat = 13.0 / 15.0
            let curScale = lerp(artistMiniScale, 1.0, e)
            let scaledH = sharedArtist.bounds.height * curScale
            let inlineStartX = miniMetaRect.minX + scaledTitleWAtMini + 8.0
            let fitsInline = inlineStartX + 24.0 < miniMetaRect.maxX
            let targetX = fitsInline ? inlineStartX : miniMetaRect.minX
            let curX = lerp(targetX, fullArtistInkLeft, e)
            let sharedArtistTx = curX - sharedArtistInkOffset * curScale
            let curCenterY = lerp(miniMetaRect.midY, fullArtistRect.midY, e)
            placeTopLeft(
              view: sharedArtist,
              x: sharedArtistTx,
              y: curCenterY - scaledH * 0.5,
              scaleX: curScale,
              scaleY: curScale
            )
            let nextAlpha = smoothstep(0.36, 0.82, e)
            sharedArtist.isHidden = nextAlpha <= 0.005
            sharedArtist.alpha = nextAlpha
            applyTextRightClip(
              view: sharedArtist,
              key: ID.sharedArtist,
              clipRightLocal: (textRightLimit - sharedArtistTx) / curScale
            )
          } else {
            sharedArtist.isHidden = true
          }
        }
      } else {
        sharedMiniCapsule?.isHidden = true
        sharedMiniCapsule?.alpha = 0.0

        if let sharedMiniTitle = sharedMiniTitle {
          if sharedMiniTitle.bounds.width > 0, sharedMiniTitle.bounds.height > 0 {
            let curScale = lerp(1.0, titleFullScaleFromMini, e)
            let scaledH = sharedMiniTitle.bounds.height * curScale
            placeTopLeft(
              view: sharedMiniTitle,
              x: curTitleX,
              y: curTitleCenterY - scaledH * 0.5,
              scaleX: curScale,
              scaleY: curScale
            )
            sharedMiniTitle.isHidden = titleMiniAlpha <= 0.005
            sharedMiniTitle.alpha = titleMiniAlpha
            applyTextRightClip(
              view: sharedMiniTitle,
              key: ID.sharedMiniTitle,
              clipRightLocal: (textRightLimit - curTitleX) / curScale
            )
          } else {
            sharedMiniTitle.isHidden = true
          }
        }

        let artistMiniScale: CGFloat = 12.0 / 15.0
        let artistFullScaleFromMini: CGFloat = 15.0 / 12.0
        let curArtistX = lerp(miniArtistRect.minX, fullArtistInkLeft, e)
        let curArtistCenterY = lerp(miniArtistRect.midY, fullArtistRect.midY, e)

        if let sharedArtist = sharedArtist {
          if sharedArtist.bounds.width > 0, sharedArtist.bounds.height > 0 {
            let curScale = lerp(artistMiniScale, 1.0, e)
            let scaledH = sharedArtist.bounds.height * curScale
            let sharedArtistTx = curArtistX - sharedArtistInkOffset * curScale
            placeTopLeft(
              view: sharedArtist,
              x: sharedArtistTx,
              y: curArtistCenterY - scaledH * 0.5,
              scaleX: curScale,
              scaleY: curScale
            )
            let nextAlpha = sharedMiniArtist != nil ? titleFullAlpha : 1.0
            sharedArtist.isHidden = nextAlpha <= 0.005
            sharedArtist.alpha = nextAlpha
            applyTextRightClip(
              view: sharedArtist,
              key: ID.sharedArtist,
              clipRightLocal: (textRightLimit - sharedArtistTx) / curScale
            )
          } else {
            sharedArtist.isHidden = true
          }
        }

        if let sharedMiniArtist = sharedMiniArtist {
          if sharedMiniArtist.bounds.width > 0, sharedMiniArtist.bounds.height > 0 {
            let curScale = lerp(1.0, artistFullScaleFromMini, e)
            let scaledH = sharedMiniArtist.bounds.height * curScale
            placeTopLeft(
              view: sharedMiniArtist,
              x: curArtistX,
              y: curArtistCenterY - scaledH * 0.5,
              scaleX: curScale,
              scaleY: curScale
            )
            sharedMiniArtist.isHidden = titleMiniAlpha <= 0.005
            sharedMiniArtist.alpha = titleMiniAlpha
            applyTextRightClip(
              view: sharedMiniArtist,
              key: ID.sharedMiniArtist,
              clipRightLocal: (textRightLimit - curArtistX) / curScale
            )
          } else {
            sharedMiniArtist.isHidden = true
          }
        }
      }

      // 6c. Shared Play/Pause button
      if let sharedPlay = sharedPlay {
        MWMarkViewMutated(sharedPlay, [.hidden, .alpha, .transform, .layerZ])
        if let sharedPlayBg = sharedPlayBg { MWMarkViewMutated(sharedPlayBg, .alpha) }
        if let sharedPlayIconFull = sharedPlayIconFull { MWMarkViewMutated(sharedPlayIconFull, .alpha) }
        if let sharedPlayIconMini = sharedPlayIconMini { MWMarkViewMutated(sharedPlayIconMini, .alpha) }
        if sharedPlay.bounds.width > 0, sharedPlay.bounds.height > 0 {
          sharedPlay.isHidden = false
          let curCenterX = lerp(miniPlayRect.midX, fullPlayRect.midX, e)
          let curCenterY = lerp(miniPlayRect.midY, fullPlayRect.midY, e)
          let miniPlayScale: CGFloat = isCapsule ? (24.0 / 34.0) : (26.0 / 34.0)
          let curScale = lerp(miniPlayScale, 1.0, e)
          placeCenter(view: sharedPlay, cx: curCenterX, cy: curCenterY, scaleX: curScale, scaleY: curScale)
          sharedPlay.alpha = 1.0
          sharedPlay.layer.zPosition = 30

          let circleFade = smoothstep(0.18, 0.72, e)
          sharedPlayBg?.alpha = circleFade
          sharedPlayIconFull?.alpha = circleFade
          sharedPlayIconMini?.alpha = 1.0 - circleFade
        } else {
          sharedPlay.isHidden = true
        }
      }
    } else {
      // Settled (e == 0 or e == 1): hide flight layer (keep alpha = 1.0) and restore real interactive anchors
      if isCapsule && settledCollapsed && vinylNeedsZeroOnSettle {
        vinylNeedsZeroOnSettle = false
        if let vinylRotator = findView(ID.miniVinylRotator) {
          vinylRotator.transform = .identity
        }
      }
      if let sharedLayer = sharedLayer {
        MWMarkViewMutated(sharedLayer, [.hidden, .alpha])
        sharedLayer.isHidden = true
        sharedLayer.alpha = 1.0
      }
      if let sharedCover = sharedCover {
        MWMarkViewMutated(sharedCover, [.shadow])
        sharedCover.layer.shadowOpacity = 0.0
        sharedCover.layer.shadowPath = nil
      }
      for anchor in [fullCoverAnchor, fullMetaAnchor, fullPlayAnchor, miniCoverAnchor, miniMetaAnchor, miniPlayAnchor].compactMap({ $0 }) {
        MWMarkViewMutated(anchor, [.hidden, .alpha])
        anchor.isHidden = false
        anchor.alpha = 1.0
      }
    }

    CATransaction.commit()
  }

  /// Builds an exact circular-arc rounded rect CGPath (`CGPath(roundedRect:...)`), matching
  /// React Native's default `BorderCurve::Circular` and `CALayer.cornerCurve = .circular`.
  /// Avoids UIKit's continuous rounded-rect Bezier helper, whose super-ellipse math collapses
  /// a 66pt card with r=22pt into a full r=33pt pill and causes double outlines against `CALayer`.
  private func circularRoundedRectPath(_ rect: CGRect, radius: CGFloat) -> CGPath {
    let safeW = max(0.0, rect.width)
    let safeH = max(0.0, rect.height)
    let safeRect = CGRect(x: rect.minX, y: rect.minY, width: safeW, height: safeH)
    let safeMaxCorner = max(0.0, min(safeW, safeH) * 0.5 - 0.001)
    let r = max(0.0, min(radius, safeMaxCorner))
    if r <= 0.01 || safeW <= 0.01 || safeH <= 0.01 {
      return CGPath(rect: safeRect, transform: nil)
    }
    return CGPath(roundedRect: safeRect, cornerWidth: r, cornerHeight: r, transform: nil)
  }

  private func applySurfaceBoundary(
    surface: UIView,
    rect: CGRect,
    radius: CGFloat,
    borderAlpha: CGFloat,
    scale: CGFloat
  ) {
    let clampedRadius = min(radius, min(rect.width, rect.height) * 0.5)
    let maskPath = circularRoundedRectPath(rect, radius: clampedRadius)
    surfaceMaskLayer.frame = surface.bounds
    surfaceMaskLayer.path = maskPath
    if surface.layer.mask !== surfaceMaskLayer {
      isUpdatingSurfaceMask = true
      surface.layer.mask = surfaceMaskLayer
      isUpdatingSurfaceMask = false
    }

    if borderAlpha <= 0.005 {
      surfaceBorderLayer.isHidden = true
      return
    }
    // Match classic GlassSurface hairline highlight border (light: luminous white edge, dark: subtle white rim).
    let strokeWidth = 1.0 / max(1.0, scale)
    let insetRect = rect.insetBy(dx: strokeWidth * 0.5, dy: strokeWidth * 0.5)
    let baseAlpha: CGFloat = isDark ? 0.22 : 0.78
    let color = UIColor(white: 1.0, alpha: borderAlpha * baseAlpha)
    surfaceBorderLayer.isHidden = false
    surfaceBorderLayer.frame = surface.bounds
    surfaceBorderLayer.lineWidth = strokeWidth
    surfaceBorderLayer.strokeColor = color.cgColor
    surfaceBorderLayer.path = circularRoundedRectPath(
      insetRect,
      radius: max(0.0, clampedRadius - strokeWidth * 0.5)
    )
  }

  /// Renders a pixel-exact soft dual-layer shadow strictly outside the morphed pill/card rect
  /// using an even-odd mask so nothing bleeds through translucent glass and no second outline appears.
  private func applyNativeShadow(
    shadowView: UIView,
    surface: UIView,
    rect: CGRect?,
    radius: CGFloat,
    alpha: CGFloat
  ) {
    MWMarkViewMutated(shadowView, [.hidden, .alpha, .transform, .sublayer])
    guard let rect = rect, alpha > 0.005, rect.width > 2.0, rect.height > 2.0 else {
      shadowView.isHidden = true
      nativeShadowHostLayer.isHidden = true
      return
    }
    shadowView.isHidden = false
    shadowView.alpha = 1.0
    shadowView.transform = .identity
    if nativeShadowHostLayer.superlayer !== shadowView.layer {
      shadowView.layer.addSublayer(nativeShadowHostLayer)
    }
    let rectInShadow = surface.convert(rect, to: shadowView)
    let clampedRadius = min(radius, min(rectInShadow.width, rectInShadow.height) * 0.5)
    let pillPath = circularRoundedRectPath(rectInShadow, radius: clampedRadius)
    let shadowRect = rectInShadow.insetBy(dx: 0.5, dy: 0.5)
    let shadowPath = circularRoundedRectPath(
      shadowRect,
      radius: max(0.0, clampedRadius - 0.5)
    )

    let outerBounds = shadowView.bounds.insetBy(dx: -120.0, dy: -120.0)
    let cutoutPath = CGMutablePath()
    cutoutPath.addRect(outerBounds)
    cutoutPath.addPath(pillPath)

    nativeShadowHostLayer.isHidden = false
    nativeShadowHostLayer.frame = shadowView.bounds
    nativeShadowHostLayer.opacity = Float(clamp(alpha, min: 0.0, max: 1.0))

    nativeShadowEvenOddMask.frame = shadowView.bounds
    nativeShadowEvenOddMask.path = cutoutPath

    let shadowColor = isDark
      ? UIColor.black.cgColor
      : UIColor(red: 15.0 / 255.0, green: 23.0 / 255.0, blue: 42.0 / 255.0, alpha: 1.0).cgColor

    // Match classic getIOSMiniPlayerFloatingShadow (CSS blurRadius / 2 ~= CALayer.shadowRadius).
    nativeShadowAmbientLayer.frame = shadowView.bounds
    nativeShadowAmbientLayer.shadowColor = shadowColor
    nativeShadowAmbientLayer.shadowOffset = CGSize(width: 0, height: 2)
    nativeShadowAmbientLayer.shadowRadius = isDark ? 4.0 : 3.0
    nativeShadowAmbientLayer.shadowOpacity = isDark ? 0.40 : 0.11
    nativeShadowAmbientLayer.shadowPath = shadowPath

    nativeShadowKeyLayer.frame = shadowView.bounds
    nativeShadowKeyLayer.shadowColor = shadowColor
    nativeShadowKeyLayer.shadowOffset = CGSize(width: 0, height: isDark ? 12.0 : 10.0)
    nativeShadowKeyLayer.shadowRadius = isDark ? 14.0 : 13.0
    nativeShadowKeyLayer.shadowOpacity = isDark ? 0.60 : 0.18
    nativeShadowKeyLayer.shadowPath = shadowPath
  }

  /// Renders hardware-accelerated UIVisualEffectView frosted glass outside `surfaceMaskLayer`,
  /// matching classic `GlassSurface` (`expo-blur` `.light/.dark` at 42% intensity + matching tint).
  private func applyNativeBlur(
    surfaceBlur: UIView,
    surface: UIView,
    rect: CGRect?,
    radius: CGFloat
  ) {
    MWMarkViewMutated(surfaceBlur, [.hidden, .alpha, .subview])
    guard let rect = rect, rect.width > 2.0, rect.height > 2.0 else {
      surfaceBlur.isHidden = true
      nativeBlurContainer.isHidden = true
      return
    }
    let wasHidden = surfaceBlur.isHidden || nativeBlurContainer.isHidden
    let reattached = nativeBlurContainer.superview !== surfaceBlur
    let wasZeroSize = nativeBlurContainer.bounds.width <= 1.0 || nativeBlurContainer.bounds.height <= 1.0
    surfaceBlur.isHidden = false
    surfaceBlur.alpha = 1.0
    if reattached {
      surfaceBlur.addSubview(nativeBlurContainer)
    }
    let rectInBlur = surface.convert(rect, to: surfaceBlur)
    let clampedRadius = min(radius, min(rectInBlur.width, rectInBlur.height) * 0.5)
    nativeBlurContainer.isHidden = false
    nativeBlurContainer.frame = rectInBlur
    nativeBlurContainer.backgroundColor = isDark
      ? UIColor(red: 28.0 / 255.0, green: 28.0 / 255.0, blue: 30.0 / 255.0, alpha: 0.28)
      : UIColor(white: 1.0, alpha: 0.30)
    nativeBlurContainer.layer.cornerRadius = clampedRadius
    // `.circular` matches `circularRoundedRectPath` and React Native's default `BorderCurve::Circular`.
    if #available(iOS 13.0, *) {
      nativeBlurContainer.layer.cornerCurve = .circular
    }
    nativeBlurEffectView.frame = nativeBlurContainer.bounds
    if reattached || wasHidden || wasZeroSize || nativeBlurNeedsRebuild || lastNativeBlurDark != isDark || nativeBlurAnimator == nil {
      rebuildNativeBlurEffect()
      if (reattached || wasZeroSize) && !blurPostAttachRebuildScheduled {
        blurPostAttachRebuildScheduled = true
        DispatchQueue.main.async { [weak self] in
          guard let self = self else { return }
          self.blurPostAttachRebuildScheduled = false
          guard self.enabled, self.hasTrack,
                !self.nativeBlurContainer.isHidden,
                self.nativeBlurContainer.window != nil,
                self.nativeBlurContainer.bounds.width > 1.0,
                self.nativeBlurContainer.bounds.height > 1.0 else { return }
          self.rebuildNativeBlurEffect()
        }
      }
    }
  }

  private func rebuildNativeBlurEffect() {
    guard nativeBlurContainer.window != nil,
          !nativeBlurContainer.isHidden,
          nativeBlurContainer.bounds.width > 1.0,
          nativeBlurContainer.bounds.height > 1.0 else {
      nativeBlurNeedsRebuild = true
      DispatchQueue.main.async { [weak self] in
        guard let self = self, self.enabled, self.hasTrack, self.nativeBlurNeedsRebuild else { return }
        if self.nativeBlurContainer.window != nil && !self.nativeBlurContainer.isHidden {
          self.rebuildNativeBlurEffect()
        }
      }
      return
    }
    nativeBlurContainer.layoutIfNeeded()
    nativeBlurAnimator?.stopAnimation(true)
    nativeBlurAnimator = nil
    let style: UIBlurEffect.Style = isDark ? .dark : .light
    let targetEffect = UIBlurEffect(style: style)
    CATransaction.begin()
    CATransaction.setDisableActions(false)
    nativeBlurEffectView.effect = nil
    let animator = UIViewPropertyAnimator(duration: 1.0, curve: .linear) { [weak self] in
      self?.nativeBlurEffectView.effect = targetEffect
    }
    animator.pausesOnCompletion = true
    animator.fractionComplete = Self.classicBlurFraction
    CATransaction.commit()
    nativeBlurAnimator = animator
    lastNativeBlurDark = isDark
    nativeBlurNeedsRebuild = false
  }

  @objc private func handleAppDidBecomeActive() {
    runOnMain {
      self.nativeBlurNeedsRebuild = true
      guard self.enabled, self.hasTrack,
            !self.nativeBlurContainer.isHidden,
            self.nativeBlurContainer.superview != nil,
            self.nativeBlurContainer.bounds.width > 1.0,
            self.nativeBlurContainer.bounds.height > 1.0 else { return }
      self.rebuildNativeBlurEffect()
    }
  }

  /// Places `view` (whose untransformed `center` is set by Yoga) so its transformed top-left lands at `(x, y)`
  /// without mutating `anchorPoint`, `bounds`, or `center` (100% React Native Fabric safe).
  private func placeTopLeft(view: UIView, x: CGFloat, y: CGFloat, scaleX: CGFloat, scaleY: CGFloat) {
    let baseW = view.bounds.width
    let baseH = view.bounds.height
    let targetCenterX = x + baseW * scaleX * 0.5
    let targetCenterY = y + baseH * scaleY * 0.5
    let tx = targetCenterX - view.center.x
    let ty = targetCenterY - view.center.y
    view.transform = CGAffineTransform(translationX: tx, y: ty).scaledBy(x: scaleX, y: scaleY)
  }

  private func placeCenter(view: UIView, cx: CGFloat, cy: CGFloat, scaleX: CGFloat, scaleY: CGFloat) {
    let tx = cx - view.center.x
    let ty = cy - view.center.y
    view.transform = CGAffineTransform(translationX: tx, y: ty).scaledBy(x: scaleX, y: scaleY)
  }

  private func applyTextRightClip(view: UIView, key: String, clipRightLocal: CGFloat) {
    MWMarkViewMutated(view, .mask)
    let maxW = view.bounds.width
    let clamped = max(0.0, clipRightLocal)
    if clamped < maxW - 0.5 {
      let mask = textMaskLayers[key] ?? {
        let layer = CAShapeLayer()
        textMaskLayers[key] = layer
        return layer
      }()
      mask.frame = view.bounds
      mask.path = UIBezierPath(
        rect: CGRect(x: 0, y: 0, width: clamped, height: view.bounds.height)
      ).cgPath
      if view.layer.mask !== mask {
        view.layer.mask = mask
      }
    } else if view.layer.mask != nil {
      view.layer.mask = nil
    }
  }

  // MARK: - CoreText Ink-Edge Alignment

  private func getFirstTextLineLeft(in container: UIView?) -> CGFloat {
    guard let container = container else { return 0.0 }
    guard let (textView, attrString) = findFirstAttributedText(in: container),
          attrString.length > 0 else {
      return 0.0
    }
    let rectInContainer = textView.convert(textView.bounds, to: container)
    var isCentered = false
    if let style = attrString.attribute(.paragraphStyle, at: 0, effectiveRange: nil) as? NSParagraphStyle {
      isCentered = (style.alignment == .center)
    }
    if isCentered {
      let line = CTLineCreateWithAttributedString(attrString)
      let lineWidth = CGFloat(CTLineGetTypographicBounds(line, nil, nil, nil))
      if lineWidth.isFinite && rectInContainer.width > lineWidth + 0.5 {
        return rectInContainer.minX + (rectInContainer.width - lineWidth) * 0.5
      }
    }
    return rectInContainer.minX
  }

  private func findFirstAttributedText(in view: UIView) -> (UIView, NSAttributedString)? {
    if let attr = MWReactAttributedTextForView(view), attr.length > 0 {
      return (view, attr)
    }
    for subview in view.subviews {
      if let hit = findFirstAttributedText(in: subview) {
        return hit
      }
    }
    return nil
  }

  // MARK: - Utilities

  private func resolveScreenCornerPt(surface: UIView) -> CGFloat {
    let bottomInset = surface.window?.safeAreaInsets.bottom ?? 0.0
    if bottomInset > 0.0 {
      return UIDevice.current.userInterfaceIdiom == .pad ? 18.0 : 48.0
    }
    return 0.0
  }

  private func findView(_ nativeId: String) -> UIView? {
    if let cached = viewCache[nativeId]?.view, cached.window != nil {
      return cached
    }
    guard let window = Self.activeKeyWindow() else { return nil }
    if let found = findViewRecursive(in: window, nativeId: nativeId) {
      viewCache[nativeId] = WeakViewBox(found)
      return found
    }
    return nil
  }

  private func findViewRecursive(in view: UIView, nativeId: String) -> UIView? {
    if MWReactNativeIdForView(view) == nativeId {
      return view
    }
    for subview in view.subviews {
      if let hit = findViewRecursive(in: subview, nativeId: nativeId) {
        return hit
      }
    }
    return nil
  }

  private func isPointInWindow(_ pt: CGPoint, inside view: UIView, pad: CGFloat) -> Bool {
    guard view.window != nil, !view.isHidden, view.alpha > 0.01,
          view.bounds.width > 0, view.bounds.height > 0 else {
      return false
    }
    let rect = view.convert(view.bounds, to: view.window).insetBy(dx: -pad, dy: -pad)
    return rect.contains(pt)
  }

  private func pruneStaleViewCache() {
    viewCache = viewCache.filter { _, box in
      guard let v = box.view else { return false }
      return v.window != nil
    }
  }

  private func scheduleRetrySync() {
    guard !retryScheduled, retryCount < 120 else { return }
    retryScheduled = true
    retryCount += 1
    let runRetry: () -> Void = { [weak self] in
      guard let self = self else { return }
      self.retryScheduled = false
      guard self.enabled, self.hasTrack else { return }
      self.pruneStaleViewCache()
      if let surface = self.findView(ID.surface), surface.bounds.width > 0 {
        self.attachPanGestureIfNeeded()
        self.attachMiniSurfaceObserversIfNeeded()
        self.attachSurfaceMaskObserverIfNeeded(surface: surface)
        self.syncMiniLayerOffset(targetPt: self.miniOffsetYPt, immediate: !self.hasAppliedMiniOffsetOnce)
        if self.springDisplayLink == nil && self.dragMode == .none {
          self.expansion = self.expansion >= 0.5 ? 1.0 : 0.0
          self.anchorsCaptured = false
          self.applyMorphFrame(rawE: self.expansion, isSettled: true)
        }
        if let pending = self.pendingOpenRequest {
          if !pending || self.isReadyForAnimatedExpand() {
            self.pendingOpenRequest = nil
            self.retryCount = 0
            self.setExpandedInternal(pending, animated: true)
            return
          } else if self.retryCount >= 14, self.findView(ID.fullContent) != nil {
            self.pendingOpenRequest = nil
            self.retryCount = 0
            self.setExpandedInternal(true, animated: false)
            return
          }
        }
        if self.areCorePrewarmedViewsReady() && self.pendingOpenRequest == nil {
          self.retryCount = 0
        } else {
          self.scheduleRetrySync()
        }
      } else {
        self.scheduleRetrySync()
      }
    }
    if retryCount == 1 {
      DispatchQueue.main.async(execute: runRetry)
    } else {
      DispatchQueue.main.asyncAfter(deadline: .now() + 0.016, execute: runRetry)
    }
  }

  private func notifyJsState(open: Bool, interactive: Bool) {
    if lastNotifiedOpen == open && lastNotifiedInteractive == interactive { return }
    lastNotifiedOpen = open
    lastNotifiedInteractive = interactive
    MixWaveAuraPlayerModule.emitAuraPlayerState(open: open, interactive: interactive)
  }

  private func runOnMain(_ block: @escaping () -> Void) {
    if Thread.isMainThread {
      block()
    } else {
      DispatchQueue.main.async(execute: block)
    }
  }

  private func lerp(_ a: CGFloat, _ b: CGFloat, _ t: CGFloat) -> CGFloat {
    return a + (b - a) * t
  }

  private func clamp(_ v: CGFloat, min lo: CGFloat, max hi: CGFloat) -> CGFloat {
    return Swift.max(lo, Swift.min(hi, v))
  }

  private func smoothstep(_ edge0: CGFloat, _ edge1: CGFloat, _ x: CGFloat) -> CGFloat {
    if abs(edge1 - edge0) < 0.0001 { return x >= edge1 ? 1.0 : 0.0 }
    let t = clamp((x - edge0) / (edge1 - edge0), min: 0.0, max: 1.0)
    return t * t * (3.0 - 2.0 * t)
  }

  private static func cubicBezierY(t: CGFloat, p1x: CGFloat, p1y: CGFloat, p2x: CGFloat, p2y: CGFloat) -> CGFloat {
    let clamped = Swift.max(0.0, Swift.min(1.0, t))
    // Newton-Raphson solve for parameter u where BezierX(u) == t
    var u = clamped
    for _ in 0..<4 {
      let inv = 1.0 - u
      let x = 3.0 * inv * inv * u * p1x + 3.0 * inv * u * u * p2x + u * u * u
      let dx = 3.0 * inv * inv * p1x + 6.0 * inv * u * (p2x - p1x) + 3.0 * u * u * (1.0 - p2x)
      if abs(dx) < 1e-4 { break }
      u = Swift.max(0.0, Swift.min(1.0, u - (x - clamped) / dx))
    }
    let inv = 1.0 - u
    return 3.0 * inv * inv * u * p1y + 3.0 * inv * u * u * p2y + u * u * u
  }

  private static func activeKeyWindow() -> UIWindow? {
    let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
    if let active = scenes.first(where: { $0.activationState == .foregroundActive }) {
      if let key = active.windows.first(where: { $0.isKeyWindow }) { return key }
      if let first = active.windows.first { return first }
    }
    for scene in scenes {
      if let key = scene.windows.first(where: { $0.isKeyWindow }) { return key }
      if let first = scene.windows.first { return first }
    }
    return nil
  }
}
