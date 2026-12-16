#include "word_document_encoding.hpp"
#include <atomic>

dispatch_queue_t wordEncodingQueue(){
    static dispatch_queue_t queue=dispatch_queue_create("app.equationlab.word.encoding",
        dispatch_queue_attr_make_with_qos_class(DISPATCH_QUEUE_SERIAL,QOS_CLASS_USER_INITIATED,0));
    return queue;
}

namespace {
// Even rapid supersession cannot queue an unbounded number of raw snapshots.
std::atomic<NSUInteger> queuedBytes{0};
}

@interface ELWordPayload ()
@property(atomic,readwrite,strong) NSString* value;
@property(atomic,readwrite) NSUInteger retainedBytes;
@property(nonatomic,copy) NSString*(^producer)(void);
@end

@implementation ELWordPayload
+ (instancetype)encodeBytes:(NSUInteger)bytes using:(NSString*(^)(void))producer {
    if(bytes>MaxWordXMLBytes)return nil;
    if(queuedBytes.fetch_add(bytes)>MaxWordXMLBytes-bytes){
        queuedBytes.fetch_sub(bytes);return nil;
    }
    ELWordPayload* payload=[ELWordPayload new];
    payload->_inputBytes=bytes;payload.retainedBytes=bytes;
    payload.producer=producer;
    // Keep the input in the snapshot, not in the dispatch block. Discarding
    // a cancelled snapshot frees its bytes even behind a lengthy deflate.
    __weak ELWordPayload* weak=payload;
    dispatch_async(wordEncodingQueue(),^{
        @autoreleasepool {
            ELWordPayload* current=weak;
            if(!current)return;
            current.value=current.producer();
            current.retainedBytes=[current.value lengthOfBytesUsingEncoding:NSUTF8StringEncoding];
            current.producer=nil;
            queuedBytes.fetch_sub(bytes);
        }
    });
    return payload;
}
- (void)dealloc {
    if(_producer)queuedBytes.fetch_sub(_inputBytes);
}
@end
