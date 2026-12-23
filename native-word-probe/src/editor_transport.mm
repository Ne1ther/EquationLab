#include "editor_transport.hpp"
#include "native_poll.hpp"
#include "word_open_retry.hpp"
#include "word_document_encoding.hpp"
#include "word_document_requests.hpp"
#include "word_host_pump.hpp"
#include "diagnostics.hpp"
#import <AppKit/AppKit.h>
#import <Foundation/Foundation.h>
#include <mach-o/dyld.h>
#include <string>
#include <vector>
#include <atomic>
#include <chrono>
#include <cerrno>
#include <algorithm>
#include <CommonCrypto/CommonDigest.h>
#include <os/log.h>

NSDictionary* EquationLabCapturedDocumentContext();
void EquationLabDiscardDocumentParts();
BOOL EquationLabDocumentContextIsPendingSelection(NSDictionary* context);
void EquationLabConsumeDocumentSelection(NSDictionary* context);
void EquationLabSetNavigationTarget(std::int32_t index);
std::int32_t EquationLabNewDocumentToken();
BOOL EquationLabArmDocumentActivationAnchor(NSDictionary* context);
NSDictionary* EquationLabTakeDocumentActivationAnchor();
void EquationLabClearDocumentActivationAnchor();
BOOL EquationLabActivationAnchorIsPending();
NSDictionary* EquationLabTakePreCapturedDocumentActivation();
BOOL EquationLabPreCapturedActivationIsPending();

namespace {
constexpr NSUInteger MaxBlob=16*1024*1024;
constexpr NSUInteger MaxResponse=46*1024*1024;
constexpr NSUInteger MaxCataloguePart=16*1024*1024;
constexpr NSUInteger MaxCatalogueBytes=128*1024*1024;
constexpr NSUInteger MaxCatalogueParts=256;
constexpr NSUInteger LegacyCataloguePart=1500000;
constexpr auto WrongThread=static_cast<bridge_probe::HResult>(0x8001010eu);
std::atomic<std::uint32_t> lastError{0};
// Counts/states only; never expose a document name, path, ticket or equation.
enum : std::uint32_t { CapturePending=1,CaptureReady=2,CaptureTimedOut=3,CaptureSuperseded=4,CaptureRejected=5 };
std::atomic<std::uint32_t> lastCaptureState{0};
// Diagnostic codes contain no equation, ticket, document name, or URL.
enum : std::uint32_t { NetworkFailure=1,InvalidReply=2,LaunchFailure=3,Expired=4,ApplyFailure=5 };
NSDate* documentCapturedAt;
void logOpenPhase(const char* phase,CFAbsoluteTime started){
    static os_log_t logger=os_log_create("app.equationlab.mac","WordHostPerformance");
    os_log_info(logger,"word_open phase=%{public}s elapsed_ms=%.2f",phase,(CFAbsoluteTimeGetCurrent()-started)*1000);
}
void logCataloguePhase(const char* phase,NSUInteger ordinal,NSUInteger bytes,NSUInteger queued,NSInteger errorCode=0){
    static os_log_t logger=os_log_create("app.equationlab.mac","WordHostPerformance");
    os_log_info(logger,"WordHostCatalogue phase=%{public}s ordinal=%lu bytes=%lu queued=%lu error=%ld",
                phase,static_cast<unsigned long>(ordinal),static_cast<unsigned long>(bytes),
                static_cast<unsigned long>(queued),static_cast<long>(errorCode));
}
NSString* nativeDigest(NSData* data){
    unsigned char digest[CC_SHA256_DIGEST_LENGTH];CC_SHA256(data.bytes,static_cast<CC_LONG>(data.length),digest);
    NSMutableString* hex=[NSMutableString stringWithCapacity:64];for(auto value:digest)[hex appendFormat:@"%02x",value];return hex;
}
void launchEquationLabURL(NSWorkspace* workspace,NSURL* url,void(^completion)(NSError*),NSArray<NSRunningApplication*>* runningApplications=nil,NSApplication* activationSource=nil){
    // Target the shipping application's stable identity. The scheme's default
    // handler may still point at an older development app with a different ID.
    // Reuse the running copy. LaunchServices can otherwise start the older
    // /Applications copy while a newly opened build owns the edit window.
    NSArray<NSRunningApplication*>* running=runningApplications?:[NSRunningApplication runningApplicationsWithBundleIdentifier:@"app.equationlab.mac"];
    NSURL* applicationURL=nil;
    for(NSRunningApplication* app in running.reverseObjectEnumerator)if(!app.terminated&&app.bundleURL){applicationURL=app.bundleURL;break;}
    if(!applicationURL)applicationURL=[workspace URLForApplicationWithBundleIdentifier:@"app.equationlab.mac"];
    if(!applicationURL){completion([NSError errorWithDomain:@"NativeEquationTransport" code:LaunchFailure userInfo:nil]);return;}
    // The App reveals its retained editor only after this ticket's content
    // has been accepted. Activating here would flash the previous equation
    // first and then activate the same window a second time from Swift.
    NSWorkspaceOpenConfiguration* config=[NSWorkspaceOpenConfiguration configuration];config.activates=NO;
    // macOS 14+ treats activation as a cooperative request. Give the App
    // permission while Word still owns focus; it activates only after the
    // selected formula is ready. A service-only wake must not hand off focus.
    NSApplication* source=activationSource?:NSApp;
    if(source.isActive&&[url.scheme isEqualToString:@"equationlab"]&&([url.host isEqualToString:@"word-edit"]||[url.host isEqualToString:@"word-tool"]))
        [source yieldActivationToApplicationWithBundleIdentifier:@"app.equationlab.mac"];
    [workspace openURLs:@[url] withApplicationAtURL:applicationURL configuration:config completionHandler:^(NSRunningApplication* app,NSError* error){
        NSError* rawError=error?:(!app?[NSError errorWithDomain:@"NativeEquationTransport" code:LaunchFailure userInfo:nil]:nil);
        if(rawError){
            static os_log_t logger=os_log_create("app.equationlab.mac","WordHostLaunch");
            // Keep the original LaunchServices error domain/code for diagnosis.
            // Never log the URL, ticket, document, or NSError userInfo.
            os_log_error(logger,"word_launch failed domain=%{public}@ code=%ld",rawError.domain,(long)rawError.code);
            NSError* reported=[NSError errorWithDomain:@"NativeEquationTransport" code:LaunchFailure userInfo:@{NSUnderlyingErrorKey:rawError,@"retryable":@YES}];
            completion(reported);
        }else completion(nil);
    }];
}
bool nativeValid(NSData* data) {
    if(data.length<29||data.length>MaxBlob)return false;
    auto* b=static_cast<const std::uint8_t*>(data.bytes);
    auto size=static_cast<std::uint32_t>(b[8])|(static_cast<std::uint32_t>(b[9])<<8)|(static_cast<std::uint32_t>(b[10])<<16)|(static_cast<std::uint32_t>(b[11])<<24);
    return b[0]==28&&b[1]==0&&size==data.length-28;
}
bool inWord(){std::uint32_t n=0;_NSGetExecutablePath(nullptr,&n);std::vector<char> path(n+1);return _NSGetExecutablePath(path.data(),&n)==0&&std::string(path.data()).ends_with("/Contents/MacOS/Microsoft Word");}
bool retainedOwnerEditingAllowed(bool wordHost,std::uint64_t owner,std::uint64_t liveOwner,NSString* documentRequestId){
    // A direct OLE verb already supplies the precise live client site. Missing
    // optional document metadata must not turn that object into a dead image.
    // Selector/navigation requests still require their document/SHA binding.
    return wordHost&&owner!=0&&owner==liveOwner&&documentRequestId.length==0;
}
}

typedef void(^ProbeReply)(NSDictionary*,NSError*);
@class ProbeHttpSession;
@interface ProbeJsonRequest : NSObject <NSURLSessionDataDelegate,ELWordQueuedRequest>
@property(nonatomic,strong) ProbeHttpSession* client;
@property(nonatomic,strong) NSURLSessionDataTask* task;
@property(nonatomic,strong) NSMutableData* response;
@property(nonatomic,copy) ProbeReply completion;
@property(nonatomic,copy) BOOL(^maySend)(void);
@property(atomic,copy) NSDictionary* pendingBody;
@property(nonatomic) BOOL statusValid;
@property(nonatomic) NSInteger statusCode;
@property(nonatomic) BOOL cancelled;
@property(nonatomic) BOOL measureOpen;
@property(nonatomic,strong) NSDate* requestStartedAt;
- (instancetype)initWithURL:(NSURL*)url body:(NSDictionary*)body completion:(ProbeReply)completion;
- (instancetype)initWithURL:(NSURL*)url jsonBody:(NSData*)body completion:(ProbeReply)completion;
- (void)cancel;
@end
@interface ProbeHttpSession : NSObject <NSURLSessionDataDelegate>
@property(nonatomic,strong) NSURLSession* session;
@property(nonatomic,strong) NSMutableDictionary<NSNumber*,ProbeJsonRequest*>* requests;
+ (instancetype)forURL:(NSURL*)url;
@end
@implementation ProbeHttpSession
- (instancetype)initForInsertionOpen:(BOOL)insertion {if((self=[super init])){
    _requests=[NSMutableDictionary dictionary];
    NSURLSessionConfiguration* config=NSURLSessionConfiguration.ephemeralSessionConfiguration;
    config.URLCache=nil;config.HTTPCookieStorage=nil;config.URLCredentialStorage=nil;
    config.requestCachePolicy=NSURLRequestReloadIgnoringLocalCacheData;
    // A cold saved-document parse can outlast a control packet. The resource
    // timeout belongs to the session, so isolate it from polls, ACKs and edits.
    config.timeoutIntervalForRequest=insertion?30:10;
    config.timeoutIntervalForResource=insertion?35:15;
    // Leave room for acknowledgements and cancellation beside 16 long polls.
    config.HTTPMaximumConnectionsPerHost=20;
    _session=[NSURLSession sessionWithConfiguration:config delegate:self delegateQueue:NSOperationQueue.mainQueue];
}return self;}
+ (instancetype)forURL:(NSURL*)url {
    if([url.path isEqual:@"/api/native-insert-open"]){
        static ProbeHttpSession* client;static dispatch_once_t once;
        dispatch_once(&once,^{client=[[ProbeHttpSession alloc] initForInsertionOpen:YES];});return client;
    }
    static ProbeHttpSession* client;static dispatch_once_t once;
    dispatch_once(&once,^{client=[[ProbeHttpSession alloc] initForInsertionOpen:NO];});return client;
}
- (void)URLSession:(NSURLSession*)session task:(NSURLSessionTask*)task willPerformHTTPRedirection:(NSHTTPURLResponse*)response newRequest:(NSURLRequest*)request completionHandler:(void(^)(NSURLRequest*))completionHandler {completionHandler(nil);}
- (void)URLSession:(NSURLSession*)session dataTask:(NSURLSessionDataTask*)task didReceiveResponse:(NSURLResponse*)response completionHandler:(void(^)(NSURLSessionResponseDisposition))completionHandler {
    ProbeJsonRequest* request=self.requests[@(task.taskIdentifier)];
    if(request)[request URLSession:session dataTask:task didReceiveResponse:response completionHandler:completionHandler];else completionHandler(NSURLSessionResponseCancel);
}
- (void)URLSession:(NSURLSession*)session dataTask:(NSURLSessionDataTask*)task didReceiveData:(NSData*)data {[self.requests[@(task.taskIdentifier)] URLSession:session dataTask:task didReceiveData:data];}
- (void)URLSession:(NSURLSession*)session task:(NSURLSessionTask*)task didFinishCollectingMetrics:(NSURLSessionTaskMetrics*)metrics {
    (void)session;
    ProbeJsonRequest* request=self.requests[@(task.taskIdentifier)];
    if(!request.measureOpen||!request.requestStartedAt)return;
    NSURLSessionTaskTransactionMetrics* transaction=metrics.transactionMetrics.lastObject;
    NSDate* start=transaction.responseStartDate;NSDate* end=transaction.responseEndDate;NSDate* now=NSDate.date;
    const double firstMs=start?[start timeIntervalSinceDate:request.requestStartedAt]*1000.0:-1.0;
    const double endMs=end?[end timeIntervalSinceDate:request.requestStartedAt]*1000.0:-1.0;
    const double callbackLagMs=end?[now timeIntervalSinceDate:end]*1000.0:-1.0;
    static os_log_t logger=os_log_create("app.equationlab.mac","WordHostPerformance");
    os_log_info(logger,"word_open_http response_start_ms=%.3f response_end_ms=%.3f metrics_callback_lag_ms=%.3f",firstMs,endMs,callbackLagMs);
}
- (void)URLSession:(NSURLSession*)session task:(NSURLSessionTask*)task didCompleteWithError:(NSError*)error {
    ProbeJsonRequest* request=self.requests[@(task.taskIdentifier)];[self.requests removeObjectForKey:@(task.taskIdentifier)];
    [request URLSession:session task:task didCompleteWithError:error];
}
@end
static NSURLRequest* jsonRequest(NSURL* url,NSData* data,int waitMs=0){
    if(!data.length)return nil;
    NSMutableURLRequest* request=[NSMutableURLRequest requestWithURL:url];
    request.HTTPMethod=@"POST";[request setValue:@"application/json" forHTTPHeaderField:@"Content-Type"];
    if(waitMs>0)request.timeoutInterval=5.0+waitMs/1000.0;
    request.HTTPBody=data;
    return [request copy];
}
static NSURLRequest* documentRequest(NSURL* url,NSDictionary* snapshot){
    dispatch_assert_queue(wordEncodingQueue());
    NSMutableDictionary* body=[snapshot mutableCopy];
    NSData* native=body[@"native"];
    if(native)body[@"native"]=[native base64EncodedStringWithOptions:0];
    if(body[@"document"]){
        NSMutableDictionary* document=[body[@"document"] mutableCopy];
        NSString* xml=wordXML(document[@"ooxml"]);
        if(!xml)return nil;
        document[@"ooxml"]=xml;
        [document removeObjectForKey:@"captureToken"];
        body[@"document"]=document;
    }
    return jsonRequest(url,[NSJSONSerialization dataWithJSONObject:body options:NSJSONWritingWithoutEscapingSlashes error:nullptr]);
}

