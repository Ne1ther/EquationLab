#pragma once
#import <Foundation/Foundation.h>

// Producers (including each stripped range) run before their consumers on
// this FIFO. The main thread never waits on a worker or a dispatch group.
dispatch_queue_t wordEncodingQueue();
constexpr NSUInteger MaxWordXMLBytes=128*1024*1024;
constexpr NSUInteger MaxWordPackedBytes=34000000;

@protocol ELWordQueuedRequest
@property(nonatomic,copy) BOOL(^maySend)(void);
@end

@interface ELWordPayload : NSObject
@property(atomic,readonly,strong) NSString* value;
@property(nonatomic,readonly) NSUInteger inputBytes;
@property(atomic,readonly) NSUInteger retainedBytes;
+ (instancetype)encodeBytes:(NSUInteger)bytes using:(NSString*(^)(void))producer;
@end

inline BOOL hasWordXML(id value){
    return [value isKindOfClass:NSString.class]||[value isKindOfClass:ELWordPayload.class];
}
inline NSString* wordXML(id value){
    if([value isKindOfClass:NSString.class])return value;
    return [value isKindOfClass:ELWordPayload.class]?[(ELWordPayload*)value value]:nil;
}
