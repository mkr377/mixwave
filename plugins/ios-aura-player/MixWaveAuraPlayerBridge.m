#import <QuartzCore/QuartzCore.h>
#import <React/RCTBridgeModule.h>
#import <React/RCTEventEmitter.h>
#import <objc/runtime.h>
#import "MixWaveAuraViewLookup.h"

@protocol MWReactViewIntrospection <NSObject>
@optional
- (nullable NSString *)nativeId;
- (nullable NSString *)nativeID;
- (nullable NSAttributedString *)attributedText;
- (nullable UIScrollView *)scrollView;
- (void)reset;
@end

static const void *kMWMutatedFlagsKey = &kMWMutatedFlagsKey;
static const void *kMWAnimatorOwnedKey = &kMWAnimatorOwnedKey;

static BOOL MWIsObjectOwnedByAnimator(id _Nullable object) {
  if (!object) return NO;
  return [objc_getAssociatedObject(object, kMWAnimatorOwnedKey) boolValue];
}

void MWMarkObjectOwnedByAnimator(id _Nullable object) {
  if (!object) return;
  objc_setAssociatedObject(object, kMWAnimatorOwnedKey, @YES, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
}

void MWRestoreMutatedView(UIView * _Nullable view) {
  if (!view) return;
  NSNumber *boxed = objc_getAssociatedObject(view, kMWMutatedFlagsKey);
  if (!boxed) return;
  MWMutatedPropFlags flags = (MWMutatedPropFlags)[boxed unsignedIntegerValue];
  objc_setAssociatedObject(view, kMWMutatedFlagsKey, nil, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
  if (flags == 0) return;

  [CATransaction begin];
  [CATransaction setDisableActions:YES];

  if (flags & MWMutatedPropFlagsSublayer) {
    NSArray<CALayer *> *sublayers = [view.layer.sublayers copy];
    for (CALayer *layer in sublayers) {
      if (MWIsObjectOwnedByAnimator(layer)) {
        [layer removeFromSuperlayer];
      }
    }
  }
  if (flags & MWMutatedPropFlagsSubview) {
    NSArray<UIView *> *subviews = [view.subviews copy];
    for (UIView *subview in subviews) {
      if (MWIsObjectOwnedByAnimator(subview)) {
        [subview removeFromSuperview];
      }
    }
  }
  if (flags & MWMutatedPropFlagsGesture) {
    NSArray<UIGestureRecognizer *> *recognizers = [view.gestureRecognizers copy];
    for (UIGestureRecognizer *gr in recognizers) {
      if (MWIsObjectOwnedByAnimator(gr)) {
        [view removeGestureRecognizer:gr];
      }
    }
  }
  if (flags & MWMutatedPropFlagsMask) {
    view.layer.mask = nil;
  }
  if (flags & MWMutatedPropFlagsAlpha) {
    view.alpha = 1.0;
    view.layer.opacity = 1.0;
  }
  if (flags & MWMutatedPropFlagsHidden) {
    view.hidden = NO;
  }
  if (flags & MWMutatedPropFlagsTransform) {
    view.transform = CGAffineTransformIdentity;
    view.layer.transform = CATransform3DIdentity;
  }
  if (flags & MWMutatedPropFlagsLayerZ) {
    view.layer.zPosition = 0.0;
  }
  if (flags & MWMutatedPropFlagsShadow) {
    view.layer.shadowOpacity = 0.0;
    view.layer.shadowPath = nil;
  }
  if (flags & MWMutatedPropFlagsCornerRadius) {
    view.layer.cornerRadius = 0.0;
    if (@available(iOS 13.0, *)) {
      view.layer.cornerCurve = kCACornerCurveContinuous;
    }
  }
  if (flags & MWMutatedPropFlagsClipsBounds) {
    view.clipsToBounds = NO;
    view.layer.masksToBounds = NO;
  }
  if (flags & MWMutatedPropFlagsBgColor) {
    view.backgroundColor = nil;
    view.layer.backgroundColor = nil;
  }

  [CATransaction commit];
}

static IMP sOriginalPrepareForRecycleIMP = NULL;

static void MWPrepareForRecycleSwizzled(id self, SEL _cmd) {
  if ([self isKindOfClass:[UIView class]]) {
    MWRestoreMutatedView((UIView *)self);
  }
  if (sOriginalPrepareForRecycleIMP) {
    ((void (*)(id, SEL))sOriginalPrepareForRecycleIMP)(self, _cmd);
  }
}

static void MWInstallPrepareForRecycleHookIfNeeded(void) {
  static dispatch_once_t onceToken;
  dispatch_once(&onceToken, ^{
    Class viewClass = NSClassFromString(@"RCTViewComponentView");
    if (!viewClass) return;
    SEL sel = NSSelectorFromString(@"prepareForRecycle");
    Method method = class_getInstanceMethod(viewClass, sel);
    if (!method) return;
    sOriginalPrepareForRecycleIMP = method_setImplementation(method, (IMP)MWPrepareForRecycleSwizzled);
  });
}

void MWMarkViewMutated(UIView * _Nullable view, MWMutatedPropFlags flags) {
  if (!view || flags == 0) return;
  MWInstallPrepareForRecycleHookIfNeeded();
  NSNumber *existing = objc_getAssociatedObject(view, kMWMutatedFlagsKey);
  MWMutatedPropFlags merged = (existing ? (MWMutatedPropFlags)[existing unsignedIntegerValue] : (MWMutatedPropFlags)0) | flags;
  objc_setAssociatedObject(view, kMWMutatedFlagsKey, @(merged), OBJC_ASSOCIATION_RETAIN_NONATOMIC);
}

NSString * _Nullable MWReactNativeIdForView(UIView *view) {
  if (!view) return nil;
  id<MWReactViewIntrospection> target = (id<MWReactViewIntrospection>)view;
  if ([view respondsToSelector:@selector(nativeId)]) {
    NSString *nid = [target nativeId];
    if (nid.length > 0) return nid;
  }
  if ([view respondsToSelector:@selector(nativeID)]) {
    NSString *nid = [target nativeID];
    if (nid.length > 0) return nid;
  }
  if (view.accessibilityIdentifier.length > 0) {
    return view.accessibilityIdentifier;
  }
  return nil;
}

NSAttributedString * _Nullable MWReactAttributedTextForView(UIView *view) {
  if (!view) return nil;
  if ([view isKindOfClass:[UILabel class]]) {
    return ((UILabel *)view).attributedText;
  }
  id<MWReactViewIntrospection> target = (id<MWReactViewIntrospection>)view;
  if ([view respondsToSelector:@selector(attributedText)]) {
    id result = [target attributedText];
    if ([result isKindOfClass:[NSAttributedString class]]) {
      return (NSAttributedString *)result;
    }
  }
  return nil;
}

static UIScrollView * _Nullable MWFindScrollViewRecursive(UIView *view, int depth) {
  if (!view || depth < 0) return nil;
  if ([view isKindOfClass:[UIScrollView class]]) {
    return (UIScrollView *)view;
  }
  id<MWReactViewIntrospection> target = (id<MWReactViewIntrospection>)view;
  if ([view respondsToSelector:@selector(scrollView)]) {
    id result = [target scrollView];
    if ([result isKindOfClass:[UIScrollView class]]) {
      return (UIScrollView *)result;
    }
  }
  if (depth == 0) return nil;
  for (UIView *subview in view.subviews) {
    UIScrollView *hit = MWFindScrollViewRecursive(subview, depth - 1);
    if (hit) return hit;
  }
  return nil;
}

UIScrollView * _Nullable MWReactInnerScrollViewForView(UIView *view) {
  return MWFindScrollViewRecursive(view, 3);
}

BOOL MWReactIsTouchHandlerGesture(UIGestureRecognizer * _Nullable gesture) {
  if (!gesture) return NO;
  NSString *className = NSStringFromClass([gesture class]);
  return [className containsString:@"TouchHandler"] ||
         [className containsString:@"PointerHandler"];
}

void MWCancelAndResetTouchHandlerGesture(UIGestureRecognizer * _Nullable gesture) {
  if (!gesture) return;
  gesture.enabled = NO;
  gesture.enabled = YES;
  if ([gesture respondsToSelector:@selector(reset)]) {
    [(id<MWReactViewIntrospection>)gesture reset];
  }
}

@interface RCT_EXTERN_MODULE(MixWaveAuraPlayer, RCTEventEmitter)

RCT_EXTERN_METHOD(configureAuraPlayerHost:(NSDictionary *)config)
RCT_EXTERN_METHOD(setAuraPlayerExpanded:(BOOL)expanded animated:(BOOL)animated)
RCT_EXTERN_METHOD(configureClassicPlayerPull:(BOOL)enabled modalBlocked:(BOOL)modalBlocked)

@end
