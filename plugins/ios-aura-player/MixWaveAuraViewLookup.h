#import <UIKit/UIKit.h>

NS_ASSUME_NONNULL_BEGIN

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

NS_ASSUME_NONNULL_END
