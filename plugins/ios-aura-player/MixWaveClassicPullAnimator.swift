import Foundation
import QuartzCore
import UIKit

/// Native iOS 120Hz UI-thread pull-down dismiss driver for Classic player mode.
///
/// Drives `mixwave-classic-sheet` (translationY), `mixwave-classic-scrim` (alpha),
/// and `mixwave-classic-clip` (46pt continuous top-only corners) directly on the
/// main thread via `UIPanGestureRecognizer` + `CADisplayLink` with zero Fabric
/// shadow-tree fighting. Once off-screen, sheet & scrim are locked hidden before
/// notifying JS to silently pop the route, preventing any mid-drag flash frame.
final class MixWaveClassicPullAnimator: NSObject, UIGestureRecognizerDelegate {
  static let shared = MixWaveClassicPullAnimator()

  private enum ID {
    static let root = "mixwave-classic-root"
    static let scrim = "mixwave-classic-scrim"
    static let sheet = "mixwave-classic-sheet"
    static let clip = "mixwave-classic-clip"
    static let header = "mixwave-classic-header"
    static let outerScroll = "mixwave-classic-outer-scroll"
    static let lyricsScroll = "mixwave-classic-lyrics-scroll"
    static let progressBar = "mixwave-classic-progress-bar"
  }

  private enum AnimKind {
    case none
    case rebound
    case slowDismiss
    case flingDismiss
  }

  private static let topCornerPt: CGFloat = 46.0
  private static let maxScrimAlpha: CGFloat = 0.42

  private var enabled: Bool = false
  private var modalBlocked: Bool = false

  private weak var gestureRootView: UIView?
  private var panGesture: UIPanGestureRecognizer?

  private var dragging: Bool = false
  private var dragAnchorY: CGFloat = 0.0
  private var currentOffsetPt: CGFloat = 0.0
  private var gestureStartedInHeader: Bool = false

  private var animDisplayLink: CADisplayLink?
  private var animKind: AnimKind = .none
  private var animStartOffset: CGFloat = 0.0
  private var animTargetOffset: CGFloat = 0.0
  private var animStartTime: CFTimeInterval = 0
  private var animDuration: CFTimeInterval = 0.22

  private var dismissing: Bool = false
  private var dismissed: Bool = false
  private var topCornerActive: Bool = false
  private var retryScheduled: Bool = false
  private var retryCount: Int = 0

  private override init() {
    super.init()
  }

  func configure(enabled nextEnabled: Bool, modalBlocked nextModalBlocked: Bool) {
    runOnMain {
      let wasEnabled = self.enabled
      self.enabled = nextEnabled
      self.modalBlocked = nextModalBlocked

      if !nextEnabled {
        self.stopAnimation()
        self.dragging = false
        self.detachPanGesture()
        if !self.dismissed {
          self.restoreVisuals()
        }
        return
      }

      if !wasEnabled || self.dismissed {
        self.stopAnimation()
        self.dragging = false
        self.dismissing = false
        self.dismissed = false
        self.currentOffsetPt = 0.0
        self.topCornerActive = false
        self.retryCount = 0
        if !self.attachAndRestore() {
          self.scheduleRetryAttach()
        }
      } else {
        self.attachPanGestureIfNeeded()
      }
    }
  }

  @discardableResult
  private func attachAndRestore() -> Bool {
    attachPanGestureIfNeeded()
    return restoreVisuals() && gestureRootView != nil
  }

