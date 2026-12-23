#import <React/RCTBridgeModule.h>
#import <React/RCTEventEmitter.h>
#import "MixWaveAuraViewLookup.h"

@protocol MWReactViewIntrospection <NSObject>
@optional
- (nullable NSString *)nativeId;
- (nullable NSString *)nativeID;
- (nullable NSAttributedString *)attributedText;
- (nullable UIScrollView *)scrollView;
@end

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

UIScrollView * _Nullable MWReactInnerScrollViewForView(UIView *view) {
  if (!view) return nil;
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
  for (UIView *subview in view.subviews) {
    if ([subview isKindOfClass:[UIScrollView class]]) {
      return (UIScrollView *)subview;
    }
  }
  return nil;
}

@interface RCT_EXTERN_MODULE(MixWaveAuraPlayer, RCTEventEmitter)

RCT_EXTERN_METHOD(configureAuraPlayerHost:(NSDictionary *)config)
RCT_EXTERN_METHOD(setAuraPlayerExpanded:(BOOL)expanded animated:(BOOL)animated)
RCT_EXTERN_METHOD(configureClassicPlayerPull:(BOOL)enabled modalBlocked:(BOOL)modalBlocked)

@end