@implementation ProbeJsonRequest
- (void)start:(NSURLRequest*)request {
    NSAssert(NSThread.isMainThread,@"HTTP task registration must be on the owner thread");
    if(self.cancelled)return;
    BOOL valid=request&&(!self.maySend||self.maySend());
    self.maySend=nil;
    if(!valid){
        ProbeReply reply=self.completion;self.completion=nil;
        if(reply)reply(nil,[NSError errorWithDomain:@"NativeEquationTransport" code:InvalidReply userInfo:nil]);
        return;
    }
    _response=[NSMutableData data];
    _measureOpen=[request.URL.path isEqualToString:@"/api/native-open"];
    if(_measureOpen)_requestStartedAt=NSDate.date;
    _client=[ProbeHttpSession forURL:request.URL];
    _task=[_client.session dataTaskWithRequest:request];_client.requests[@(_task.taskIdentifier)]=self;[_task resume];
}
- (instancetype)initWithURL:(NSURL*)url body:(NSDictionary*)body completion:(ProbeReply)completion {
    if(!(self=[super init]))return nil;
    _completion=[completion copy];
    if(!body[@"document"]&&!body[@"native"]){
        // Keep small control packets independent of the document queue. In
        // particular a long poll or an ACK must not wait for XML compression.
        [self start:jsonRequest(url,[NSJSONSerialization dataWithJSONObject:body options:0 error:nullptr],[body[@"waitMs"] intValue])];
        return self;
    }
    NSMutableDictionary* snapshot=[body mutableCopy];
    if(body[@"document"])snapshot[@"document"]=[body[@"document"] copy];
    if(body[@"native"])snapshot[@"native"]=[body[@"native"] copy];
    self.pendingBody=snapshot;
    dispatch_async(wordEncodingQueue(),^{
        @autoreleasepool {
            NSDictionary* input=self.pendingBody;self.pendingBody=nil;
            if(!input)return;
            NSURLRequest* packet=documentRequest(url,input);
            dispatch_async(dispatch_get_main_queue(),^{[self start:packet];});
        }
    });
    return self;
}
- (instancetype)initWithURL:(NSURL*)url jsonBody:(NSData*)body completion:(ProbeReply)completion {
    if((self=[super init])){
        _completion=[completion copy];[self start:jsonRequest(url,body)];
    }
    return self;
}
- (void)cancel {
    self.cancelled=YES;self.completion=nil;self.maySend=nil;self.pendingBody=nil;
    if(self.task){
        [self.task cancel];[self.client.requests removeObjectForKey:@(self.task.taskIdentifier)];
    }
    self.response=nil;self.task=nil;self.client=nil;
}
- (void)URLSession:(NSURLSession*)session task:(NSURLSessionTask*)task willPerformHTTPRedirection:(NSHTTPURLResponse*)response newRequest:(NSURLRequest*)request completionHandler:(void(^)(NSURLRequest*))completionHandler {
    (void)session;(void)task;(void)response;(void)request;completionHandler(nil);
}
- (void)URLSession:(NSURLSession*)session dataTask:(NSURLSessionDataTask*)task didReceiveResponse:(NSURLResponse*)response completionHandler:(void(^)(NSURLSessionResponseDisposition))completionHandler {
    (void)session;(void)task;
    self.statusCode=[response isKindOfClass:NSHTTPURLResponse.class]?((NSHTTPURLResponse*)response).statusCode:0;
    self.statusValid=self.statusCode==200;
    if(response.expectedContentLength>static_cast<long long>(MaxResponse))self.statusValid=NO;
    completionHandler(self.statusValid?NSURLSessionResponseAllow:NSURLSessionResponseCancel);
}
- (void)URLSession:(NSURLSession*)session dataTask:(NSURLSessionDataTask*)task didReceiveData:(NSData*)data {
    (void)session;(void)task;
    if(data.length>MaxResponse||self.response.length>MaxResponse-data.length){self.statusValid=NO;[self.task cancel];return;}
    [self.response appendData:data];
}
- (void)URLSession:(NSURLSession*)session task:(NSURLSessionTask*)task didCompleteWithError:(NSError*)error {
    (void)task;ProbeReply callback=self.completion;self.completion=nil;
    if(self.measureOpen&&self.requestStartedAt){
        static os_log_t logger=os_log_create("app.equationlab.mac","WordHostPerformance");
        os_log_info(logger,"word_open_http completion_callback_ms=%.3f",[NSDate.date timeIntervalSinceDate:self.requestStartedAt]*1000.0);
    }
    NSDictionary* json=nil;
    if(!error&&self.statusValid){id parsed=[NSJSONSerialization JSONObjectWithData:self.response options:0 error:&error];if([parsed isKindOfClass:NSDictionary.class])json=parsed;}
    if(self.statusCode>=400)error=[NSError errorWithDomain:@"NativeEquationHTTP" code:self.statusCode userInfo:nil];
    if(!json&&!error)error=[NSError errorWithDomain:@"NativeEquationTransport" code:InvalidReply userInfo:nil];
    self.response=nil;self.task=nil;self.client=nil;
    if(callback&&!self.cancelled)callback(json,error);
}
@end

id EquationLabTransportRequest(NSString* path,NSDictionary* body,void(^completion)(NSDictionary*,NSError*)) {
    return [[ProbeJsonRequest alloc] initWithURL:[NSURL URLWithString:[@"http://127.0.0.1:37952" stringByAppendingString:path]] body:body completion:completion];
}
void EquationLabTransportLaunch(NSString* url,void(^completion)(NSError*)) {
    launchEquationLabURL(NSWorkspace.sharedWorkspace,[NSURL URLWithString:url],completion);
}

@interface ProbeEditState : NSObject
@property(nonatomic) std::uint64_t sessionId;
@property(nonatomic) CFAbsoluteTime started;
@property(nonatomic,strong) NSString* ticket;
@property(nonatomic,strong) NSString* launchURL;
@property(nonatomic) NSUInteger launchAttempts;
@property(nonatomic,strong) NSString* documentRequestId;
@property(nonatomic,strong) NSString* toolIntent;
@property(nonatomic,strong) NSDictionary* deferredReopenTool;
@property(nonatomic,strong) ProbeJsonRequest* request;
@property(nonatomic,strong) NSDate* expires;
@property(nonatomic) NSUInteger failures;
@property(nonatomic) BOOL terminal;
@property(nonatomic) BOOL opening;
@property(nonatomic,strong) NSData* openNative;
@property(nonatomic,strong) NSDictionary* documentContext;
@property(nonatomic,strong) NSDictionary* bindingContext;
@property(nonatomic,strong) NSDate* documentDeadline;
@property(nonatomic) NSUInteger captureGeneration;
@property(nonatomic,strong) NSString* attemptedDocumentKey;
@property(nonatomic,strong) NSString* openDigest;
@property(nonatomic) std::uint64_t ownerIdentity;
@property(nonatomic) std::uint64_t documentEpoch;
@property(nonatomic) std::int32_t editGeneration;
@property(nonatomic) BOOL awaitingDocument;
@property(nonatomic) BOOL enrichingDocument;
@property(nonatomic) BOOL enrichmentStarted;
@property(nonatomic,strong) ProbeJsonRequest* enrichmentRequest;
@property(nonatomic) BOOL rebindingDocument;
@property(nonatomic,strong) ProbeJsonRequest* rebindRequest;
@property(nonatomic,strong) NSDictionary* deferredTarget;
@property(nonatomic,strong) NSDictionary* retainedActivationBinding;
@property(nonatomic) BOOL cataloguePreview;
@property(nonatomic) BOOL compressedCatalogue;
@property(nonatomic) BOOL encodingCataloguePart;
@property(nonatomic) NSUInteger catalogueBytes;
@property(nonatomic,strong) NSMutableArray<NSDictionary*>* catalogueParts;
@property(nonatomic,strong) ProbeJsonRequest* catalogueRequest;
@property(nonatomic) BOOL reopenRequested;
@property(nonatomic) std::uint64_t reopenActivation;
@property(nonatomic) BOOL ticketForwarded;
@property(nonatomic) BOOL applyingCommit;
@property(nonatomic) NSUInteger pollGeneration;
@property(nonatomic) NSUInteger pollSequence;
@property(nonatomic) BOOL pollScheduled;
@property(nonatomic) BOOL legacyPoll;
@property(nonatomic) BOOL legacyDocumentClaim;
@property(nonatomic) BOOL sawRebind;
@property(nonatomic) BOOL ticketConsumed;
@property(nonatomic) BOOL receiptClaimed;
@property(nonatomic) std::uint64_t activation;
@property(nonatomic) BOOL captureRequested;
@property(nonatomic) BOOL requiresDocumentCapture;
@property(nonatomic) BOOL preCapturedActivation;
@property(nonatomic) BOOL retryingLiveCapture;
@property(nonatomic) BOOL retainedOwnerOnly;
@property(nonatomic,strong) NSDictionary* activationBinding;
@property(nonatomic) NSUInteger captureAttempts;
@property(nonatomic,strong) NSDate* wakeDeadline;
@property(nonatomic) BOOL wakeAttempted;
@property(nonatomic) BOOL wakePending;
@property(nonatomic) NSUInteger openRetries;
@end
@implementation ProbeEditState
@end

// Only the latest activation can recover a cancelled ticket. The read may
// outlive its edit, but must not retain the poll, document or edit slot.
@interface ProbeReopenVerification : NSObject
@property(nonatomic,strong) ProbeJsonRequest* request;
@property(nonatomic,weak) ProbeEditState* edit;
@property(nonatomic) std::uint64_t ownerIdentity;
@property(nonatomic,copy) dispatch_block_t recover;
@end
@implementation ProbeReopenVerification
@end

static NSString* editorLaunchURL(ProbeEditState* state){
    NSString* url=[@"equationlab://word-edit/" stringByAppendingString:state.ticket];
    if([@[@"typography",@"spacing",@"export",@"numbering"] containsObject:state.toolIntent])url=[url stringByAppendingFormat:@"?tool=%@",state.toolIntent];
    if(state.documentRequestId.length)url=[url stringByAppendingFormat:@"%@request=%@",[url containsString:@"?"]?@"&":@"?",state.documentRequestId];
    return url;
}

@interface ProbeBackgroundSave : NSObject
@property(nonatomic,strong) NSString* ticket;
@property(nonatomic,strong) NSString* session;
@property(nonatomic,strong) NSData* native;
@property(nonatomic,strong) NSData* pdf;
@property(nonatomic,strong) NSString* expectedDigest;
@property(nonatomic,strong) NSDictionary* binding;
@property(nonatomic) bridge_probe::SizeL extent;
@property(nonatomic) std::int32_t index;
@property(nonatomic) BOOL claimed;
@property(nonatomic,strong) NSDictionary* numbering;
@property(nonatomic) NSUInteger numberingCursor;
@property(nonatomic) BOOL nativeApplied;
@property(nonatomic) BOOL displayOnlyNumbering;
@end
@implementation ProbeBackgroundSave
@end

@interface ProbeCaptureRequest : NSObject
@property(nonatomic,weak) ProbeEditState* state;
@property(nonatomic,strong) NSDictionary* binding;
@property(nonatomic) std::int32_t token;
@property(nonatomic) std::uint64_t activation;
@property(nonatomic) std::uint64_t epoch;
@property(nonatomic) NSUInteger serial;
@property(nonatomic) BOOL claimed;
@end
@implementation ProbeCaptureRequest
@end