  private func scheduleRetryAttach() {
    guard !retryScheduled, retryCount < 20 else { return }
    retryScheduled = true
    retryCount += 1
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.016) { [weak self] in
      guard let self = self else { return }
      self.retryScheduled = false
      guard self.enabled, !self.dragging, !self.dismissing, !self.dismissed else { return }
      if !self.attachAndRestore() {
        self.scheduleRetryAttach()
      }
    }
  }

  // MARK: - Gesture Handling

  private func attachPanGestureIfNeeded() {
    guard let root = findTopmostView(ID.root) ?? findTopmostView(ID.sheet) else { return }
    if gestureRootView === root, let pan = panGesture, pan.view === root {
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
    MWMarkViewMutated(root, .gesture)
    root.addGestureRecognizer(pan)
    gestureRootView = root
    panGesture = pan
  }

  private func detachPanGesture() {
    if let pan = panGesture, let root = gestureRootView {
      root.removeGestureRecognizer(pan)
    }
    panGesture = nil
    gestureRootView = nil
  }

  func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
    guard gestureRecognizer === panGesture, enabled, !modalBlocked, !dismissing, !dismissed else {
      return false
    }
    guard let pan = gestureRecognizer as? UIPanGestureRecognizer,
          let root = gestureRootView,
          let sheet = findTopmostView(ID.sheet),
          !sheet.isHidden, sheet.bounds.height > 0 else {
      return false
    }

    let velocity = pan.velocity(in: root)
    let translation = pan.translation(in: root)
    let useTranslation = hypot(translation.x, translation.y) >= 1.5
    let dx = useTranslation ? translation.x : velocity.x
    let dy = useTranslation ? translation.y : velocity.y
    guard dy > 0, dy > abs(dx) * 1.1 else { return false }

    let ptInWindow = pan.location(in: root.window)
    if let progressBar = findTopmostView(ID.progressBar),
       isPointInWindow(ptInWindow, inside: progressBar, pad: 16.0) {
      return false
    }

    let inHeader: Bool
    if let header = findTopmostView(ID.header),
       isPointInWindow(ptInWindow, inside: header, pad: 12.0) {
      inHeader = true
    } else {
      inHeader = false
    }
    gestureStartedInHeader = inHeader

    if !inHeader {
      if let outerWrap = findTopmostView(ID.outerScroll),
         let outerScroll = MWReactInnerScrollViewForView(outerWrap),
         scrollOffsetY(outerScroll) > 4.0 {
        return false
      }
      if let lyricsWrap = findTopmostView(ID.lyricsScroll),
         let lyricsScroll = MWReactInnerScrollViewForView(lyricsWrap),
         scrollOffsetY(lyricsScroll) > 4.0,
         isPointInWindow(ptInWindow, inside: lyricsWrap, pad: 0.0) {
        return false
      }
    }

    return true
  }

  func gestureRecognizer(
    _ gestureRecognizer: UIGestureRecognizer,
    shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer
  ) -> Bool {
    guard gestureRecognizer === panGesture, enabled, !modalBlocked, !dismissing, !dismissed else {
      return false
    }
    if MWReactIsTouchHandlerGesture(otherGestureRecognizer) {
      return true
    }
    guard let pan = gestureRecognizer as? UIPanGestureRecognizer,
          let root = gestureRootView else {
      return false
    }
    let ptInWindow = pan.location(in: root.window)
    let inHeader: Bool
    if let header = findTopmostView(ID.header),
       isPointInWindow(ptInWindow, inside: header, pad: 12.0) {
      inHeader = true
    } else {
      inHeader = false
    }
    if let outerWrap = findTopmostView(ID.outerScroll),
       let outerScroll = MWReactInnerScrollViewForView(outerWrap),
       otherGestureRecognizer === outerScroll.panGestureRecognizer {
      return inHeader || scrollOffsetY(outerScroll) <= 4.0
    }
    if let lyricsWrap = findTopmostView(ID.lyricsScroll),
       let lyricsScroll = MWReactInnerScrollViewForView(lyricsWrap),
       otherGestureRecognizer === lyricsScroll.panGestureRecognizer {
      return inHeader || scrollOffsetY(lyricsScroll) <= 4.0
    }
    if let scrollView = otherGestureRecognizer.view as? UIScrollView,
       otherGestureRecognizer === scrollView.panGestureRecognizer,
       scrollView.isDescendant(of: root) {
      return inHeader || scrollOffsetY(scrollView) <= 4.0
    }
    return false
  }

  @objc private func handlePanGesture(_ pan: UIPanGestureRecognizer) {
    guard enabled, !dismissing, !dismissed, let root = gestureRootView else { return }
    let locationY = pan.location(in: root).y

    switch pan.state {
    case .began:
      stopAnimation()
      dragging = true
      dragAnchorY = locationY - currentOffsetPt
      cancelScrollBounceIfTop(findTopmostView(ID.outerScroll))
      cancelScrollBounceIfTop(findTopmostView(ID.lyricsScroll))
      cancelAncestorTouchHandlers(from: root)
      applyOffset(currentOffsetPt, forceTopCorner: true)

    case .changed:
      guard dragging else { return }
      let nextOffset = max(0.0, locationY - dragAnchorY)
      applyOffset(nextOffset, forceTopCorner: true)

    case .ended, .cancelled, .failed:
      guard dragging else { return }
      dragging = false
      let vyPtPerSec = pan.velocity(in: root).y
      let screenH = resolveScreenHeightPt(sheet: findTopmostView(ID.sheet))
      let dismissDistance = min(180.0, max(110.0, screenH * 0.22))
      let shouldDismiss =
        currentOffsetPt >= dismissDistance ||
        (currentOffsetPt >= 40.0 && vyPtPerSec >= 450.0)

      if shouldDismiss {
        animateDismiss(screenH: screenH, vyPtPerSec: vyPtPerSec)
      } else {
        animateRebound()
      }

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

  // MARK: - Frame Rendering & 120Hz Animations

  private func applyOffset(_ offsetPt: CGFloat, forceTopCorner: Bool) {
    currentOffsetPt = max(0.0, offsetPt)
    let sheet = findTopmostView(ID.sheet)
    let scrim = findTopmostView(ID.scrim)
    let clip = findTopmostView(ID.clip)
    let screenH = resolveScreenHeightPt(sheet: sheet)

    CATransaction.begin()
    CATransaction.setDisableActions(true)

    if let sheet = sheet {
      MWMarkViewMutated(sheet, [.hidden, .alpha, .transform])
      sheet.isHidden = false
      sheet.alpha = 1.0
      sheet.transform = currentOffsetPt > 0.05
        ? CGAffineTransform(translationX: 0, y: currentOffsetPt)
        : .identity
    }

    let showCorner = forceTopCorner || currentOffsetPt > 0.5
    if let clip = clip {
      if topCornerActive != showCorner {
        MWMarkViewMutated(clip, [.cornerRadius, .clipsBounds])
        topCornerActive = showCorner
        clip.layer.masksToBounds = showCorner
        clip.layer.cornerRadius = showCorner ? Self.topCornerPt : 0.0
        clip.layer.maskedCorners = [.layerMinXMinYCorner, .layerMaxXMinYCorner]
        if #available(iOS 13.0, *) {
          clip.layer.cornerCurve = .continuous
        }
      }
    }

    if let scrim = scrim {
      MWMarkViewMutated(scrim, [.hidden, .alpha, .bgColor])
      if currentOffsetPt > 0.5 {
        let progress = min(1.0, max(0.0, currentOffsetPt / screenH))
        scrim.isHidden = false
        scrim.alpha = 1.0
        scrim.backgroundColor = UIColor(white: 0.0, alpha: Self.maxScrimAlpha * (1.0 - progress))
      } else {
        scrim.isHidden = true
        scrim.backgroundColor = .clear
      }
    }

    CATransaction.commit()
  }

  private func animateRebound() {
    stopAnimation()
    if currentOffsetPt <= 0.5 {
      applyOffset(0.0, forceTopCorner: false)
      return
    }
    animKind = .rebound
    animStartOffset = currentOffsetPt
    animTargetOffset = 0.0
    animDuration = 0.16 + Double(min(1.0, max(0.0, currentOffsetPt / 600.0))) * 0.09
    startDisplayLink()
  }

  private func animateDismiss(screenH: CGFloat, vyPtPerSec: CGFloat) {
    stopAnimation()
    dismissing = true
    let startOffset = currentOffsetPt
    let targetOffset = screenH + 96.0
    let remaining = max(0.0, targetOffset - startOffset)
    let isFling = vyPtPerSec >= 650.0

    animKind = isFling ? .flingDismiss : .slowDismiss
    animStartOffset = startOffset
    animTargetOffset = targetOffset
    if isFling {
      let speed = max(1350.0, vyPtPerSec * 1.15)
      animDuration = Double(min(0.26, max(0.16, remaining / speed)))
    } else {
      let speed: CGFloat = 1050.0
      animDuration = Double(min(0.31, max(0.19, remaining / speed)))
    }
    startDisplayLink()
  }

  private func startDisplayLink() {
    animStartTime = CACurrentMediaTime()
    let link = CADisplayLink(target: self, selector: #selector(handleAnimFrame(_:)))
    if #available(iOS 15.0, *) {
      link.preferredFrameRateRange = CAFrameRateRange(minimum: 80, maximum: 120, preferred: 120)
    }
    link.add(to: .main, forMode: .common)
    animDisplayLink = link
  }

  private func stopAnimation() {
    animDisplayLink?.invalidate()
    animDisplayLink = nil
    animKind = .none
  }

  @objc private func handleAnimFrame(_ link: CADisplayLink) {
    let elapsed = CACurrentMediaTime() - animStartTime
    let rawT = min(1.0, max(0.0, elapsed / max(0.01, animDuration)))
    let t = CGFloat(rawT)
    let eased: CGFloat
    switch animKind {
    case .rebound:
      eased = Self.cubicBezierY(t: t, p1x: 0.22, p1y: 1.0, p2x: 0.36, p2y: 1.0)
    case .flingDismiss:
      eased = Self.cubicBezierY(t: t, p1x: 0.22, p1y: 0.61, p2x: 0.36, p2y: 1.0)
    case .slowDismiss:
      eased = Self.cubicBezierY(t: t, p1x: 0.32, p1y: 0.0, p2x: 0.22, p2y: 1.0)
    case .none:
      stopAnimation()
      return
    }

    let value = animStartOffset + (animTargetOffset - animStartOffset) * eased
    applyOffset(value, forceTopCorner: true)

    if rawT >= 1.0 {
      let finishedKind = animKind
      stopAnimation()
      if finishedKind == .rebound {
        if !dragging && !dismissing && !dismissed {
          applyOffset(0.0, forceTopCorner: false)
        }
      } else {
        dismissing = false
        dismissed = true
        let rootForFailsafe = gestureRootView ?? findTopmostView(ID.root)
        detachPanGesture()
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        if let sheet = findTopmostView(ID.sheet) {
          MWMarkViewMutated(sheet, [.hidden, .alpha, .transform])
          sheet.transform = CGAffineTransform(translationX: 0, y: animTargetOffset)
          sheet.isHidden = true
          sheet.alpha = 0.0
        }
        if let scrim = findTopmostView(ID.scrim) {
          MWMarkViewMutated(scrim, [.hidden, .alpha, .bgColor])
          scrim.isHidden = true
          scrim.backgroundColor = .clear
        }
        CATransaction.commit()
        MixWaveAuraPlayerModule.emitClassicPlayerDismiss()
        scheduleDismissFailsafe(for: rootForFailsafe)
      }
    }
  }

  /// Safety net in case JS route pop fails or is dropped: ensures the transparent modal
  /// can never linger invisibly on screen and block touches across the app.
  private func scheduleDismissFailsafe(for root: UIView?) {
    guard let root = root else { return }
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.55) { [weak self, weak root] in
      guard let self = self, self.dismissed, let root = root, root.window != nil else { return }
      var responder: UIResponder? = root
      while let current = responder {
        if let vc = current as? UIViewController,
           vc.presentingViewController != nil,
           !vc.isBeingDismissed {
          vc.dismiss(animated: true, completion: nil)
          return
        }
        responder = current.next
      }
    }
  }

  @discardableResult
  private func restoreVisuals() -> Bool {
    let sheet = findTopmostView(ID.sheet)
    let scrim = findTopmostView(ID.scrim)
    let clip = findTopmostView(ID.clip)
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    if let sheet = sheet {
      sheet.isHidden = false
      sheet.alpha = 1.0
      sheet.transform = .identity
    }
    if let scrim = scrim {
      scrim.isHidden = true
      scrim.backgroundColor = .clear
    }
    if let clip = clip {
      topCornerActive = false
      clip.layer.masksToBounds = false
      clip.layer.cornerRadius = 0.0
    }
    CATransaction.commit()
    return sheet != nil && scrim != nil
  }

  // MARK: - Utilities

  private func resolveScreenHeightPt(sheet: UIView?) -> CGFloat {
    let winH = sheet?.window?.bounds.height ?? Self.activeKeyWindow()?.bounds.height ?? 0.0
    let sheetH = sheet?.bounds.height ?? 0.0
    let screenH = UIScreen.main.bounds.height
    return max(480.0, max(winH, max(sheetH, screenH)))
  }

  private func findTopmostView(_ nativeId: String) -> UIView? {
    guard let window = Self.activeKeyWindow() else { return nil }
    return findTopmostRecursive(in: window, nativeId: nativeId)
  }

  private func findTopmostRecursive(in view: UIView, nativeId: String) -> UIView? {
    for subview in view.subviews.reversed() {
      if let hit = findTopmostRecursive(in: subview, nativeId: nativeId) {
        return hit
      }
    }
    if MWReactNativeIdForView(view) == nativeId && view.window != nil {
      return view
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

  private func runOnMain(_ block: @escaping () -> Void) {
    if Thread.isMainThread {
      block()
    } else {
      DispatchQueue.main.async(execute: block)
    }
  }

  private static func cubicBezierY(t: CGFloat, p1x: CGFloat, p1y: CGFloat, p2x: CGFloat, p2y: CGFloat) -> CGFloat {
    let clamped = Swift.max(0.0, Swift.min(1.0, t))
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
