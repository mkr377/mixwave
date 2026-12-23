#import <UIKit/UIKit.h>

NS_ASSUME_NONNULL_BEGIN

/// Bitmask tracking which UIView/CALayer properties were mutated directly by MixWave's
/// native iOS animators (outside Fabric `_props`). Cleared synchronously inside
/// `-[RCTViewComponentView prepareForRecycle]` before the view enters Fabric's recycle pool
/// so switching Aura <-> Classic, Capsule <-> Card, or dismissing `/player` can NEVER poison
/// recycled views with stale `alpha = 0`, `transform`, `layer.mask`, or `backgroundColor`.
typedef NS_OPTIONS(NSUInteger, MWMutatedPropFlags) {
  MWMutatedPropFlagsAlpha        = 1 << 0,
  MWMutatedPropFlagsHidden       = 1 << 1,
  MWMutatedPropFlagsTransform    = 1 << 2,
  MWMutatedPropFlagsMask         = 1 << 3,
  MWMutatedPropFlagsLayerZ       = 1 << 4,
  MWMutatedPropFlagsShadow       = 1 << 5,
  MWMutatedPropFlagsCornerRadius = 1 << 6,
  MWMutatedPropFlagsClipsBounds  = 1 << 7,
  MWMutatedPropFlagsBgColor      = 1 << 8,
  MWMutatedPropFlagsSublayer     = 1 << 9,
  MWMutatedPropFlagsSubview      = 1 << 10,
  MWMutatedPropFlagsGesture      = 1 << 11,
};

/// Safely reads React Native's `nativeID` (`nativeId` on Fabric RCTViewComponentView)
/// without depending on private React C++ headers.
FOUNDATION_EXPORT NSString * _Nullable MWReactNativeIdForView(UIView *view);

/// Safely reads `attributedText` from Fabric `RCTParagraphComponentView` (or `UILabel`)
/// for pixel-accurate centered text ink-edge alignment during shared-element flight.
FOUNDATION_EXPORT NSAttributedString * _Nullable MWReactAttributedTextForView(UIView *view);

/// Safely unwraps the underlying `UIScrollView` inside a Fabric `RCTScrollViewComponentView`.
FOUNDATION_EXPORT UIScrollView * _Nullable MWReactInnerScrollViewForView(UIView *view);

/// Returns YES when `gesture` is React Native's internal touch/pointer handler
/// (e.g. `RCTSurfaceTouchHandler` / `RCTTouchHandler` / `RCTSurfacePointerHandler`)
/// so native pull gestures can recognize simultaneously without stalling on initial touch.
FOUNDATION_EXPORT BOOL MWReactIsTouchHandlerGesture(UIGestureRecognizer * _Nullable gesture);

/// Cancels and resets an active React Native touch/pointer handler recognizer cleanly
/// (matching `RNSScreen.mm`'s `setEnabled:NO -> setEnabled:YES -> reset` sequence).
FOUNDATION_EXPORT void MWCancelAndResetTouchHandlerGesture(UIGestureRecognizer * _Nullable gesture);

/// Installs the one-time `RCTViewComponentView.prepareForRecycle` cleanup hook and records
/// which native properties were mutated on `view` so they are restored before view recycling.
FOUNDATION_EXPORT void MWMarkViewMutated(UIView * _Nullable view, MWMutatedPropFlags flags);

/// Tags an animator-owned sublayer / subview / gesture recognizer so `prepareForRecycle`
/// automatically detaches it if Fabric recycles the host view before JS cleanup fires.
FOUNDATION_EXPORT void MWMarkObjectOwnedByAnimator(id _Nullable object);

/// Restores all recorded native mutations on `view` immediately and clears its mutation record.
FOUNDATION_EXPORT void MWRestoreMutatedView(UIView * _Nullable view);

NS_ASSUME_NONNULL_END