@interface ProbeEditorTransport : NSObject
@property(nonatomic,strong) NSMutableDictionary<NSNumber*,ProbeEditState*>* edits;
@property(nonatomic,strong) NSString* baseURL;
@property(nonatomic) bridge_probe::LaunchEditorUrl launch;
@property(nonatomic) void* launchContext;
@property(nonatomic) std::uint32_t interval;
@property(nonatomic) BOOL applying;
@property(nonatomic,strong) ProbeBackgroundSave* backgroundSave;
@property(nonatomic) BOOL numberingSupportRegistered;
@property(nonatomic) BOOL numberingContextSupportRegistered;
@property(nonatomic) BOOL numberingExistingSupportRegistered;
@property(nonatomic,strong) NSDictionary* reopenToolHandoff;
@property(nonatomic,strong) ProbeReopenVerification* reopenVerification;
@property(nonatomic,strong) NSDictionary* testDocumentContext;
@property(nonatomic) std::uint64_t activation;
@property(nonatomic) std::uint64_t lastOwnerIdentity;
@property(nonatomic) std::uint64_t documentEpoch;
@property(nonatomic) std::int32_t cacheGeneration;
@property(nonatomic) NSUInteger documentBytes;
@property(nonatomic,strong) NSMutableDictionary<NSString*,NSDictionary*>* documentSnapshots;
@property(nonatomic,strong) NSMutableOrderedSet<NSString*>* documentSnapshotOrder;
@property(nonatomic,strong) NSMutableDictionary<NSNumber*,NSDictionary*>* ownerDocuments;
@property(nonatomic,strong) NSMutableOrderedSet<NSNumber*>* ownerDocumentOrder;
// These bounded records contain no XML, document name/path, or owner AddRef.
// A write keeps its live VBA anchor while invalidating every serialized XML.
@property(nonatomic,strong) NSMutableDictionary<NSNumber*,NSDictionary*>* ownerCaptureBindings;
@property(nonatomic,strong) NSMutableOrderedSet<NSNumber*>* ownerCaptureOrder;
@property(nonatomic,strong) ProbeCaptureRequest* captureRequest;
@property(nonatomic) NSUInteger captureSerial;
- (void)begin:(std::uint64_t)sessionId native:(NSData*)native;
- (void)openState:(ProbeEditState*)state;
- (BOOL)canEditRetainedOwner:(ProbeEditState*)state;
- (BOOL)openRetainedOwner:(ProbeEditState*)state;
- (BOOL)retryRejectedSavedCapture:(ProbeEditState*)state error:(NSError*)error;
- (void)applyDeferredReopenTool:(ProbeEditState*)state;
- (bridge_probe::HResult)completeCancelledState:(ProbeEditState*)state;
- (void)launchTicket:(ProbeEditState*)state;
- (void)openEditorURL:(NSString*)url completion:(void(^)(NSError*))completion;
- (void)poll:(ProbeEditState*)state;
- (void)deliverComplete:(NSDictionary*)json forState:(ProbeEditState*)current;
- (void)cleanup:(std::uint64_t)sessionId;
- (void)retireTicket:(NSString*)ticket state:(ProbeEditState*)state attempt:(NSUInteger)attempt;
- (void)fail:(ProbeEditState*)state code:(std::uint32_t)code;
- (void)failResult:(ProbeEditState*)state code:(std::uint32_t)code;
- (void)documentReady;
- (void)ackBackground:(ProbeBackgroundSave*)save ok:(BOOL)ok;
- (void)ackBackgroundUncertain:(ProbeBackgroundSave*)save;
- (BOOL)applyBackground:(std::uint64_t)sessionId native:(NSData*)native;
- (void)invalidateDocuments;
- (void)forgetOwner:(std::uint64_t)owner;
- (void)rememberDocument:(ProbeEditState*)state;
- (NSDictionary*)documentForOwner:(ProbeEditState*)state;
- (void)rememberCaptureOwner:(std::uint64_t)owner context:(NSDictionary*)context digest:(NSString*)digest;
- (void)requestCapture:(ProbeEditState*)state;
- (void)startDocumentRebind:(ProbeEditState*)state;
- (void)rebindDocument:(ProbeEditState*)state;
- (void)reportRebindFailure:(ProbeEditState*)state reason:(NSString*)reason;
- (void)stopCataloguePreview:(ProbeEditState*)state;
- (BOOL)captureFailed:(ProbeEditState*)state;
- (std::int32_t)takeCaptureRequest;
- (std::int32_t)finishCaptureRequest:(BOOL)success;
- (void)scheduleCaptureDeadline:(ProbeEditState*)state;
@end
static ProbeEditorTransport* transport=nil;
@implementation ProbeEditorTransport
- (instancetype)init {if((self=[super init])){_edits=[NSMutableDictionary dictionary];_baseURL=@"http://127.0.0.1:37952";_interval=150;
    _documentSnapshots=[NSMutableDictionary dictionary];_documentSnapshotOrder=[NSMutableOrderedSet orderedSet];_ownerDocuments=[NSMutableDictionary dictionary];_ownerDocumentOrder=[NSMutableOrderedSet orderedSet];
    _ownerCaptureBindings=[NSMutableDictionary dictionary];_ownerCaptureOrder=[NSMutableOrderedSet orderedSet];
    _cacheGeneration=bridge_probe::diagnosticValue(static_cast<std::uint32_t>(bridge_probe::Metric::EditGeneration));
}return self;}
- (void)clearCaptureRequest {
    if(self.captureRequest.claimed)EquationLabDiscardDocumentParts();
    self.captureRequest=nil;
}
- (void)invalidateDocuments {
    ++self.documentEpoch;self.documentBytes=0;[self.ownerDocuments removeAllObjects];[self.ownerDocumentOrder removeAllObjects];[self.documentSnapshots removeAllObjects];[self.documentSnapshotOrder removeAllObjects];
    [self clearCaptureRequest];
    for(ProbeEditState* state in self.edits.allValues){
        if(state.awaitingDocument)state.captureRequested=NO;
        if(state.cataloguePreview)[self stopCataloguePreview:state];
    }
    self.cacheGeneration=bridge_probe::diagnosticValue(static_cast<std::uint32_t>(bridge_probe::Metric::EditGeneration));
}
- (void)expireWrittenDocuments {
    if(self.cacheGeneration!=bridge_probe::diagnosticValue(static_cast<std::uint32_t>(bridge_probe::Metric::EditGeneration)))[self invalidateDocuments];
}
- (void)removeSnapshot:(NSString*)key {
    NSDictionary* snapshot=self.documentSnapshots[key];if(!snapshot)return;
    self.documentBytes-=[snapshot[@"bytes"] unsignedIntegerValue];[self.documentSnapshots removeObjectForKey:key];[self.documentSnapshotOrder removeObject:key];
    for(NSNumber* owner in self.ownerDocuments.allKeys)if([self.ownerDocuments[owner][@"snapshot"] isEqual:key]){[self.ownerDocuments removeObjectForKey:owner];[self.ownerDocumentOrder removeObject:owner];}
}
- (void)forgetCachedOwner:(std::uint64_t)owner {
    NSNumber* token=@(owner);NSString* key=self.ownerDocuments[token][@"snapshot"];[self.ownerDocuments removeObjectForKey:token];[self.ownerDocumentOrder removeObject:token];
    if(key){for(NSDictionary* binding in self.ownerDocuments.allValues)if([binding[@"snapshot"] isEqual:key])return;[self removeSnapshot:key];}
}
- (void)cancelReopenVerification {
    ProbeReopenVerification* pending=self.reopenVerification;
    self.reopenVerification=nil;
    [pending.request cancel];
}
- (void)forgetOwner:(std::uint64_t)owner {
    if(self.reopenVerification.ownerIdentity==owner)[self cancelReopenVerification];
    [self forgetCachedOwner:owner];NSNumber* key=@(owner);[self.ownerCaptureBindings removeObjectForKey:key];[self.ownerCaptureOrder removeObject:key];
    if(self.captureRequest.state.ownerIdentity==owner)[self clearCaptureRequest];
    if([self.reopenToolHandoff[@"owner"] unsignedLongLongValue]==owner)self.reopenToolHandoff=nil;
    for(ProbeEditState* state in self.edits.allValues)if(state.ownerIdentity==owner)state.deferredReopenTool=nil;
}
- (void)rememberCaptureOwner:(std::uint64_t)owner context:(NSDictionary*)context digest:(NSString*)digest {
    if(!owner||![context[@"identity"] isKindOfClass:NSString.class]||![context[@"snapshot"] isKindOfClass:NSNumber.class]||[context[@"snapshot"] intValue]<=0||![context[@"index"] isKindOfClass:NSNumber.class]||!digest)return;
    NSNumber* key=@(owner);self.ownerCaptureBindings[key]=@{@"identity":context[@"identity"],@"snapshot":context[@"snapshot"],@"index":context[@"index"],@"digest":digest};
    [self.ownerCaptureOrder removeObject:key];[self.ownerCaptureOrder addObject:key];
    while(self.ownerCaptureOrder.count>32)[self forgetOwner:[self.ownerCaptureOrder.firstObject unsignedLongLongValue]];
}
- (void)rememberDocument:(ProbeEditState*)state {
    [self expireWrittenDocuments];NSDictionary* context=state.documentContext;
    if([context[@"ooxml"] isKindOfClass:ELWordPayload.class]){
        NSString* xml=wordXML(context[@"ooxml"]);if(!xml)return;
        NSMutableDictionary* resolved=[context mutableCopy];resolved[@"ooxml"]=xml;context=resolved;
    }
    if(!state.ownerIdentity||state.documentEpoch!=self.documentEpoch||state.editGeneration!=self.cacheGeneration||![context[@"identity"] isKindOfClass:NSString.class]||![context[@"snapshot"] isKindOfClass:NSNumber.class]||![context[@"ooxml"] isKindOfClass:NSString.class])return;
    [self rememberCaptureOwner:state.ownerIdentity context:context digest:state.openDigest];
    // A current-formula fragment authorizes only its retained OLE owner.
    // Never publish it as a complete, reusable document snapshot.
    if([context[@"scope"] isEqual:@"selection"])return;
    NSString* key=[NSString stringWithFormat:@"%@:%@",context[@"identity"],context[@"snapshot"]];NSUInteger bytes=[context[@"ooxml"] length]*sizeof(unichar);
    NSNumber* owner=@(state.ownerIdentity);NSString* previous=self.ownerDocuments[owner][@"snapshot"];
    if(previous&&![previous isEqual:key])[self forgetCachedOwner:state.ownerIdentity];
    if(bytes>32*1024*1024){[self forgetCachedOwner:state.ownerIdentity];return;}
    NSDictionary* snapshot=self.documentSnapshots[key];
    if(snapshot&&![snapshot[@"context"][@"ooxml"] isEqual:context[@"ooxml"]]){[self removeSnapshot:key];snapshot=nil;}
    if(!snapshot){NSMutableDictionary* shared=[context mutableCopy];[shared removeObjectForKey:@"index"];snapshot=@{@"context":shared,@"bytes":@(bytes)};self.documentSnapshots[key]=snapshot;self.documentBytes+=bytes;}
    [self.documentSnapshotOrder removeObject:key];[self.documentSnapshotOrder addObject:key];
    self.ownerDocuments[owner]=@{@"snapshot":key,@"index":context[@"index"],@"digest":state.openDigest};[self.ownerDocumentOrder removeObject:owner];[self.ownerDocumentOrder addObject:owner];
    while(self.ownerDocumentOrder.count>32)[self forgetCachedOwner:[self.ownerDocumentOrder.firstObject unsignedLongLongValue]];
    while(self.documentSnapshotOrder.count>4||self.documentBytes>32*1024*1024)[self removeSnapshot:self.documentSnapshotOrder.firstObject];
}
- (NSDictionary*)documentForOwner:(ProbeEditState*)state {
    [self expireWrittenDocuments];NSDictionary* binding=self.ownerDocuments[@(state.ownerIdentity)];
    if(!binding)return nil;
    if(![binding[@"digest"] isEqual:state.openDigest]){[self forgetCachedOwner:state.ownerIdentity];return nil;}
    NSDictionary* snapshot=self.documentSnapshots[binding[@"snapshot"]];if(!snapshot)return nil;
    NSMutableDictionary* context=[snapshot[@"context"] mutableCopy];context[@"index"]=binding[@"index"];return context;
}
- (void)requestCapture:(ProbeEditState*)state {
    if(state.captureRequested||state.activation!=self.activation||![self active:state]||!state.awaitingDocument)return;
    NSDictionary* binding=state.activationBinding?:self.ownerCaptureBindings[@(state.ownerIdentity)];
    if(state.activationBinding){
        NSMutableDictionary* activationBinding=[state.activationBinding mutableCopy];
        activationBinding[@"digest"]=state.openDigest;
        binding=activationBinding;
    }
    if(binding&&![binding[@"digest"] isEqual:state.openDigest])return;
    if(state.rebindingDocument&&!binding){[self captureFailed:state];return;}
    if(!binding&&!state.requiresDocumentCapture)return;
    if(state.captureAttempts>=3){[self captureFailed:state];return;}
    state.captureRequested=YES;state.requiresDocumentCapture=YES;
    ProbeCaptureRequest* request=[ProbeCaptureRequest new];request.state=state;request.binding=binding;request.token=EquationLabNewDocumentToken();request.activation=state.activation;request.epoch=self.documentEpoch;
    os_log_info(OS_LOG_DEFAULT,"WordHostCapture request anchored=%d attempt=%lu",binding!=nil,static_cast<unsigned long>(state.captureAttempts));
    EquationLabDiscardDocumentParts();self.captureRequest=request;lastCaptureState=CapturePending;EquationLabWakeWordHost();
}
- (std::int32_t)takeCaptureRequest {
    ProbeCaptureRequest* request=self.captureRequest;ProbeEditState* state=request.state;
    if(!request||request.claimed||self.applying||self.backgroundSave.claimed)return 0;
    if(!state||![self active:state]||!state.awaitingDocument||state.activation!=self.activation||request.activation!=state.activation||request.epoch!=self.documentEpoch){[self clearCaptureRequest];return 0;}
    if(state.documentDeadline.timeIntervalSinceNow<=0){[self clearCaptureRequest];BOOL silent=state.enrichingDocument||state.rebindingDocument;BOOL ownerOpened=[self captureFailed:state];if(!silent&&!ownerOpened)lastCaptureState=CaptureTimedOut;return 0;}
    request.claimed=YES;request.serial=self.captureSerial;++state.captureAttempts;return request.token;
}
- (std::int32_t)finishCaptureRequest:(BOOL)success {
    ProbeCaptureRequest* request=self.captureRequest;ProbeEditState* state=request.state;
    if(!request||!request.claimed||self.applying||self.backgroundSave.claimed)return -1;
    if(!state||![self active:state]||!state.awaitingDocument||state.activation!=self.activation||request.activation!=state.activation||request.epoch!=self.documentEpoch){[self clearCaptureRequest];return -2;}
    if(state.documentDeadline.timeIntervalSinceNow<=0){[self clearCaptureRequest];BOOL silent=state.enrichingDocument||state.rebindingDocument;BOOL ownerOpened=[self captureFailed:state];if(!silent&&!ownerOpened)lastCaptureState=CaptureTimedOut;return -4;}
    NSDictionary* context=self.testDocumentContext?:EquationLabCapturedDocumentContext();NSDictionary* binding=request.binding;
    BOOL hasBinding=[binding[@"identity"] isKindOfClass:NSString.class]&&[binding[@"snapshot"] isKindOfClass:NSNumber.class]&&[binding[@"index"] isKindOfClass:NSNumber.class]&&[binding[@"digest"] isEqual:state.openDigest];
    BOOL commonMatch=success&&self.captureSerial>request.serial&&documentCapturedAt&&documentCapturedAt.timeIntervalSinceNow>=-.5&&[context[@"captureToken"] isKindOfClass:NSNumber.class]&&[context[@"captureToken"] intValue]==request.token&&[context[@"identity"] isKindOfClass:NSString.class]&&[context[@"snapshot"] isKindOfClass:NSNumber.class]&&[context[@"snapshot"] intValue]>0&&[context[@"index"] isKindOfClass:NSNumber.class]&&[context[@"index"] intValue]>=0;
    BOOL bindingMatch=hasBinding&&[context[@"identity"] isEqual:binding[@"identity"]]&&[context[@"snapshot"] intValue]!=[binding[@"snapshot"] intValue]&&[context[@"index"] isEqual:binding[@"index"]];
    BOOL matches=commonMatch&&(state.rebindingDocument?(binding!=nil&&bindingMatch):(!binding||bindingMatch));
    [self clearCaptureRequest];
    if(state.retryingLiveCapture&&[context[@"encoding"] isEqual:@"docx-base64"]){[self captureFailed:state];return -3;}
    if(!matches){
        os_log_info(OS_LOG_DEFAULT,"WordHostCapture rejected by host=%d fresh=%d bound=%d enrichment=%d",
                    !success,commonMatch,hasBinding,state.enrichingDocument);
        if(state.catalogueBytes){
            logCataloguePhase("capture_retry",0,state.catalogueBytes,state.catalogueParts.count);
            [self stopCataloguePreview:state];
        }
        state.captureRequested=NO;
        if(state.activation==self.activation&&state.captureAttempts<3){[self requestCapture:state];return -3;}
        [self captureFailed:state];return -3;
    }
    // ELCTX4 is created only after this activation's one-shot request. For a
    // bound owner VBA resolves its retained Document+Range; otherwise it must
    // resolve the exact current OLE selection. The service still verifies the
    // opening Native SHA before attaching document-wide context.
    EquationLabConsumeDocumentSelection(context);
    state.documentContext=context;state.documentEpoch=self.documentEpoch;state.editGeneration=self.cacheGeneration;state.awaitingDocument=NO;lastCaptureState=CaptureReady;
    if(state.enrichingDocument)[self enrichDocument:state];
    else if(state.rebindingDocument)[self rebindDocument:state];
    else [self openState:state];
    return 0;
}
- (BOOL)canEditRetainedOwner:(ProbeEditState*)state {
    return retainedOwnerEditingAllowed(inWord(),state.ownerIdentity,bridge_probe::editObjectIdentity(state.sessionId),state.documentRequestId);
}
- (BOOL)openRetainedOwner:(ProbeEditState*)state {
    if(![self active:state]||state.activation!=self.activation||state.retainedOwnerOnly||state.ticket||![self canEditRetainedOwner:state]||!nativeValid(state.openNative))return NO;
    if(self.captureRequest.state==state){[self clearCaptureRequest];}
    if(state.activationBinding)state.retainedActivationBinding=state.activationBinding;
    state.retainedOwnerOnly=YES;state.documentContext=nil;state.bindingContext=nil;state.activationBinding=nil;state.deferredReopenTool=nil;
    state.preCapturedActivation=NO;state.awaitingDocument=NO;state.captureRequested=NO;state.requiresDocumentCapture=NO;state.enrichingDocument=NO;state.rebindingDocument=NO;
    lastCaptureState=CaptureReady;logOpenPhase("retained-owner-ready",state.started);[self openState:state];return YES;
}
- (BOOL)retryRejectedSavedCapture:(ProbeEditState*)state error:(NSError*)error {
    NSDictionary* context=state.documentContext;
    if(![error.domain isEqual:@"NativeEquationHTTP"]||error.code!=400||!state.preCapturedActivation||state.retryingLiveCapture||![context[@"encoding"] isEqual:@"docx-base64"]||!context[@"identity"]||!context[@"snapshot"]||!context[@"index"]||![self canEditRetainedOwner:state])return NO;
    // The on-disk package can disagree with the live OLE owner at DoVerb.
    // Retain only the exact pre-activation Range binding. The fresh Word
    // XML must still match its identity, new token, index and opening digest.
    state.activationBinding=@{@"identity":context[@"identity"],@"snapshot":context[@"snapshot"],@"index":context[@"index"]};
    state.documentContext=nil;state.retryingLiveCapture=YES;state.awaitingDocument=YES;
    state.captureRequested=NO;state.captureAttempts=0;
    state.documentDeadline=[NSDate dateWithTimeIntervalSinceNow:3];
    os_log_info(OS_LOG_DEFAULT,"WordHostCapture retry anchored live XML after saved snapshot rejection");
    [self requestCapture:state];[self scheduleCaptureDeadline:state];return YES;
}
- (void)stopCataloguePreview:(ProbeEditState*)state {
    state.cataloguePreview=NO;state.encodingCataloguePart=NO;state.catalogueParts=nil;state.catalogueBytes=0;
    [state.catalogueRequest cancel];state.catalogueRequest=nil;
}
- (void)sendCataloguePart:(NSData*)packet state:(ProbeEditState*)state ordinal:(NSUInteger)ordinal {
    NSURL* url=[NSURL URLWithString:[self.baseURL stringByAppendingString:@"/api/native-catalogue-part"]];
    __weak ProbeEditState* weak=state;
    state.catalogueRequest=[[ProbeJsonRequest alloc] initWithURL:url jsonBody:packet completion:^(NSDictionary* result,NSError* error){
        ProbeEditState* current=weak;
        if(!current||![self active:current]||!current.cataloguePreview)return;
        current.catalogueRequest=nil;
        if(error||![result[@"ok"] isEqual:@YES]){
            logCataloguePhase("rejected",ordinal,packet.length,current.catalogueParts.count,error.code);
            [self stopCataloguePreview:current];
            return;
        }
        const BOOL more=[result[@"more"] isEqual:@YES];
        const char* phase=[result[@"state"] isEqual:@"superseded"]?"superseded":more?"accepted":"complete";
        logCataloguePhase(phase,ordinal,packet.length,current.catalogueParts.count);
        if(more)[self pumpCataloguePreview:current];else [self stopCataloguePreview:current];
    }];
}
- (void)pumpCataloguePreview:(ProbeEditState*)state {
    if(!state.cataloguePreview||state.catalogueRequest||state.encodingCataloguePart||!state.catalogueParts.count)return;
    if(state.activation!=self.activation){[self stopCataloguePreview:state];return;}
    NSDictionary* part=state.catalogueParts.firstObject;
    [state.catalogueParts removeObjectAtIndex:0];
    NSDictionary* body=@{
        @"ticket":state.ticket,@"session":[NSString stringWithFormat:@"%llu",static_cast<unsigned long long>(state.sessionId)],
        @"initialSnapshot":state.bindingContext[@"snapshot"],@"snapshot":part[@"snapshot"],@"ordinal":part[@"ordinal"],@"ooxml":part[@"ooxml"]
    };
    const BOOL compressed=state.compressedCatalogue;
    const NSUInteger ordinal=[part[@"ordinal"] unsignedIntegerValue];
    const NSUInteger bytes=[part[@"bytes"] unsignedIntegerValue];
    state.encodingCataloguePart=YES;
    __weak ProbeEditState* weak=state;
    // Compression, base64, and JSON serialization can all outlast a Word
    // event. Only the queue and URL session are owned by the Word main thread.
    dispatch_async(wordEncodingQueue(),^{
        @autoreleasepool {
            NSDictionary* wireBody=body;
            if(compressed){
                NSData* utf8=[body[@"ooxml"] dataUsingEncoding:NSUTF8StringEncoding];
                NSData* packed=[utf8 compressedDataUsingAlgorithm:NSDataCompressionAlgorithmZlib error:nullptr];
                if(packed.length&&packed.length<=MaxCataloguePart){
                    NSMutableDictionary* encoded=[body mutableCopy];
                    encoded[@"ooxml"]=[packed base64EncodedStringWithOptions:0];
                    encoded[@"encoding"]=@"deflate-base64";
                    wireBody=encoded;
                }else wireBody=nil;
            }
            NSData* packet=wireBody?[NSJSONSerialization dataWithJSONObject:wireBody options:NSJSONWritingWithoutEscapingSlashes error:nullptr]:nil;
            dispatch_async(dispatch_get_main_queue(),^{
                ProbeEditState* current=weak;
                if(!current||![self active:current]||!current.cataloguePreview)return;
                current.encodingCataloguePart=NO;
                if(!packet.length||current.activation!=self.activation){
                    logCataloguePhase(packet.length?"superseded":"encoding_failed",ordinal,bytes,current.catalogueParts.count);
                    [self stopCataloguePreview:current];
                    return;
                }
                [self sendCataloguePart:packet state:current ordinal:ordinal];
            });
        }
    });
}
- (void)publishCataloguePart:(NSDictionary*)part {
    ProbeCaptureRequest* capture=self.captureRequest;
    ProbeEditState* state=capture.state;
    if(!state.cataloguePreview||!state.enrichingDocument||!capture.claimed||capture.activation!=self.activation||
       capture.epoch!=self.documentEpoch||[part[@"captureToken"] intValue]!=capture.token||![self active:state])return;
    const NSUInteger bytes=[part[@"bytes"] unsignedIntegerValue];
    const NSUInteger ordinal=[part[@"ordinal"] unsignedIntegerValue];
    const NSUInteger maxPart=state.compressedCatalogue?MaxCataloguePart:LegacyCataloguePart;
    if(!bytes||bytes>maxPart){
        logCataloguePhase("oversized",ordinal,bytes,state.catalogueParts.count);
        [self stopCataloguePreview:state];return;
    }
    const NSUInteger maxQueued=state.compressedCatalogue?MaxCatalogueParts:3;
    if(ordinal>=MaxCatalogueParts||state.catalogueParts.count>=maxQueued||bytes>MaxCatalogueBytes-state.catalogueBytes){
        logCataloguePhase("queue_limit",ordinal,bytes,state.catalogueParts.count);
        [self stopCataloguePreview:state];return;
    }
    state.catalogueBytes+=bytes;
    [state.catalogueParts addObject:part];
    logCataloguePhase("queued",ordinal,bytes,state.catalogueParts.count);
    [self pumpCataloguePreview:state];
}
- (void)reportRebindFailure:(ProbeEditState*)state reason:(NSString*)reason {
    if(![self active:state]||!state.ticket.length)return;
    NSMutableDictionary* body=[@{@"ticket":state.ticket,@"session":[NSString stringWithFormat:@"%llu",static_cast<unsigned long long>(state.sessionId)],@"failed":@YES} mutableCopy];
    if(reason.length)body[@"reason"]=reason;
    [self request:@"/api/native-rebind" body:body reply:^(NSDictionary*,NSError*){}];
}
- (NSDictionary*)verifiedRebindAnchor:(ProbeEditState*)state {
    NSDictionary* candidate=state.retainedActivationBinding?:self.ownerCaptureBindings[@(state.ownerIdentity)];
    if(![candidate isKindOfClass:NSDictionary.class])return nil;
    if(![candidate[@"identity"] isKindOfClass:NSString.class]||![candidate[@"identity"] length])return nil;
    if(![candidate[@"snapshot"] isKindOfClass:NSNumber.class]||[candidate[@"snapshot"] intValue]<=0)return nil;
    if(![candidate[@"index"] isKindOfClass:NSNumber.class]||[candidate[@"index"] intValue]<0)return nil;
    if(candidate[@"digest"]&&(!state.openDigest.length||![candidate[@"digest"] isEqual:state.openDigest]))return nil;
    return @{@"identity":candidate[@"identity"],@"snapshot":candidate[@"snapshot"],@"index":candidate[@"index"]};
}
- (void)startDocumentRebind:(ProbeEditState*)state {
    if(![self active:state]||!state.retainedOwnerOnly||!state.ticket.length||state.rebindingDocument||state.rebindRequest)return;
    if(state.activation!=self.activation||bridge_probe::editObjectIdentity(state.sessionId)!=state.ownerIdentity||self.applying||self.backgroundSave.claimed){
        [self reportRebindFailure:state reason:@"owner-not-active"];
        return;
    }
    NSDictionary* anchor=[self verifiedRebindAnchor:state];
    if(!anchor){
        [self reportRebindFailure:state reason:@"missing-anchor"];
        return;
    }
    if(!bridge_probe::canBindEditDocument(state.sessionId,[anchor[@"identity"] UTF8String])){
        [self reportRebindFailure:state reason:@"mismatch"];
        return;
    }
    state.retainedActivationBinding=anchor;
    state.rebindingDocument=YES;state.awaitingDocument=YES;state.requiresDocumentCapture=YES;
    state.captureRequested=NO;state.captureAttempts=0;state.retryingLiveCapture=NO;
    state.activationBinding=anchor;
    state.documentDeadline=[NSDate dateWithTimeIntervalSinceNow:10];
    [self requestCapture:state];[self scheduleCaptureDeadline:state];
}
// The 500 ms freshness check is at the synchronous capture handoff. Once
// claimed, test the exact snapshot (including its token), owner and edit
// generation again before sending. A committed rebind belongs to the live
// session even if Word has since changed the selection or active window.
- (BOOL)currentSnapshot:(NSDictionary*)context forState:(ProbeEditState*)state {
    if(![self active:state]||state.activation!=self.activation||state.documentContext!=context)return NO;
    if(!context)return YES;
    return state.documentEpoch==self.documentEpoch&&state.editGeneration==self.cacheGeneration&&
        state.editGeneration==bridge_probe::diagnosticValue(static_cast<std::uint32_t>(bridge_probe::Metric::EditGeneration))&&
        state.ownerIdentity==bridge_probe::editObjectIdentity(state.sessionId);
}
- (void)rebindDocument:(ProbeEditState*)state {
    NSDictionary* context=state.documentContext;
    NSDictionary* anchor=state.activationBinding;
    if(!state.retainedOwnerOnly||!state.ticket.length||
       ![anchor[@"identity"] isKindOfClass:NSString.class]||![anchor[@"identity"] length]||
       ![anchor[@"snapshot"] isKindOfClass:NSNumber.class]||[anchor[@"snapshot"] intValue]<=0||
       ![anchor[@"index"] isKindOfClass:NSNumber.class]||[anchor[@"index"] intValue]<0||
       ![context[@"identity"] isKindOfClass:NSString.class]||
       ![context[@"snapshot"] isKindOfClass:NSNumber.class]||[context[@"snapshot"] intValue]<=0||
       ![context[@"index"] isKindOfClass:NSNumber.class]||[context[@"index"] intValue]<0||
       !hasWordXML(context[@"ooxml"])||
       ![context[@"identity"] isEqual:anchor[@"identity"]]||
       ![context[@"index"] isEqual:anchor[@"index"]]||
       [context[@"snapshot"] intValue]==[anchor[@"snapshot"] intValue]){
        [self captureFailed:state];
        return;
    }
    // Verify and lock owner document identity before asking the service to
    // publish document context, so a conflicting owner never leaks context.
    if(bridge_probe::editObjectIdentity(state.sessionId)!=state.ownerIdentity||
       !bridge_probe::bindEditDocument(state.sessionId,[context[@"identity"] UTF8String])){
        state.documentContext=nil;state.rebindingDocument=NO;state.awaitingDocument=NO;state.retryingLiveCapture=NO;state.activationBinding=nil;lastCaptureState=CaptureReady;
        [self reportRebindFailure:state reason:@"mismatch"];
        return;
    }
    NSMutableDictionary* document=[context mutableCopy];[document removeObjectForKey:@"captureToken"];
    NSMutableDictionary* body=[@{
        @"ticket":state.ticket,
        @"session":[NSString stringWithFormat:@"%llu",static_cast<unsigned long long>(state.sessionId)],
        @"anchor":@{@"identity":anchor[@"identity"],@"snapshot":anchor[@"snapshot"],@"index":anchor[@"index"]},
        @"document":document
    } mutableCopy];
    if(self.numberingSupportRegistered)body[@"numberingSupport"]=@YES;
    if(self.numberingContextSupportRegistered)body[@"numberingContextSupport"]=@YES;
    if(self.numberingExistingSupportRegistered)body[@"numberingExistingSupport"]=@YES;
    NSString* ticket=state.ticket;
    auto valid=^BOOL{return state.ticket==ticket&&state.rebindingDocument&&[self currentSnapshot:context forState:state];};
    state.rebindRequest=[self request:@"/api/native-rebind" body:body reply:^(NSDictionary* result,NSError* error){
        if(![self active:state]||state.ticket!=ticket||!state.retainedOwnerOnly||
           !state.rebindingDocument||state.documentContext!=context)return;
        state.rebindRequest=nil;
        const BOOL accepted=!error&&[result[@"ok"] boolValue]&&bridge_probe::editObjectIdentity(state.sessionId)==state.ownerIdentity;
        if(state.deferredTarget&&!accepted){
            // The ticket is spent. Never retry this delivery against a later capture.
            [self failResult:state code:InvalidReply];return;
        }
        if(error){
            if(!valid()){state.documentContext=nil;[self captureFailed:state];return;}
            if([error.domain isEqual:@"NativeEquationHTTP"]&&error.code==400&&[context[@"encoding"] isEqual:@"docx-base64"]&&!state.retryingLiveCapture){
                state.activationBinding=@{@"identity":anchor[@"identity"],@"snapshot":context[@"snapshot"],@"index":anchor[@"index"]};
                state.documentContext=nil;state.retryingLiveCapture=YES;state.awaitingDocument=YES;
                state.captureRequested=NO;state.captureAttempts=0;
                state.documentDeadline=[NSDate dateWithTimeIntervalSinceNow:6];
                [self requestCapture:state];[self scheduleCaptureDeadline:state];
                return;
            }
            state.documentContext=nil;state.rebindingDocument=NO;state.awaitingDocument=NO;state.retryingLiveCapture=NO;state.activationBinding=nil;lastCaptureState=CaptureReady;
            if(!([error.domain isEqual:@"NativeEquationHTTP"]&&error.code==400))[self reportRebindFailure:state reason:@"mismatch"];
            return;
        }
        // bindEditDocument locked this owner before submission. DidCloseIdentity
        // detaches the context. DidClear only expires the reusable XML cache.
        if(!accepted){
            state.documentContext=nil;state.rebindingDocument=NO;state.awaitingDocument=NO;state.retryingLiveCapture=NO;state.activationBinding=nil;lastCaptureState=CaptureReady;
            return;
        }
        if(valid())[self rememberDocument:state];
        else [self rememberCaptureOwner:state.ownerIdentity context:context digest:state.openDigest];
        NSMutableDictionary* binding=[context mutableCopy];[binding removeObjectForKey:@"ooxml"];
        state.bindingContext=binding;
        state.documentContext=nil;state.activationBinding=nil;state.retainedActivationBinding=nil;
        state.retainedOwnerOnly=NO;state.rebindingDocument=NO;state.awaitingDocument=NO;state.retryingLiveCapture=NO;lastCaptureState=CaptureReady;
        logOpenPhase("document-rebind-ready",state.started);
        if(state.deferredTarget){
            NSDictionary* delivery=state.deferredTarget;state.deferredTarget=nil;
            [self deliverComplete:delivery forState:state];
        }
    }];
    state.rebindRequest.maySend=valid;
}
- (BOOL)captureFailed:(ProbeEditState*)state {
    [self stopCataloguePreview:state];
    if(state.rebindingDocument){
        // Rebind failure must never cancel an active single-equation edit or
        // surface a modal Word capture error; keep the user's draft safe.
        state.awaitingDocument=NO;state.captureRequested=NO;state.rebindingDocument=NO;state.retryingLiveCapture=NO;state.activationBinding=nil;lastCaptureState=CaptureReady;
        if(self.captureRequest.state==state){[self clearCaptureRequest];}
        [self reportRebindFailure:state reason:@"capture-failed"];
        return NO;
    }
    if(!state.enrichingDocument){if([self openRetainedOwner:state])return YES;lastCaptureState=CaptureRejected;[self fail:state code:InvalidReply];return NO;}
    // Metadata failure must never cancel an already editable OLE transaction.
    // The user can continue writing or save the original owner immediately.
    state.awaitingDocument=NO;state.captureRequested=NO;state.enrichingDocument=NO;lastCaptureState=CaptureReady;
    if(self.captureRequest.state==state){[self clearCaptureRequest];}
    if(![self active:state]||!state.ticket)return NO;
    [self request:@"/api/native-enrich" body:@{@"ticket":state.ticket,@"session":[NSString stringWithFormat:@"%llu",static_cast<unsigned long long>(state.sessionId)],@"initialSnapshot":state.bindingContext[@"snapshot"],@"failed":@YES} reply:^(NSDictionary*,NSError*){}];
    return NO;
}
- (void)enrichDocument:(ProbeEditState*)state {
    if(!state.compressedCatalogue)[self stopCataloguePreview:state];
    NSDictionary* context=state.documentContext;
    if([context[@"scope"] isEqual:@"selection"]||![context[@"identity"] isEqual:state.bindingContext[@"identity"]]||![context[@"index"] isEqual:state.bindingContext[@"index"]]){[self captureFailed:state];return;}
    NSMutableDictionary* document=[context mutableCopy];[document removeObjectForKey:@"captureToken"];
    NSString* ticket=state.ticket;
    auto valid=^BOOL{return state.ticket==ticket&&state.enrichingDocument&&[self currentSnapshot:context forState:state];};
    state.enrichmentRequest=[self request:@"/api/native-enrich" body:@{@"ticket":state.ticket,@"session":[NSString stringWithFormat:@"%llu",static_cast<unsigned long long>(state.sessionId)],@"initialSnapshot":state.bindingContext[@"snapshot"],@"document":document} reply:^(NSDictionary* result,NSError* error){
        state.enrichmentRequest=nil;
        if(![self active:state])return;
        if(error||!valid()||![result[@"ok"] boolValue]){state.documentContext=nil;[self captureFailed:state];return;}
        [self stopCataloguePreview:state];
        [self rememberDocument:state];NSMutableDictionary* binding=[context mutableCopy];[binding removeObjectForKey:@"ooxml"];state.bindingContext=binding;
        state.documentContext=nil;state.enrichingDocument=NO;logOpenPhase("document-list-ready",state.started);
    }];
    state.enrichmentRequest.maySend=valid;
}
- (void)scheduleCaptureDeadline:(ProbeEditState*)state {
    const auto generation=++state.captureGeneration;
    const auto delay=std::max(.001,state.documentDeadline.timeIntervalSinceNow);__weak ProbeEditState* weak=state;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW,static_cast<std::int64_t>(delay*NSEC_PER_SEC)),dispatch_get_main_queue(),^{
        ProbeEditState* current=weak;if(!current||![self active:current]||!current.awaitingDocument||current.captureGeneration!=generation)return;
        if(current.enrichingDocument||current.rebindingDocument){[self captureFailed:current];return;}
        if(current.activation!=self.activation){lastCaptureState=CaptureSuperseded;bridge_probe::completeEdit(current.sessionId,nullptr,0,false);return;}
        lastCaptureState=CaptureTimedOut;
        if(current.requiresDocumentCapture){if(![self openRetainedOwner:current])[self fail:current code:InvalidReply];}
        else{current.awaitingDocument=NO;[self openState:current];}
    });
}
- (BOOL)active:(ProbeEditState*)state {return !state.terminal&&self.edits[@(state.sessionId)]==state;}
- (ProbeJsonRequest*)request:(NSString*)path body:(NSDictionary*)body reply:(ProbeReply)reply {
    return [[ProbeJsonRequest alloc] initWithURL:[NSURL URLWithString:[self.baseURL stringByAppendingString:path]] body:body completion:reply];
}
// Retry only the immutable receipt. Never re-enter the OLE commit path,
// even if the service committed the acknowledgement but its reply was lost.
- (void)sendReceipt:(NSDictionary*)body attempt:(NSUInteger)attempt {
    [self request:@"/api/native-ack" body:body reply:^(NSDictionary*,NSError* error){
        if(!error||attempt>=3||([error.domain isEqual:@"NativeEquationHTTP"]&&error.code==400))return;
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW,(100<<attempt)*NSEC_PER_MSEC),dispatch_get_main_queue(),^{
            [self sendReceipt:body attempt:attempt+1];
        });
    }];
}
- (void)rejectDelivery:(ProbeEditState*)state ticket:(NSString*)ticket {
    // A late poll and retirement can both observe the same delivery. Only
    // the first may claim it. Never downgrade a commit or an uncertain write.
    if(state.receiptClaimed)return;
    state.receiptClaimed=YES;
    [self sendReceipt:@{@"ticket":ticket,@"session":@(state.sessionId).stringValue,@"ok":@NO} attempt:0];
}
- (void)retireTicket:(NSString*)ticket state:(ProbeEditState*)state attempt:(NSUInteger)attempt {
    if(!ticket.length)return;
    NSDictionary* body=@{@"ticket":ticket,@"session":@(state.sessionId).stringValue};
    auto retry=^{
        if(attempt>=2||state.receiptClaimed)return;
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW,100*NSEC_PER_MSEC),dispatch_get_main_queue(),^{
            [self retireTicket:ticket state:state attempt:attempt+1];
        });
    };
    [self request:@"/api/native-cancel" body:body reply:^(NSDictionary* cancelResult,NSError* cancelError){
        (void)cancelResult;(void)cancelError;
        [self request:@"/api/native-poll" body:body reply:^(NSDictionary* result,NSError* pollError){
            if(state.receiptClaimed)return;
            if([result[@"state"] isEqual:@"complete"]){[self rejectDelivery:state ticket:ticket];return;}
            if([result[@"state"] isEqual:@"editing"]){retry();return;}
            if(!pollError)return;
            // Ordinary edits are single-delivery. A lost complete response
            // leaves only the receipt. This owner is retired without a write.
            [self request:@"/api/native-status" body:body reply:^(NSDictionary* status,NSError* error){
                if([status[@"state"] isEqual:@"delivered"]||[status[@"state"] isEqual:@"unconfirmed"])
                    [self rejectDelivery:state ticket:ticket];
                else if([status[@"state"] isEqual:@"queued"]||
                        (error&&(![error.domain isEqual:@"NativeEquationHTTP"]||error.code!=400)))retry();
            }];
        }];
    }];
}
- (void)cleanup:(std::uint64_t)sessionId {
    NSAssert(NSThread.isMainThread,@"Native OLE owner must be main thread");
    ProbeEditState* state=self.edits[@(sessionId)];if(!state)return;
    if(self.captureRequest.state==state)[self clearCaptureRequest];
    state.terminal=YES;state.openNative=nil;state.documentContext=nil;
    if(self.reopenVerification.edit==state)[self cancelReopenVerification];
    [self stopCataloguePreview:state];
    [state.enrichmentRequest cancel];state.enrichmentRequest=nil;
    [state.rebindRequest cancel];state.rebindRequest=nil;
    if(state.deferredTarget){
        state.deferredTarget=nil;
        [self rejectDelivery:state ticket:state.ticket];
    }
    if(state.opening&&!state.request.task)[state.request cancel];
    // An opening or polling request may already own a server-side result.
    // Its late callback retires the new ticket or rejects the delivered save.
    state.request=nil;
    [self.edits removeObjectForKey:@(sessionId)];
    if(state.ticket&&!state.ticketConsumed)[self retireTicket:state.ticket state:state attempt:0];
    state.ticket=nil;
}
- (void)fail:(ProbeEditState*)state code:(std::uint32_t)code {
    if(![self active:state])return;lastError=code;
    auto hr=bridge_probe::completeEdit(state.sessionId,nullptr,0,false);
    if(hr!=bridge_probe::Ok)[self cleanup:state.sessionId];
}
- (void)failResult:(ProbeEditState*)state code:(std::uint32_t)code {
    NSString* ticket=state.ticket;
    if(ticket)[self rejectDelivery:state ticket:ticket];
    [self fail:state code:code];
}
- (void)schedule:(ProbeEditState*)state {
    [self schedule:state after:0];
}
- (void)schedule:(ProbeEditState*)state after:(std::uint32_t)delay {
    if(state.pollScheduled)return;state.pollScheduled=YES;NSUInteger generation=++state.pollGeneration;
    __weak ProbeEditState* weak=state;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW,static_cast<std::int64_t>(delay)*NSEC_PER_MSEC),dispatch_get_main_queue(),^{ProbeEditState* current=weak;if(current&&[self active:current]&&current.pollGeneration==generation){current.pollScheduled=NO;[self poll:current];}});
}
- (BOOL)wantsReopen:(ProbeEditState*)state {
    return state.reopenRequested&&state.reopenActivation==self.activation&&[self active:state];
}
- (void)bringForward:(ProbeEditState*)state {
    if(![self wantsReopen:state]||state.ticketForwarded||!state.ticket||state.ticketConsumed||state.applyingCommit||self.applying)return;
    state.ticketForwarded=YES;
    if(state.request){
        // The previous poll alone owns the result. A read after this verb
        // can confirm a live ticket before that poll wakes on a user cancel.
        const auto activation=state.reopenActivation;
        NSString* ticket=state.ticket;
        ProbeReopenVerification* verification=[ProbeReopenVerification new];
        verification.edit=state;verification.ownerIdentity=state.ownerIdentity;
        self.reopenVerification=verification;
        __weak ProbeReopenVerification* weak=verification;
        NSDictionary* body=@{@"ticket":ticket,@"session":@(state.sessionId).stringValue,@"verifyOnly":@YES};
        verification.request=[self request:@"/api/native-read" body:body reply:^(NSDictionary* json,NSError* error){
            ProbeReopenVerification* pending=weak;
            if(!pending||self.reopenVerification!=pending)return;
            self.reopenVerification=nil;
            if(self.activation!=activation)return;
            const BOOL verified=!error&&json[@"verified"]==(__bridge id)kCFBooleanTrue&&
                (!json[@"ticket"]||[ticket isEqual:json[@"ticket"]]);
            // The service serializes reads and cancels. A verified read wins
            // even if the poll delivered the user's cancellation first.
            ProbeEditState* current=pending.edit;
            if(verified&&current&&current.ticket==ticket&&[self wantsReopen:current])
                current.reopenRequested=NO;
            else if(!verified&&pending.recover)pending.recover();
        }];
    }
    [self openEditorURL:editorLaunchURL(state) completion:^(NSError*){}];
}
- (void)begin:(std::uint64_t)sessionId native:(NSData*)native {
    NSAssert(NSThread.isMainThread,@"Native OLE owner must be main thread");
    if([self applyBackground:sessionId native:native])return;
    [self cancelReopenVerification];
    // New templates send a fully serialized ELCTX4 before DoVerb. Consume that
    // independent candidate once; ELACT1 remains the older-template fallback.
    NSDictionary* preCapture=EquationLabTakePreCapturedDocumentActivation();
    BOOL preCaptureRejected=[preCapture[@"_preCaptureRejected"] boolValue];
    NSDictionary* activationHint=preCaptureRejected?nil:(preCapture?preCapture:EquationLabTakeDocumentActivationAnchor());
    BOOL preCaptured=activationHint&&[activationHint[@"_preCapturedActivation"] boolValue];
    os_log_info(OS_LOG_DEFAULT,"WordHostCapture activation precaptured=%d rejected=%d anchored=%d",preCaptured,preCaptureRejected,activationHint!=nil);
    ProbeEditState* existing=self.edits[@(sessionId)];
    NSString* documentRequestId=bridge_probe::openingWordDocumentRequestId();
    if(existing){
        existing.activation=++self.activation;
        existing.documentRequestId=documentRequestId;
        if(existing.ticket){
            if(existing.ticketConsumed)return;
            existing.reopenRequested=YES;
            existing.reopenActivation=existing.activation;
            existing.ticketForwarded=NO;
            if(!existing.request&&!existing.applyingCommit&&!self.applying){
                // Between polls, check for a pending cancellation without waiting.
                existing.pollScheduled=NO;++existing.pollGeneration;[self poll:existing];
            }else if(existing.request){
                // An outstanding poll is the sole consumer of the result. Leave
                // it running and yield one main-queue turn for the tool intent.
                const auto activation=existing.activation;
                dispatch_async(dispatch_get_main_queue(),^{
                    if(existing.activation==activation)[self bringForward:existing];
                });
            }
            return;
        }
        if(existing.request)return; // native-open already launches this activation.
        if(preCaptureRejected){if([self openRetainedOwner:existing])return;lastCaptureState=CaptureRejected;[self fail:existing code:InvalidReply];return;}
        if(preCaptured){
            NSMutableDictionary* context=[activationHint mutableCopy];[context removeObjectForKey:@"_preCapturedActivation"];
            existing.documentContext=context;existing.preCapturedActivation=YES;existing.awaitingDocument=NO;existing.requiresDocumentCapture=NO;
            existing.captureRequested=NO;if(self.captureRequest.state==existing)[self clearCaptureRequest];
            [self openState:existing];return;
        }
        if(existing.awaitingDocument){
            if(activationHint){
                existing.activationBinding=activationHint;
                existing.requiresDocumentCapture=YES;
                existing.captureRequested=NO;
                if(self.captureRequest.state==existing)[self clearCaptureRequest];
            }
            // Repeated verbs for this same retained owner share one pending
            // capture. They neither allocate another request nor invalidate a
            // WordOpenXML response that is already being produced for it.
            if(self.captureRequest.state==existing)self.captureRequest.activation=existing.activation;
            [self documentReady];return;
        }
        // If the session is waiting on wake/retry with no ticket yet, keep that
        // in-flight open instead of queuing a redundant relaunch.
        return;
    }
    [self expireWrittenDocuments];ProbeEditState* state=[ProbeEditState new];state.started=CFAbsoluteTimeGetCurrent();logOpenPhase("verb",state.started);state.sessionId=sessionId;state.activation=++self.activation;state.openNative=native;state.openDigest=nativeDigest(native);state.ownerIdentity=bridge_probe::editObjectIdentity(sessionId);self.lastOwnerIdentity=state.ownerIdentity;state.documentEpoch=self.documentEpoch;state.editGeneration=self.cacheGeneration;state.expires=[NSDate dateWithTimeIntervalSinceNow:20*60];self.edits[@(sessionId)]=state;
    // completeEdit(reopen:true) invokes this next DoVerb synchronously. Consume
    // its one-shot handoff here so it cannot leak to a later, unrelated open.
    NSDictionary* handoff=self.reopenToolHandoff;self.reopenToolHandoff=nil;
    if(handoff&&[handoff[@"owner"] unsignedLongLongValue]==state.ownerIdentity)state.deferredReopenTool=handoff;
    state.documentRequestId=documentRequestId;
    if(preCaptureRejected){if([self openRetainedOwner:state])return;lastCaptureState=CaptureRejected;[self fail:state code:InvalidReply];return;}
    state.activationBinding=activationHint;
    state.preCapturedActivation=preCaptured;
    if(preCaptured){
        NSMutableDictionary* context=[activationHint mutableCopy];[context removeObjectForKey:@"_preCapturedActivation"];
        state.documentContext=context;state.awaitingDocument=NO;state.requiresDocumentCapture=NO;lastCaptureState=CaptureReady;
        logOpenPhase("precapture-ready",state.started);[self openState:state];return;
    }
    // ELACT1 is a legacy anchor only: it requests a fresh post-DoVerb ELCTX4.
    state.requiresDocumentCapture=activationHint!=nil||self.ownerCaptureBindings[@(state.ownerIdentity)]!=nil||inWord();
    // The host pump's third attempt happens after 1.25 seconds when Word
    // defers the previous two callbacks. Keep that attempt eligible.
    state.awaitingDocument=YES;state.documentDeadline=[NSDate dateWithTimeIntervalSinceNow:state.requiresDocumentCapture?([self canEditRetainedOwner:state]?3:10):1];lastCaptureState=CapturePending;
    [self scheduleCaptureDeadline:state];
    const auto generation=state.captureGeneration;
    __weak ProbeEditState* weak=state;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW,25*NSEC_PER_MSEC),dispatch_get_main_queue(),^{
        ProbeEditState* current=weak;if(!current||![self active:current]||!current.awaitingDocument||current.captureGeneration!=generation)return;
        if(current.activation!=self.activation){lastCaptureState=CaptureSuperseded;bridge_probe::completeEdit(current.sessionId,nullptr,0,false);return;}
        // The isolated CLI launcher has no Word/VBA event source unless a
        // context was explicitly configured by its document-race tests.
        if(self.launch&&!inWord()&&!self.testDocumentContext&&!current.requiresDocumentCapture&&![self documentForOwner:current]){current.awaitingDocument=NO;[self openState:current];return;}
        [self documentReady];
    });
}
- (void)documentReady {
    NSDictionary* context=self.testDocumentContext?:EquationLabCapturedDocumentContext();
    BOOL anchoredSelection=EquationLabDocumentContextIsPendingSelection(context);
    if(!documentCapturedAt||(!anchoredSelection&&documentCapturedAt.timeIntervalSinceNow<-.5))context=nil;
    for(ProbeEditState* state in self.edits.allValues){
        // WordOpenXML can block the main queue past the deadline. Accept a completed
        // capture while the state still awaits it; the queued timeout callback or
        // cleanup retires the state, while context freshness and identity checks still apply.
        if(!state.awaitingDocument||state.request)continue;
        if(state.activation!=self.activation){if(state.enrichingDocument||state.rebindingDocument)[self captureFailed:state];else{lastCaptureState=CaptureSuperseded;bridge_probe::completeEdit(state.sessionId,nullptr,0,false);}continue;}
        if(self.captureRequest.claimed&&self.captureRequest.state==state)continue;
        if(state.requiresDocumentCapture){[self requestCapture:state];continue;}
        NSDictionary* owned=[self documentForOwner:state];NSDictionary* candidate=context;
        NSDictionary* anchor=self.ownerCaptureBindings[@(state.ownerIdentity)];
        if(anchor&&(![candidate[@"identity"] isEqual:anchor[@"identity"]]||![candidate[@"index"] isEqual:anchor[@"index"]]))candidate=nil;
        if(owned&&(!candidate||![candidate[@"identity"] isEqual:owned[@"identity"]]||![candidate[@"index"] isEqual:owned[@"index"]]))candidate=owned;
        NSString* key=candidate?[NSString stringWithFormat:@"%@:%@:%@",candidate[@"identity"]?:@"legacy",candidate[@"snapshot"]?:@0,candidate[@"index"]?:@0]:nil;
        if(!candidate||[state.attemptedDocumentKey isEqual:key]){candidate=owned;key=candidate?[NSString stringWithFormat:@"%@:%@:%@",candidate[@"identity"],candidate[@"snapshot"],candidate[@"index"]]:nil;}
        if(!candidate){[self requestCapture:state];continue;}
        if([state.attemptedDocumentKey isEqual:key]){[self requestCapture:state];continue;}
        state.attemptedDocumentKey=key;
        state.documentContext=candidate;state.documentEpoch=self.documentEpoch;state.editGeneration=self.cacheGeneration;state.awaitingDocument=NO;lastCaptureState=CaptureReady;
        logOpenPhase("capture-ready",state.started);
        if(candidate==context&&anchoredSelection){EquationLabConsumeDocumentSelection(context);anchoredSelection=NO;context=nil;}
        [self openState:state];
    }
}
- (void)ackBackground:(ProbeBackgroundSave*)save ok:(BOOL)ok {
    if(self.backgroundSave!=save)return;self.backgroundSave=nil;
    save.native=nil;save.pdf=nil;save.binding=nil;
    if(!ok)lastError=ApplyFailure;
    NSMutableDictionary* receipt=[@{@"ticket":save.ticket,@"session":save.session,@"ok":@(ok)} mutableCopy];
    if(ok&&save.displayOnlyNumbering)receipt[@"numberingLocal"]=@YES;
    [self sendReceipt:[receipt copy] attempt:0];
}
- (void)ackBackgroundUncertain:(ProbeBackgroundSave*)save {
    if(self.backgroundSave!=save)return;self.backgroundSave=nil;
    save.native=nil;save.pdf=nil;save.binding=nil;save.numbering=nil;lastError=ApplyFailure;
    [self request:@"/api/native-ack" body:@{@"ticket":save.ticket,@"session":save.session,@"ok":@NO,@"uncertain":@YES} reply:^(NSDictionary*,NSError*){}];
}
- (BOOL)applyBackground:(std::uint64_t)sessionId native:(NSData*)native {
    ProbeBackgroundSave* save=self.backgroundSave;if(!save.claimed)return NO;
    // This is called synchronously by the exact live InlineShape selected by
    // the bound VBA collection. Reject stale/deleted/replaced targets before
    // changing either Native data or the OLE preview.
    if(![nativeDigest(native) isEqual:save.expectedDigest]){
        bridge_probe::completeEdit(sessionId,nullptr,0,false);[self ackBackground:save ok:NO];return YES;
    }
    if(!bridge_probe::bindEditDocument(sessionId,[save.binding[@"identity"] UTF8String])){bridge_probe::completeEdit(sessionId,nullptr,0,false);[self ackBackground:save ok:NO];return YES;}
    NSMutableDictionary* targetBinding=[save.binding mutableCopy];targetBinding[@"index"]=@(save.index);
    [self rememberCaptureOwner:bridge_probe::editObjectIdentity(sessionId) context:targetBinding digest:save.expectedDigest];
    if(save.numbering[@"existingRevision"]){
        // For a format-only edit, use the verb to verify the live owner.
        // Release it without replacing the formula, its preview or its extent.
        const bool unchanged=[native isEqualToData:save.native];
        const auto hr=bridge_probe::completeEdit(sessionId,nullptr,0,false);
        if(unchanged&&hr==bridge_probe::Ok)save.nativeApplied=YES;
        else [self ackBackground:save ok:NO];
        return YES;
    }
    self.applying=YES;
    auto commitResult=bridge_probe::commitEdit(sessionId,static_cast<const std::uint8_t*>(save.native.bytes),save.native.length,static_cast<const std::uint8_t*>(save.pdf.bytes),save.pdf.length,save.extent,false);
    self.applying=NO;
    if(commitResult.commitResult!=bridge_probe::Ok){
        bridge_probe::completeEdit(sessionId,nullptr,0,false);
        if(commitResult.uncertain)[self ackBackgroundUncertain:save];
        else [self ackBackground:save ok:NO];
        return YES;
    }
    if(save.numbering){save.nativeApplied=YES;return YES;}
    [self ackBackground:save ok:YES];return YES;
}
- (void)retryOpen:(ProbeEditState*)state {
    if(![self active:state])return;
    if(state.openRetries>=8||state.wakeDeadline.timeIntervalSinceNow<=0){[self fail:state code:NetworkFailure];return;}
    ++state.openRetries;__weak ProbeEditState* weak=state;
    // Production uses500ms; the separate test configuration can shorten it.
    auto delay=std::max<std::uint32_t>(20,std::min<std::uint32_t>(500,self.interval));
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW,static_cast<std::int64_t>(delay)*NSEC_PER_MSEC),dispatch_get_main_queue(),^{ProbeEditState* current=weak;if(current&&[self active:current])[self openState:current];});
}
- (void)wake:(ProbeEditState*)state {
    if(![self active:state])return;state.wakeAttempted=YES;state.wakePending=YES;state.wakeDeadline=[NSDate dateWithTimeIntervalSinceNow:10];
    __weak ProbeEditState* weak=state;
    if(self.launch){BOOL opened=self.launch("equationlab://wake",self.launchContext);state.wakePending=NO;if(![self active:state])return;if(opened)[self retryOpen:state];else[self fail:state code:LaunchFailure];}
    else{
        launchEquationLabURL(NSWorkspace.sharedWorkspace,[NSURL URLWithString:@"equationlab://wake"],^(NSError* error){dispatch_async(dispatch_get_main_queue(),^{ProbeEditState* current=weak;if(!current||![self active:current])return;current.wakePending=NO;if(error)[self fail:current code:LaunchFailure];else[self retryOpen:current];});});
    }
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW,10*NSEC_PER_SEC),dispatch_get_main_queue(),^{ProbeEditState* current=weak;if(current&&[self active:current]&&current.wakePending)[self fail:current code:NetworkFailure];});
}
- (void)launchTicket:(ProbeEditState*)state {
    if(![self active:state]||state.activation!=self.activation)return;
    if(!state.launchURL)state.launchURL=editorLaunchURL(state);
    if(state.launchAttempts>=2){[self fail:state code:LaunchFailure];return;}
    ++state.launchAttempts;
    __weak ProbeEditState* weak=state;
    auto completed=^(NSError* error){dispatch_async(dispatch_get_main_queue(),^{
        ProbeEditState* current=weak;
        if(!current||![self active:current])return;
        // A successful launch has already handed this ticket to the editor.
        // Keep polling that exact live edit even if Word activated a newer
        // owner while LaunchServices was completing asynchronously.
        if(!error){[self schedule:current];return;}
        // Failed launches have no delivered editor session to preserve. Retire
        // a stale activation instead of retrying it after ownership changed.
        if(current.activation!=self.activation){[self fail:current code:LaunchFailure];return;}
        if([error.userInfo[@"retryable"] boolValue]&&current.launchAttempts<2){
            dispatch_after(dispatch_time(DISPATCH_TIME_NOW,100*NSEC_PER_MSEC),dispatch_get_main_queue(),^{
                ProbeEditState* retry=weak;
                if(retry&&[self active:retry]&&retry.activation==self.activation)[self launchTicket:retry];
            });
        }else [self fail:current code:LaunchFailure];
    });};
    [self openEditorURL:state.launchURL completion:completed];
}
- (void)openEditorURL:(NSString*)url completion:(void(^)(NSError*))completion {
    if(self.launch){
        BOOL opened=self.launch(url.UTF8String,self.launchContext);
        completion(opened?nil:[NSError errorWithDomain:@"NativeEquationTransport" code:LaunchFailure userInfo:nil]);
    }else launchEquationLabURL(NSWorkspace.sharedWorkspace,[NSURL URLWithString:url],completion);
}
- (void)openState:(ProbeEditState*)state {
    if(![self active:state])return;
    if(state.activation!=self.activation){lastCaptureState=CaptureSuperseded;bridge_probe::completeEdit(state.sessionId,nullptr,0,false);return;}
    [self applyDeferredReopenTool:state];
    NSMutableDictionary* body=[@{@"session":[NSString stringWithFormat:@"%llu",static_cast<unsigned long long>(state.sessionId)],@"native":state.openNative,@"acknowledgement":@YES} mutableCopy];
    if(self.numberingSupportRegistered&&!state.retainedOwnerOnly)body[@"numberingSupport"]=@YES;
    if(self.numberingContextSupportRegistered&&!state.retainedOwnerOnly)body[@"numberingContextSupport"]=@YES;
    if(self.numberingExistingSupportRegistered&&!state.retainedOwnerOnly)body[@"numberingExistingSupport"]=@YES;
    if(state.retainedOwnerOnly){
        NSDictionary* anchor=[self verifiedRebindAnchor:state];
        if(anchor)body[@"ownerAnchor"]=anchor;
    }
    if(state.documentContext){
        // ELCTX4's one-shot token belongs to the Word/native handshake. The
        // service accepts only its public document schema after that check.
        NSMutableDictionary* document=[state.documentContext mutableCopy];
        [document removeObjectForKey:@"captureToken"];
        body[@"document"]=document;
    }
    NSDictionary* context=state.documentContext;
    state.opening=YES;
    logOpenPhase("service-request",state.started);
    state.request=[self request:@"/api/native-open" body:body reply:^(NSDictionary* json,NSError* error){
        ProbeEditState* current=state;current.request=nil;current.opening=NO;
        if(error){
            if(![self active:current])return;
            if(current.activation!=self.activation){lastCaptureState=CaptureSuperseded;bridge_probe::completeEdit(current.sessionId,nullptr,0,false);return;}
            using namespace bridge_probe::word_open;
            if(recovery(error,Kind::Edit)==Recovery::Wake){if(!current.wakeAttempted)[self wake:current];else[self retryOpen:current];}
            else if(current.preCapturedActivation){
                // The service checks the opening Native SHA against this exact
                // pre-DoVerb document. Never replace a rejected fast-path
                // candidate with an unrelated post-DoVerb capture.
                if(![self retryRejectedSavedCapture:current error:error]&&![self openRetainedOwner:current])[self fail:current code:InvalidReply];
            }
            else if(current.documentContext&&current.documentDeadline.timeIntervalSinceNow>0){
                // A previous selection can still be in the capture slot when
                // Word starts a new verb. The service rejects mismatched
                // Native data; wait briefly for this activation's capture
                // rather than abandoning the whole edit or trusting the old
                // document by name.
                current.documentContext=nil;current.awaitingDocument=YES;lastCaptureState=CaptureRejected;[self documentReady];
            }else[self fail:current code:NetworkFailure];return;
        }
        id ticket=json[@"ticket"],url=json[@"editorUrl"];
        logOpenPhase("service-reply",current.started);
        NSCharacterSet* invalid=[[NSCharacterSet characterSetWithCharactersInString:@"0123456789abcdef"] invertedSet];
        if(![ticket isKindOfClass:NSString.class]||[ticket length]!=64||[ticket rangeOfCharacterFromSet:invalid].location!=NSNotFound||![url isKindOfClass:NSString.class]||![url isEqualToString:[@"equationlab://word-edit/" stringByAppendingString:ticket]]){[self fail:current code:InvalidReply];return;}
        if(![self active:current]){
            current.ticket=ticket;current.openNative=nil;
            [self retireTicket:ticket state:current attempt:0];current.ticket=nil;return;
        }
        for(ProbeEditState* other in self.edits.allValues)if(other!=current&&[other.ticket isEqualToString:ticket]){[self fail:current code:InvalidReply];return;}
        current.ticket=ticket;current.openNative=nil;
        if(![self currentSnapshot:context forState:current]){
            lastCaptureState=CaptureSuperseded;bridge_probe::completeEdit(current.sessionId,nullptr,0,false);return;
        }
        if([current.documentContext[@"identity"] isKindOfClass:NSString.class]&&!bridge_probe::bindEditDocument(current.sessionId,[current.documentContext[@"identity"] UTF8String])){[self fail:current code:InvalidReply];return;}
        [self rememberDocument:current];
        if(current.documentContext){NSMutableDictionary* binding=[current.documentContext mutableCopy];[binding removeObjectForKey:@"ooxml"];current.bindingContext=binding;}
        current.documentContext=nil;
        logOpenPhase("editor-launch",current.started);
        [self launchTicket:current];
    }];
    state.request.maySend=^BOOL{return state.opening&&!state.ticket&&[self currentSnapshot:context forState:state];};
}
- (void)applyDeferredReopenTool:(ProbeEditState*)state {
    NSDictionary* handoff=state.deferredReopenTool;state.deferredReopenTool=nil;
    if(!handoff||!state.ownerIdentity||[handoff[@"owner"] unsignedLongLongValue]!=state.ownerIdentity)return;
    NSDictionary* context=state.documentContext;
    if([context[@"identity"] isKindOfClass:NSString.class]&&[context[@"identity"] isEqual:handoff[@"identity"]]&&
       [context[@"index"] isKindOfClass:NSNumber.class]&&[context[@"index"] isEqual:handoff[@"index"]]&&
       [@[@"typography",@"spacing",@"export",@"numbering"] containsObject:handoff[@"tool"]])state.toolIntent=handoff[@"tool"];
}
- (bridge_probe::HResult)completeCancelledState:(ProbeEditState*)state {
    NSDictionary* handoff=nil;
    NSDictionary* binding=state.bindingContext;
    const BOOL reopen=[self wantsReopen:state];
    if(reopen&&state.ownerIdentity&&[@[@"typography",@"spacing",@"export",@"numbering"] containsObject:state.toolIntent]&&
       [binding[@"identity"] isKindOfClass:NSString.class]&&[binding[@"index"] isKindOfClass:NSNumber.class]){
        handoff=@{@"owner":@(state.ownerIdentity),@"identity":binding[@"identity"],@"index":binding[@"index"],@"tool":state.toolIntent};
    }
    ProbeReopenVerification* pending=self.reopenVerification;
    if(reopen&&pending.edit==state&&pending.request){
        const auto activation=state.reopenActivation;
        const auto resume=bridge_probe::retainEditReopen(state.sessionId);
        if(!resume)return bridge_probe::NoConnection;
        // Detach before completeEdit calls cleanup. A failed verification
        // (including an older service without native-read) can then issue
        // one fresh DoVerb on the original site without keeping the edit.
        pending.edit=nil;
        pending.recover=^{
            if(self.activation!=activation)return;
            self.reopenToolHandoff=handoff;
            if(resume()!=bridge_probe::Ok)lastError=LaunchFailure;
            if(self.reopenToolHandoff==handoff)self.reopenToolHandoff=nil;
        };
        const auto result=bridge_probe::completeEdit(state.sessionId,nullptr,0,false);
        if(self.reopenVerification!=pending)return result;
        if(result!=bridge_probe::Ok){[self cancelReopenVerification];return result;}
        __weak ProbeReopenVerification* weak=pending;
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW,2*NSEC_PER_SEC),dispatch_get_main_queue(),^{
            ProbeReopenVerification* timedOut=weak;
            if(!timedOut||self.reopenVerification!=timedOut)return;
            [self cancelReopenVerification];
            timedOut.recover();
        });
        return result;
    }
    if(handoff)self.reopenToolHandoff=handoff;
    bridge_probe::HResult result=bridge_probe::completeEdit(state.sessionId,nullptr,0,false,reopen);
    // The real object reopens synchronously. If it did not consume the token,
    // retire it here so a cancelled/failed reopen cannot affect another edit.
    if(self.reopenToolHandoff==handoff)self.reopenToolHandoff=nil;
    return result;
}
- (void)poll:(ProbeEditState*)state {
    if(![self active:state]||state.request||state.ticketConsumed)return;if(state.expires.timeIntervalSinceNow<=0){[self fail:state code:Expired];return;}
    const auto sequence=++state.pollSequence;
    const auto pollActivation=state.activation;
    NSString* ticket=state.ticket;
    NSMutableDictionary* body=[@{@"ticket":ticket} mutableCopy];
    if(!state.legacyPoll&&![self wantsReopen:state]){
        body[@"waitMs"]=@(bridge_probe::native_poll::waitMilliseconds(self.interval));
        if(state.enrichmentStarted&&!state.legacyDocumentClaim)body[@"documentClaimed"]=@YES;
    }
    const auto started=std::chrono::steady_clock::now();
    state.request=[self request:@"/api/native-poll" body:body reply:^(NSDictionary* json,NSError* error){
        ProbeEditState* current=state;
        if(current.pollSequence!=sequence)return;
        ++current.pollSequence;
        if(![self active:current]){
            if([json[@"state"] isEqual:@"complete"])[self rejectDelivery:current ticket:ticket];
            return;
        }
        current.request=nil;
        const auto elapsed=std::chrono::duration<double>(std::chrono::steady_clock::now()-started).count();
        if(body[@"waitMs"]&&[error.domain isEqual:@"NativeEquationHTTP"]&&error.code==400){
            // Older strict services reject unknown fields before taking a ticket.
            if(body[@"documentClaimed"])current.legacyDocumentClaim=YES;
            else current.legacyPoll=YES;
            [self schedule:current];return;
        }
        if(error){if(++current.failures<=3)[self schedule:current after:self.interval];else[self fail:current code:NetworkFailure];return;}current.failures=0;
        id status=json[@"state"];
        if([status isEqual:@"editing"]){
            BOOL actionable=[self wantsReopen:current];
            BOOL rebind=[json[@"rebindDocument"] boolValue];
            if(rebind&&current.retainedOwnerOnly&&!current.rebindingDocument&&!current.rebindRequest){
                actionable=actionable||!current.sawRebind;
                [self startDocumentRebind:current];
            }
            current.sawRebind=rebind;
            if([json[@"loadDocument"] boolValue]&&!current.enrichmentStarted&&[current.bindingContext[@"scope"] isEqual:@"selection"]){
                actionable=YES;
                current.enrichmentStarted=YES;current.enrichingDocument=YES;current.awaitingDocument=YES;current.requiresDocumentCapture=YES;current.captureRequested=NO;current.captureAttempts=0;
                current.cataloguePreview=[json[@"cataloguePreview"] isEqual:@YES];
                if(current.cataloguePreview){
                    current.compressedCatalogue=[json[@"catalogueEncoding"] isEqual:@"deflate-base64"];
                    current.catalogueParts=[NSMutableArray array];
                }
                current.activationBinding=current.bindingContext;current.documentDeadline=[NSDate dateWithTimeIntervalSinceNow:60];
                if(current.activation==self.activation){[self requestCapture:current];[self scheduleCaptureDeadline:current];}else [self captureFailed:current];
            }
            [self bringForward:current];
            // An older poll may have produced "editing" before the new verb.
            // Only a fresh poll or this activation's read can confirm it.
            if(current.ticketForwarded&&current.reopenActivation==pollActivation)current.reopenRequested=NO;
            const auto delay=bridge_probe::native_poll::idleDelay(self.interval,[body[@"waitMs"] intValue],elapsed);
            [self schedule:current after:actionable?0:delay];
            return;
        }
        // A validated final poll already consumed the ticket. The OLE finish
        // hook calls cleanup synchronously, before returning to this callback.
        BOOL navigate=[status isEqual:@"navigate"];
        if(navigate||[status isEqual:@"cancelled"]){
            id index=json[@"index"];
            if(navigate&&(![index isKindOfClass:NSNumber.class]||[index intValue]<0||[index intValue]>10000||[index doubleValue]!=[index intValue])){
                [self fail:current code:InvalidReply];return;
            }
            current.ticketConsumed=YES;
            const BOOL reopen=!current.ticketForwarded&&[self wantsReopen:current];
            if(navigate&&!reopen&&current.activation==self.activation)EquationLabSetNavigationTarget([index intValue]);
            auto hr=navigate?bridge_probe::completeEdit(current.sessionId,nullptr,0,false,reopen):[self completeCancelledState:current];
            if(hr!=bridge_probe::Ok&&[self active:current]){
                current.ticketConsumed=NO;[self fail:current code:ApplyFailure];
            }
            return;
        }
        if(![status isEqual:@"complete"]){[self fail:current code:InvalidReply];return;}
        if(self.reopenVerification.edit==current)[self cancelReopenVerification];
        // An activation during this poll only needs cancellation recovery,
        // even if the save beats the queued bringForward to the main thread.
        if(current.ticketForwarded||current.reopenActivation!=pollActivation)current.reopenRequested=NO;
        if(json[@"target"]&&current.rebindRequest){
            // Poll and rebind use separate connections. Keep this single
            // delivery until the exact snapshot is accepted or rejected.
            current.ticketConsumed=YES;
            current.deferredTarget=json;
            return;
        }
        [self deliverComplete:json forState:current];
    }];
}
- (void)deliverComplete:(NSDictionary*)json forState:(ProbeEditState*)current {
    @autoreleasepool {
        id source=json[@"native"],preview=json[@"pdf"],width=json[@"width"],height=json[@"height"];
        const NSUInteger maxB64=((MaxBlob+2)/3)*4;
        if(![source isKindOfClass:NSString.class]||[source length]>maxB64||![preview isKindOfClass:NSString.class]||[preview length]>maxB64||![width isKindOfClass:NSNumber.class]||![height isKindOfClass:NSNumber.class]){[self failResult:current code:InvalidReply];return;}
        double w=[width doubleValue],h=[height doubleValue];
        if(w<1||h<1||w>INT32_MAX||h>INT32_MAX||w!=static_cast<std::int32_t>(w)||h!=static_cast<std::int32_t>(h)){[self failResult:current code:InvalidReply];return;}
        NSData* native=[[NSData alloc] initWithBase64EncodedString:source options:0];NSData* pdf=[[NSData alloc] initWithBase64EncodedString:preview options:0];
        if(!nativeValid(native)||!pdf.length||pdf.length>MaxBlob){[self failResult:current code:InvalidReply];return;}
        CGDataProviderRef provider=CGDataProviderCreateWithCFData((__bridge CFDataRef)pdf);CGPDFDocumentRef document=provider?CGPDFDocumentCreateWithProvider(provider):nullptr;
        bool validPdf=document&&CGPDFDocumentGetNumberOfPages(document)==1;
        if(document)CGPDFDocumentRelease(document);if(provider)CGDataProviderRelease(provider);
        if(!validPdf){[self failResult:current code:InvalidReply];return;}
        id targetValue=json[@"target"],numberingValue=json[@"numbering"];
        if(current.retainedOwnerOnly&&(numberingValue||targetValue||bridge_probe::editObjectIdentity(current.sessionId)!=current.ownerIdentity)){[self failResult:current code:InvalidReply];return;}
        if(numberingValue){
            if(!self.numberingSupportRegistered||![numberingValue isKindOfClass:NSDictionary.class]||[numberingValue count]!=static_cast<NSUInteger>(2+(numberingValue[@"context"]?1:0)+(numberingValue[@"existingRevision"]?1:0))||![numberingValue[@"format"] isKindOfClass:NSString.class]||[numberingValue[@"format"] length]<1||[numberingValue[@"format"] length]>128||![@[@"left",@"right"] containsObject:numberingValue[@"side"]]||[numberingValue[@"format"] rangeOfCharacterFromSet:NSCharacterSet.controlCharacterSet].location!=NSNotFound){[self failResult:current code:InvalidReply];return;}
        }
        NSNumber* existingRevision=numberingValue[@"existingRevision"];
        if(existingRevision&&(!self.numberingExistingSupportRegistered||numberingValue[@"context"]||
            ![existingRevision isKindOfClass:NSNumber.class]||CFGetTypeID((__bridge CFTypeRef)existingRevision)==CFBooleanGetTypeID()||
            existingRevision.doubleValue!=existingRevision.intValue||existingRevision.intValue<0||existingRevision.intValue>2147483646)){
            [self failResult:current code:InvalidReply];return;
        }
        if(numberingValue[@"context"]){
            NSDictionary* context=numberingValue[@"context"];
            if(!self.numberingContextSupportRegistered||![context isKindOfClass:NSDictionary.class]||context.count!=4){[self failResult:current code:InvalidReply];return;}
            for(NSString* key in @[@"chapter",@"section",@"expectedChapter",@"expectedSection"]){
                NSNumber* value=context[key];int minimum=[key hasPrefix:@"expected"]?0:1;
                if(![value isKindOfClass:NSNumber.class]||CFGetTypeID((__bridge CFTypeRef)value)==CFBooleanGetTypeID()||value.doubleValue!=value.intValue||value.intValue<minimum||value.intValue>32767){[self failResult:current code:InvalidReply];return;}
            }
        }
        if(targetValue&&![targetValue isKindOfClass:NSDictionary.class]){[self failResult:current code:InvalidReply];return;}
        NSDictionary* target=targetValue;
        if(target){
            id index=target[@"index"],expected=target[@"expectedNativeSha256"],identity=target[@"documentIdentity"];
            NSCharacterSet* badDigest=[[NSCharacterSet characterSetWithCharactersInString:@"0123456789abcdef"] invertedSet];
            NSDictionary* binding=current.bindingContext;
            if(![target isKindOfClass:NSDictionary.class]||![index isKindOfClass:NSNumber.class]||[index intValue]<0||[index intValue]>10000||[index doubleValue]!=[index intValue]||![expected isKindOfClass:NSString.class]||[expected length]!=64||[expected rangeOfCharacterFromSet:badDigest].location!=NSNotFound||![identity isKindOfClass:NSString.class]||![identity isEqual:binding[@"identity"]]||![binding[@"snapshot"] isKindOfClass:NSNumber.class]||[binding[@"snapshot"] intValue]<=0||self.backgroundSave){
                [self failResult:current code:InvalidReply];return;
            }
            if(existingRevision&&(![index isEqual:binding[@"index"]]||![existingRevision isEqual:binding[@"numberingRevision"]]||![nativeDigest(native) isEqual:expected])){
                [self failResult:current code:InvalidReply];return;
            }
            ProbeBackgroundSave* save=[ProbeBackgroundSave new];save.ticket=current.ticket;save.session=[NSString stringWithFormat:@"%llu",static_cast<unsigned long long>(current.sessionId)];save.native=native;save.pdf=pdf;save.extent={static_cast<std::int32_t>(w),static_cast<std::int32_t>(h)};save.index=[index intValue];save.expectedDigest=expected;save.binding=binding;save.numbering=numberingValue;self.backgroundSave=save;
            // Release the previous object's edit ownership. Its data is never
            // applied to the target; only the target's subsequent real DoVerb
            // is allowed to supply a client site for the prepared save.
            current.receiptClaimed=YES;
            current.ticketConsumed=YES;
            auto hr=bridge_probe::completeEdit(current.sessionId,nullptr,0,false);
            if(hr!=bridge_probe::Ok){current.ticketConsumed=NO;[self ackBackground:save ok:NO];[self fail:current code:ApplyFailure];return;}
            EquationLabWakeWordHost();
            dispatch_after(dispatch_time(DISPATCH_TIME_NOW,10*NSEC_PER_SEC),dispatch_get_main_queue(),^{if(self.backgroundSave==save){if(save.nativeApplied)[self ackBackgroundUncertain:save];else [self ackBackground:save ok:NO];}});
            return;
        }
        if(numberingValue){[self failResult:current code:InvalidReply];return;}
        // commitEdit synchronously runs the client's SaveObject contract and
        // separates commit outcome from any subsequent reopen DoVerb failure.
        NSString* ackTicket=current.ticket;
        NSString* ackSession=[NSString stringWithFormat:@"%llu",static_cast<unsigned long long>(current.sessionId)];
        const BOOL reopenRequested=[self wantsReopen:current];
        current.receiptClaimed=YES;
        current.applyingCommit=YES;
        self.applying=YES;
        struct AfterCommitContext {
            __unsafe_unretained ProbeEditorTransport* transport;
            __unsafe_unretained NSString* ticket;
            __unsafe_unretained NSString* session;
            BOOL ackSent;
        };
        AfterCommitContext afterCtx{self,ackTicket,ackSession,NO};
        auto onCommitted=[](void* raw){
            auto* ctx=static_cast<AfterCommitContext*>(raw);
            ctx->transport.applying=NO;
            ctx->ackSent=YES;
            [ctx->transport sendReceipt:@{@"ticket":ctx->ticket,@"session":ctx->session,@"ok":@YES} attempt:0];
        };
        current.ticketConsumed=YES;
        auto commitResult=bridge_probe::commitEdit(
            current.sessionId,
            static_cast<const std::uint8_t*>(native.bytes),native.length,
            static_cast<const std::uint8_t*>(pdf.bytes),pdf.length,
            {static_cast<std::int32_t>(w),static_cast<std::int32_t>(h)},
            reopenRequested,
            onCommitted,
            &afterCtx);
        self.applying=NO;
        current.applyingCommit=NO;
        if(commitResult.commitResult==bridge_probe::Ok){
            if(!afterCtx.ackSent){
                [self sendReceipt:@{@"ticket":ackTicket,@"session":ackSession,@"ok":@YES} attempt:0];
            }
            if(reopenRequested&&commitResult.reopenResult!=bridge_probe::Ok){
                lastError=LaunchFailure;
            }
        }else{
            current.ticketConsumed=NO;
            NSDictionary* ackBody=commitResult.uncertain
                ?@{@"ticket":ackTicket,@"session":ackSession,@"ok":@NO,@"uncertain":@YES}
                :@{@"ticket":ackTicket,@"session":ackSession,@"ok":@NO};
            [self request:@"/api/native-ack" body:ackBody reply:^(NSDictionary*,NSError*){}];
            [self fail:current code:ApplyFailure];
        }
    }
}
@end

