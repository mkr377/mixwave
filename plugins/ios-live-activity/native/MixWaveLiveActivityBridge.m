#import <React/RCTBridgeModule.h>
#import <React/RCTEventEmitter.h>

@interface RCT_EXTERN_MODULE(MixWaveLiveActivity, RCTEventEmitter)

RCT_EXTERN_METHOD(updateNowPlaying:(NSDictionary *)payload)
RCT_EXTERN_METHOD(endActivity)

@end