std::int32_t EquationLabQueueEditorTool(NSString* tool){
    if(!NSThread.isMainThread||!transport||![@[@"typography",@"spacing",@"export",@"numbering"] containsObject:tool])return -1;
    for(ProbeEditState* state in transport.edits.allValues){
        if(!state.terminal&&state.activation==transport.activation){state.toolIntent=tool;return 0;}
    }
    return -3;
}

namespace bridge_probe {
namespace {
HResult openTransport(std::uint64_t id,const std::uint8_t* data,std::size_t size,void*){
    if(!NSThread.isMainThread)return WrongThread;
    if(!transport||!data||size<29||size>MaxBlob)return InvalidArgument;
    if(transport.edits.count>=16&&!transport.edits[@(id)])return Unexpected;
    NSData* native=[NSData dataWithBytes:data length:size];if(!nativeValid(native))return StorageHeaderError;
    [transport begin:id native:native];return Ok;
}
void cancelTransport(std::uint64_t id,void*){if(NSThread.isMainThread)[transport cleanup:id];}
void forgetTransportOwner(std::uint64_t id,void*){
    auto forget=^{if(id)[transport forgetOwner:id];else{documentCapturedAt=nil;[transport invalidateDocuments];}};
    if(NSThread.isMainThread)forget();else dispatch_async(dispatch_get_main_queue(),forget);
}
void writtenTransportOwner(std::uint64_t id,const std::uint8_t*,std::size_t,void*){
    if(!NSThread.isMainThread)return;
    // Word may replace the OLE character during SaveObject, invalidating even
    // duplicated VBA ranges. Updating the hash cannot make that old anchor
    // fresh. A later activation must capture its exact current selection (or
    // consume a new preactivation anchor) instead of retrying the written one.
    [transport forgetOwner:id];
}
}
HResult installEditorTransport(){
    if(!NSThread.isMainThread)return WrongThread;
    if(!transport)transport=[ProbeEditorTransport new];
    if(inWord()){
        EquationLabInstallWordHostPump();
        auto requestResult=installWordDocumentRequests();if(requestResult!=0)return static_cast<HResult>(requestResult);
    }
    setEditorHooks(openTransport,nullptr);setEditorCancelHook(cancelTransport);setEditorOwnerForgetHook(forgetTransportOwner);setEditorOwnerWrittenHook(writtenTransportOwner);return Ok;
}
HResult installEditorTransportForTesting(std::uint16_t port,LaunchEditorUrl launch,void* context,std::uint32_t interval){
    if(inWord()||!port||!launch||interval<1||interval>60000)return InvalidArgument;
    if(editorTransportActive()||transport.backgroundSave)return Unexpected;
    auto hr=installEditorTransport();if(hr!=Ok)return hr;
    transport.baseURL=[NSString stringWithFormat:@"http://127.0.0.1:%u",port];transport.launch=launch;transport.launchContext=context;transport.interval=interval;lastError=0;return Ok;
}
std::uint32_t editorTransportActive(){
    auto count=static_cast<std::uint32_t>(transport.edits.count);
    // A direct target commit deliberately has no second HTTP edit state.
    // Still expose its synchronous activation/save as active so VBA's
    // selection handlers cannot re-enter WordOpenXML from SaveObject.
    return count?count:(transport.applying||transport.backgroundSave.claimed?1:0);
}
std::uint32_t editorTransportLastError(){return lastError.load();}
}
void EquationLabDocumentContextDidCapture(){documentCapturedAt=NSDate.date;if(transport){++transport.captureSerial;[transport documentReady];}}
void EquationLabDocumentContextWillCapture(){documentCapturedAt=nil;}
void EquationLabDocumentContextDidClearSelection(){documentCapturedAt=nil;}
void EquationLabDocumentContextDidClear(){documentCapturedAt=nil;EquationLabClearDocumentActivationAnchor();if(transport){[transport invalidateDocuments];for(ProbeEditState* state in transport.edits.allValues)if(state.awaitingDocument&&state.requiresDocumentCapture&&state.activation==transport.activation)[transport requestCapture:state];}}
void EquationLabDocumentContextDidCloseIdentity(std::int32_t identity){
    if(!NSThread.isMainThread||identity<=0||!transport)return;
    EquationLabClearDocumentActivationAnchor();
    NSString* suffix=[NSString stringWithFormat:@":%d",identity];NSMutableArray<NSNumber*>* owners=[NSMutableArray array];
    for(NSNumber* owner in transport.ownerCaptureBindings){if([transport.ownerCaptureBindings[owner][@"identity"] hasSuffix:suffix])[owners addObject:owner];}
    // The first fallback can precede the owner cache. The host request
    // also keeps its own copy of the anchor until the capture is finished.
    ProbeEditState* captureState=nil;
    if([transport.captureRequest.binding[@"identity"] hasSuffix:suffix]){
        captureState=transport.captureRequest.state;
        [transport clearCaptureRequest];lastCaptureState=CaptureSuperseded;
    }
    NSMutableArray<ProbeEditState*>* pending=[NSMutableArray array];
    for(ProbeEditState* state in transport.edits.allValues){
        const BOOL closing=[state.documentContext[@"identity"] hasSuffix:suffix];
        const BOOL activation=[state.activationBinding[@"identity"] hasSuffix:suffix];
        const BOOL retained=[state.retainedActivationBinding[@"identity"] hasSuffix:suffix];
        if(activation)state.activationBinding=nil;
        if(retained)state.retainedActivationBinding=nil;
        if(state.awaitingDocument&&(activation||retained||state==captureState||[owners containsObject:@(state.ownerIdentity)])){
            if(transport.captureRequest.state==state)[transport clearCaptureRequest];
            state.awaitingDocument=NO;state.captureRequested=NO;
            if(state.rebindingDocument||state.enrichingDocument)[transport captureFailed:state];
            else [pending addObject:state];
        }else if(closing&&state.rebindingDocument){
            // Once sent, Node may have committed already. Invalidate the local
            // binding without trying to roll that commit back via failed:true.
            [state.rebindRequest cancel];state.rebindRequest=nil;
            state.documentContext=nil;state.activationBinding=nil;state.retainedActivationBinding=nil;
            state.rebindingDocument=NO;state.retryingLiveCapture=NO;state.captureRequested=NO;
            if(state.deferredTarget)[pending addObject:state];
        }else if(closing&&state.enrichmentRequest){
            [state.enrichmentRequest cancel];state.enrichmentRequest=nil;
            state.documentContext=nil;[transport captureFailed:state];
        }else if(state.opening&&closing)[pending addObject:state];
        // A successful rebind has already discarded documentContext.
        if(!state.enrichingDocument&&[state.bindingContext[@"identity"] hasSuffix:suffix])state.bindingContext=nil;
    }
    ProbeBackgroundSave* save=transport.backgroundSave;
    if(!transport.applying&&!save.nativeApplied&&[save.binding[@"identity"] hasSuffix:suffix])[transport ackBackground:save ok:NO];
    for(ProbeEditState* state in pending){lastCaptureState=CaptureSuperseded;[transport fail:state code:InvalidReply];}
    for(NSNumber* owner in owners)[transport forgetOwner:owner.unsignedLongLongValue];
}
extern "C" __attribute__((visibility("default")))
bridge_probe::HResult MathTypeBridgeInstallTransportForTesting(std::uint16_t port,bridge_probe::LaunchEditorUrl launch,void* context,std::uint32_t interval){return bridge_probe::installEditorTransportForTesting(port,launch,context,interval);}
extern "C" __attribute__((visibility("default")))
std::uint32_t MathTypeBridgeTransportActive(){return bridge_probe::editorTransportActive();}
extern "C" __attribute__((visibility("default")))
std::uint32_t MathTypeBridgeDocumentCaptureState(){return lastCaptureState.load();}
extern "C" __attribute__((visibility("default")))
std::uint32_t MathTypeBridgeDocumentCaptureAllowed(){
    if(!NSThread.isMainThread)return 0;
    // The user can select another equation while the old editor is still
    // open. Freeze THAT selection too. Only synchronous SaveObject callbacks
    // must avoid re-entering WordOpenXML during a persistence operation.
    return transport&&!transport.applying&&!transport.backgroundSave.claimed?1:0;
}
// VBA uses integer commands only. Take is one-shot and never claims inside
// SaveObject; getters refer exclusively to that same latest activation.
extern "C" __attribute__((visibility("default")))
std::int32_t MathTypeBridgeCaptureWatch(){
    // Cached owner bindings can outlive every edit. Only pending work needs
    // another pass through Word's VBA callback.
    return NSThread.isMainThread&&transport&&(bridge_probe::wordDocumentRequestWatch()||
        transport.edits.count||transport.backgroundSave||transport.captureRequest||
        EquationLabPreCapturedActivationIsPending()||EquationLabActivationAnchorIsPending())?1:0;
}
extern "C" __attribute__((visibility("default")))
std::int32_t MathTypeBridgeTakeDocumentCaptureRequest(){return NSThread.isMainThread?[transport takeCaptureRequest]:0;}
extern "C" __attribute__((visibility("default")))
std::int32_t MathTypeBridgeDocumentCaptureIsEnrichment(){return NSThread.isMainThread&&transport.captureRequest.claimed&&transport.captureRequest.state.enrichingDocument?1:0;}
extern "C" __attribute__((visibility("default")))
std::int32_t MathTypeBridgeDocumentCaptureRequiresLiveXML(){return NSThread.isMainThread&&transport.captureRequest.claimed&&transport.captureRequest.state.retryingLiveCapture?1:0;}
extern "C" __attribute__((visibility("default")))
std::int32_t MathTypeBridgeDocumentCaptureRequestToken(){return NSThread.isMainThread&&transport.captureRequest.claimed?transport.captureRequest.token:0;}
void EquationLabPublishDocumentCataloguePart(NSDictionary* part){if(NSThread.isMainThread)[transport publishCataloguePart:part];}
extern "C" __attribute__((visibility("default")))
std::int32_t MathTypeBridgeDocumentCaptureSnapshot(){return NSThread.isMainThread&&transport.captureRequest.claimed?[transport.captureRequest.binding[@"snapshot"] intValue]:0;}
extern "C" __attribute__((visibility("default")))
std::int32_t MathTypeBridgeDocumentCaptureIndex(){
    // VBA uses zero for an unbound request, and one-based indices only when
    // a retained Document+Range is present. Messaging nil returns zero;
    // adding one before checking the binding would fabricate formula 1.
    return NSThread.isMainThread&&transport.captureRequest.claimed&&transport.captureRequest.binding
        ?[transport.captureRequest.binding[@"index"] intValue]+1:0;
}
extern "C" __attribute__((visibility("default")))
std::int32_t MathTypeBridgeDocumentCaptureIdentity(){return NSThread.isMainThread&&transport.captureRequest.claimed?[[transport.captureRequest.binding[@"identity"] componentsSeparatedByString:@":"].lastObject intValue]:0;}
extern "C" __attribute__((visibility("default")))
std::int32_t MathTypeBridgeFinishDocumentCaptureRequest(){return NSThread.isMainThread?[transport finishCaptureRequest:YES]:-1;}
extern "C" __attribute__((visibility("default")))
std::int32_t MathTypeBridgeFailDocumentCaptureRequest(){return NSThread.isMainThread?[transport finishCaptureRequest:NO]:-1;}
extern "C" __attribute__((visibility("default")))
std::int32_t MathTypeBridgeTakeBackgroundSave(){
    if(!NSThread.isMainThread||!transport||transport.edits.count)return 0;
    ProbeBackgroundSave* save=transport.backgroundSave;if(!save||save.claimed)return 0;
    save.claimed=YES;return [save.binding[@"snapshot"] intValue];
}
extern "C" __attribute__((visibility("default")))
std::int32_t MathTypeBridgeBackgroundSaveIndex(){return NSThread.isMainThread&&transport.backgroundSave.claimed?transport.backgroundSave.index+1:0;}
extern "C" __attribute__((visibility("default")))
std::int32_t MathTypeBridgeRegisterNumberingSupport(){if(!NSThread.isMainThread||!transport)return -1;transport.numberingSupportRegistered=YES;return 0;}
extern "C" __attribute__((visibility("default")))
std::int32_t MathTypeBridgeRegisterNumberingContextSupport(){if(!NSThread.isMainThread||!transport)return -1;transport.numberingContextSupportRegistered=YES;return 0;}
extern "C" __attribute__((visibility("default")))
std::int32_t MathTypeBridgeRegisterNumberingExistingSupport(){if(!NSThread.isMainThread||!transport)return -1;transport.numberingExistingSupportRegistered=YES;return 0;}
extern "C" __attribute__((visibility("default")))
std::int32_t MathTypeBridgeBackgroundNumberingExistingRevision(){
    ProbeBackgroundSave* save=NSThread.isMainThread?transport.backgroundSave:nil;
    NSNumber* revision=save.claimed?save.numbering[@"existingRevision"]:nil;
    return revision?revision.intValue:-1;
}
extern "C" __attribute__((visibility("default")))
std::int32_t MathTypeBridgeBackgroundNumberingSide(){if(!NSThread.isMainThread)return -1;ProbeBackgroundSave* save=transport.backgroundSave;if(!save.claimed||!save.nativeApplied||!save.numbering)return 0;return [save.numbering[@"side"] isEqual:@"left"]?1:2;}
extern "C" __attribute__((visibility("default")))
std::int32_t MathTypeBridgeBackgroundNumberingNext(){if(!NSThread.isMainThread)return -1;ProbeBackgroundSave* save=transport.backgroundSave;if(!save.claimed||!save.nativeApplied||!save.numbering)return -1;NSString* format=save.numbering[@"format"];if(save.numberingCursor>=format.length)return 0;return static_cast<std::int32_t>([format characterAtIndex:save.numberingCursor++])+1;}
static std::int32_t backgroundNumberingCounter(NSString* key){
    if(!NSThread.isMainThread)return -1;
    ProbeBackgroundSave* save=transport.backgroundSave;
    if(!save.claimed||!save.nativeApplied||!save.numbering)return -1;
    NSDictionary* context=save.numbering[@"context"];
    return context?[context[key] intValue]:([key hasPrefix:@"expected"]?-1:0);
}
extern "C" __attribute__((visibility("default")))
std::int32_t MathTypeBridgeBackgroundNumberingChapter(){return backgroundNumberingCounter(@"chapter");}
extern "C" __attribute__((visibility("default")))
std::int32_t MathTypeBridgeBackgroundNumberingSection(){return backgroundNumberingCounter(@"section");}
extern "C" __attribute__((visibility("default")))
std::int32_t MathTypeBridgeBackgroundNumberingExpectedChapter(){return backgroundNumberingCounter(@"expectedChapter");}
extern "C" __attribute__((visibility("default")))
std::int32_t MathTypeBridgeBackgroundNumberingExpectedSection(){return backgroundNumberingCounter(@"expectedSection");}
static std::int32_t finishBackgroundNumbering(BOOL displayOnly){
    if(!NSThread.isMainThread)return -1;
    ProbeBackgroundSave* save=transport.backgroundSave;
    if(!save.claimed||!save.nativeApplied||!save.numbering)return -1;
    save.displayOnlyNumbering=displayOnly;
    [transport ackBackground:save ok:YES];
    return 0;
}
extern "C" __attribute__((visibility("default")))
std::int32_t MathTypeBridgeFinishBackgroundNumbering(){return finishBackgroundNumbering(NO);}
extern "C" __attribute__((visibility("default")))
std::int32_t MathTypeBridgeFinishBackgroundNumberingDisplayOnly(){return finishBackgroundNumbering(YES);}
extern "C" __attribute__((visibility("default")))
std::int32_t MathTypeBridgeFailBackgroundSave(){if(!NSThread.isMainThread)return -1;ProbeBackgroundSave* save=transport.backgroundSave;if(save){if(save.nativeApplied)[transport ackBackgroundUncertain:save];else [transport ackBackground:save ok:NO];}return 0;}
extern "C" __attribute__((visibility("default")))
std::int32_t MathTypeBridgeBackgroundSaveActivationFinished(){return MathTypeBridgeFailBackgroundSave();}
extern "C" __attribute__((visibility("default")))
bridge_probe::HResult MathTypeBridgeSetTransportDocumentForTesting(const char* json){
    if(inWord()||!NSThread.isMainThread||!transport.launch)return bridge_probe::InvalidArgument;
    if(!json){transport.testDocumentContext=nil;return bridge_probe::Ok;}
    NSData* bytes=[[NSString stringWithUTF8String:json] dataUsingEncoding:NSUTF8StringEncoding];id context=[NSJSONSerialization JSONObjectWithData:bytes options:0 error:nil];
    if(![context isKindOfClass:NSDictionary.class])return bridge_probe::InvalidArgument;transport.testDocumentContext=context;EquationLabDocumentContextDidCapture();return bridge_probe::Ok;
}
extern "C" __attribute__((visibility("default")))
bridge_probe::HResult MathTypeBridgeArmDocumentActivationForTesting(const char* json){
    if(inWord()||!NSThread.isMainThread||!transport.launch||!json)return bridge_probe::InvalidArgument;
    NSData* bytes=[[NSString stringWithUTF8String:json] dataUsingEncoding:NSUTF8StringEncoding];id context=[NSJSONSerialization JSONObjectWithData:bytes options:0 error:nil];
    if(![context isKindOfClass:NSDictionary.class]||!EquationLabArmDocumentActivationAnchor(context))return bridge_probe::InvalidArgument;
    return bridge_probe::Ok;
}
extern "C" __attribute__((visibility("default")))
std::uint32_t MathTypeBridgeActivationAnchorPendingForTesting(){return !inWord()&&NSThread.isMainThread?EquationLabActivationAnchorIsPending():0;}
extern "C" __attribute__((visibility("default")))
std::uint64_t MathTypeBridgeLastOwnerIdentityForTesting(){return inWord()?0:transport.lastOwnerIdentity;}
extern "C" __attribute__((visibility("default")))
bridge_probe::HResult MathTypeBridgeClearTransportDocumentsForTesting(){if(inWord()||!NSThread.isMainThread||!transport.launch)return bridge_probe::InvalidArgument;EquationLabDocumentContextDidClear();return bridge_probe::Ok;}
extern "C" __attribute__((visibility("default")))
bridge_probe::HResult MathTypeBridgeAgeTransportCaptureForTesting(double age){if(inWord()||!NSThread.isMainThread||!transport.launch||age<0||age>60)return bridge_probe::InvalidArgument;documentCapturedAt=[NSDate dateWithTimeIntervalSinceNow:-age];return bridge_probe::Ok;}
extern "C" __attribute__((visibility("default")))
std::uint32_t MathTypeBridgeTransportLastError(){return bridge_probe::editorTransportLastError();}
