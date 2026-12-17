#include "word_host_pump.hpp"
#import <AppKit/AppKit.h>
#include "word_insertion.hpp"
#include "word_document_requests.hpp"
#include "word_temporary_files.hpp"
#include "native_poll.hpp"
#include "word_open_retry.hpp"
#include "word_document_encoding.hpp"
#include <cstring>
#include <cerrno>
#include <climits>
#include <fcntl.h>
#include <os/log.h>
#include <sys/stat.h>
#include <unistd.h>

using ELWordInsertionOutcome=WordInsertionOutcome;
static constexpr auto ELWordInsertionOutcomeFailed=WordInsertionOutcome::Failed;
static constexpr auto ELWordInsertionOutcomeCommitted=WordInsertionOutcome::Committed;
static constexpr auto ELWordInsertionOutcomeUnconfirmed=WordInsertionOutcome::Unconfirmed;

// Share the bounded, nonredirecting HTTP client and cooperative activation
// used by existing OLE edits. No network wait runs on Word's main thread.
id EquationLabTransportRequest(NSString*,NSDictionary*,void(^)(NSDictionary*,NSError*));
void EquationLabTransportLaunch(NSString*,void(^)(NSError*));
void EquationLabDiscardDocumentParts();

@interface ELWordInsertion : NSObject
@property(nonatomic,strong) NSURL* directory;
@property(nonatomic,copy) NSString* session;
@property(nonatomic,copy) NSString* ticket;
@property(nonatomic,copy) NSString* documentRequestId;
@property(nonatomic,strong) NSDate* documentRequestWatchUntil;
@property(nonatomic,strong) NSDate* documentRequestCheckedAt;
@property(nonatomic) NSUInteger documentRequestFailures;
@property(nonatomic,strong) NSDate* deadline;
@property(nonatomic) NSTimeInterval serviceWakeDeadline;
@property(nonatomic) BOOL wakeAttempted;
@property(nonatomic) BOOL openInFlight;
@property(nonatomic,strong) NSData* fragment;
@property(nonatomic,strong) NSURL* fragmentFile;
@property(nonatomic) int fragmentDescriptor;
@property(nonatomic,strong) dispatch_source_t deliveryCleanup;
@property(nonatomic) NSTimeInterval deliveryCleanupAt;
@property(nonatomic) NSUInteger fileNameCursor;
@property(nonatomic,copy) NSString* mode;
@property(nonatomic,copy) NSString* numberFormat;
@property(nonatomic) NSUInteger numberFormatCursor;
@property(nonatomic,strong) id request;
@property(nonatomic) std::int32_t token;
@property(nonatomic) std::uint64_t generation;
@property(nonatomic) BOOL claimed;
@property(nonatomic) BOOL ended;
@property(nonatomic) NSUInteger attempts;
@property(nonatomic) NSUInteger openRetries;
@property(nonatomic) NSUInteger pollGeneration;
@property(nonatomic) BOOL legacyPoll;
@property(nonatomic) BOOL replayDelivery;
@property(nonatomic,copy) NSDictionary* initialDocument;
@property(nonatomic,strong) NSDate* enrichmentDeadline;
@property(nonatomic,strong) id enrichmentRequest;
@property(nonatomic) BOOL enrichmentClaimed;
@property(nonatomic) BOOL enrichmentFinished;
@property(nonatomic,strong) NSDate* editorLaunchDeadline;
@property(nonatomic) BOOL targetCheckSupport;
@property(nonatomic,copy) NSString* targetCheckNonce;
@property(nonatomic) std::int32_t targetCheckClaim;
@property(nonatomic,strong) NSNumber* targetCheckResult;
- (void)poll;
- (void)schedulePollAfter:(int)milliseconds;
- (void)openWithBody:(NSDictionary*)body;
- (void)checkServiceWakeDeadline;
- (void)checkEditorLaunchDeadline;
@end

@interface ELWordAcknowledgement : NSObject
@property(nonatomic,copy,readonly) NSString* ticket;
@property(nonatomic,copy,readonly) NSString* session;
@property(nonatomic,copy,readonly) NSString* key;
@property(nonatomic,readonly) ELWordInsertionOutcome outcome;
@property(nonatomic,readonly) std::uint64_t generation;
@property(nonatomic,strong) NSDate* deadline;
@property(nonatomic,strong) id request;
@property(nonatomic,copy) NSString* state;
@property(nonatomic) NSUInteger attempts;
- (instancetype)initWithTicket:(NSString*)ticket session:(NSString*)session outcome:(ELWordInsertionOutcome)outcome generation:(std::uint64_t)generation;
- (void)start;
@end

namespace {
ELWordInsertion* insertion;
std::int32_t insertionError=0;
std::int32_t acknowledgementError=0;
std::uint64_t insertionGeneration=0;
std::int32_t insertionTargetCheckSerial=0;
NSMutableDictionary<NSString*,ELWordAcknowledgement*>* pendingAcknowledgements;
NSMutableArray<ELWordAcknowledgement*>* terminalAcknowledgements;
}

static constexpr NSUInteger MaximumAcknowledgementAttempts=5;
static constexpr NSTimeInterval AcknowledgementDeadlineSeconds=50.0;
static constexpr NSTimeInterval AcknowledgementRetryDelays[]={0.25,0.5,1.0,2.0};
static constexpr NSUInteger MaximumRememberedAcknowledgements=64;
static constexpr NSTimeInterval ServiceWakeSeconds=20.0;
static constexpr NSTimeInterval EditorLaunchSeconds=15.0;
static constexpr NSTimeInterval DeliveryCleanupSeconds=20.0;
static constexpr NSTimeInterval ClaimCleanupSeconds=30.0;
static constexpr int InsertionPollInterval=200;

static bool isCurrentInsertion(ELWordInsertion* state) {
    return state&&state==insertion&&!state.ended&&state.generation==insertionGeneration;
}

static void launchInsertion(NSString* url,void(^completion)(NSError*)) {
    EquationLabTransportLaunch(url,^(NSError* error){
        if(NSThread.isMainThread)completion(error);
        else dispatch_async(dispatch_get_main_queue(),^{completion(error);});
    });
}

static void logInsertionFailure(const char* phase,NSInteger code,NSError* error=nil) {
    static os_log_t log=os_log_create("app.equationlab.mac","WordHostInsertion");
    os_log_error(log,"insertion phase=%{public}s result=%ld domain=%{public}@ detail=%ld",
                 phase,static_cast<long>(code),error.domain?:@"",static_cast<long>(error.code));
}

static void logInsertionOpen(const char* phase,NSUInteger retries,NSError* error=nil){
    static os_log_t log=os_log_create("app.equationlab.mac","WordHostInsertion");
    os_log_info(log,"insertion phase=%{public}s retries=%lu domain=%{public}@ detail=%ld",
                phase,static_cast<unsigned long>(retries),error.domain?:@"",static_cast<long>(error.code));
}

static NSDictionary* insertionPollBody(NSString* ticket,NSString* session,BOOL replay) {
    return replay?@{@"ticket":ticket,@"session":session,@"insertionReplay":@YES}:@{@"ticket":ticket,@"session":session};
}

static bool updateInsertionTargetCheck(ELWordInsertion* state,id suppliedNonce){
    if(!state.targetCheckSupport)return true;
    if(!suppliedNonce){
        state.targetCheckNonce=nil;state.targetCheckClaim=0;state.targetCheckResult=nil;
        return true;
    }
    NSCharacterSet* invalid=[[NSCharacterSet characterSetWithCharactersInString:@"0123456789abcdef"] invertedSet];
    if(![suppliedNonce isKindOfClass:NSString.class]||[suppliedNonce length]!=64||[suppliedNonce rangeOfCharacterFromSet:invalid].location!=NSNotFound)return false;
    if([state.targetCheckNonce isEqual:suppliedNonce])return true;
    state.targetCheckNonce=suppliedNonce;
    state.targetCheckClaim=0;state.targetCheckResult=nil;
    EquationLabWakeWordHost();
    return true;
}

static NSMutableDictionary<NSString*,ELWordAcknowledgement*>* acknowledgementQueue() {
    if(!pendingAcknowledgements)pendingAcknowledgements=[NSMutableDictionary dictionary];
    return pendingAcknowledgements;
}
static NSMutableArray<ELWordAcknowledgement*>* acknowledgementHistory() {
    if(!terminalAcknowledgements)terminalAcknowledgements=[NSMutableArray array];
    return terminalAcknowledgements;
}
static NSString* acknowledgementKey(NSString* ticket,NSString* session) {
    return [NSString stringWithFormat:@"%@:%@",ticket,session];
}
static BOOL hasAcknowledgementKey(NSString* key) {
    for(ELWordAcknowledgement* acknowledgement in acknowledgementHistory())if([acknowledgement.key isEqual:key])return YES;
    return NO;
}
static void recordAcknowledgement(ELWordAcknowledgement* acknowledgement) {
    NSMutableArray* history=acknowledgementHistory();
    if([history containsObject:acknowledgement])return;
    [history addObject:acknowledgement];
    while(history.count>MaximumRememberedAcknowledgements)[history removeObjectAtIndex:0];
}

static void queueAcknowledgement(NSString* ticket,NSString* session,ELWordInsertionOutcome outcome,std::uint64_t generation);
static void retireInsertionTicket(NSString* ticket,NSString* session,std::uint64_t generation,BOOL replay) {
    if(!ticket.length)return;
    NSDictionary* body=@{@"ticket":ticket,@"session":session};
    EquationLabTransportRequest(@"/api/native-cancel",body,^(NSDictionary*,NSError*){
        EquationLabTransportRequest(@"/api/native-poll",insertionPollBody(ticket,session,replay),^(NSDictionary* result,NSError*){
            if([result[@"state"] isEqual:@"complete"]){
                queueAcknowledgement(ticket,session,ELWordInsertionOutcomeFailed,generation);
                return;
            }
            // A poll that was already in flight when Word cancelled may have
            // consumed the fragment first. Its callback is ignored after the
            // insertion ends, so recover that delivered receipt by ticket.
            EquationLabTransportRequest(@"/api/native-status",body,^(NSDictionary* status,NSError*){
                if([status[@"state"] isEqual:@"delivered"])queueAcknowledgement(ticket,session,ELWordInsertionOutcomeFailed,generation);
            });
        });
    });
}
static void cancelDeliveryCleanup(ELWordInsertion* state) {
    if(!state.deliveryCleanup)return;
    dispatch_source_cancel(state.deliveryCleanup);
    state.deliveryCleanup=nil;
}
static void endInsertion(ELWordInsertion* state,std::int32_t error,bool cancel) {
    if(!state||state.ended)return;
    state.ended=YES;state.fragment=nil;state.request=nil;state.enrichmentFinished=YES;
    cancelDeliveryCleanup(state);
    if(state.fragmentFile){
        namespace temp=bridge_probe::word_temporary_files;
        const int directory=temp::openDirectory(state.directory);
        if(directory>=0){
            struct stat st{};
            if(!fstat(state.fragmentDescriptor,&st))temp::remove(directory,state.fragmentFile.lastPathComponent.fileSystemRepresentation,st);
            close(directory);
        }else logInsertionFailure("unlink-fragment",errno);
        close(state.fragmentDescriptor);
        state.fragmentFile=nil;
    }
    if(state.enrichmentClaimed)EquationLabDiscardDocumentParts();
    id enrichmentRequest=state.enrichmentRequest;state.enrichmentRequest=nil;
    if([enrichmentRequest respondsToSelector:@selector(cancel)])[enrichmentRequest cancel];
    if(insertion==state){
        insertion=nil;insertionError=error;
        if(error){logInsertionFailure("ended",error);EquationLabWakeWordHost();}
    }
    if(error&&state.documentRequestId.length){
        // A rejected capture or launch must release the App's pending request
        // immediately, even if VBA already reported its synchronous open step.
        EquationLabTransportRequest(@"/api/native-document-cancel",@{@"requestId":state.documentRequestId},^(NSDictionary*,NSError*){});
    }
    if(cancel)retireInsertionTicket(state.ticket,state.session,state.generation,state.replayDelivery);
}

static void finishInsertion(ELWordInsertion* state,ELWordInsertionOutcome outcome) {
    const std::int32_t error=outcome==ELWordInsertionOutcomeCommitted?0:outcome==ELWordInsertionOutcomeFailed?6:7;
    NSString* ticket=state.ticket;NSString* session=state.session;const auto generation=state.generation;
    endInsertion(state,error,false);
    queueAcknowledgement(ticket,session,outcome,generation);
}

static void expireUnclaimedDelivery(ELWordInsertion* state) {
    if(!isCurrentInsertion(state)||!state.fragment||state.claimed)return;
    logInsertionFailure("unclaimed-delivery-timeout",6);
    // No host macro took the fragment, so Word did not apply this insert.
    finishInsertion(state,ELWordInsertionOutcomeFailed);
}

static void scheduleDeliveryCleanup(ELWordInsertion* state) {
    state.deliveryCleanupAt=NSProcessInfo.processInfo.systemUptime+DeliveryCleanupSeconds;
    dispatch_source_t timer=dispatch_source_create(DISPATCH_SOURCE_TYPE_TIMER,0,0,dispatch_get_main_queue());
    if(!timer){expireUnclaimedDelivery(state);return;}
    state.deliveryCleanup=timer;
    __weak ELWordInsertion* weak=state;
    dispatch_source_set_event_handler(timer,^{expireUnclaimedDelivery(weak);});
    dispatch_source_set_timer(timer,dispatch_time(DISPATCH_TIME_NOW,DeliveryCleanupSeconds*NSEC_PER_SEC),DISPATCH_TIME_FOREVER,0);
    dispatch_resume(timer);
}

static void scheduleClaimCleanup(ELWordInsertion* state,NSTimeInterval seconds) {
    __weak ELWordInsertion* weak=state;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW,static_cast<std::int64_t>(seconds*NSEC_PER_SEC)),dispatch_get_main_queue(),^{
        ELWordInsertion* current=weak;
        if(!isCurrentInsertion(current)||!current.claimed)return;
        logInsertionFailure("claimed-completion-timeout",7);
        // Word might have already committed. Never make the claim available
        // again or treat a missing notification as proof of rollback.
        finishInsertion(current,ELWordInsertionOutcomeUnconfirmed);
    });
}

@implementation ELWordAcknowledgement
- (instancetype)initWithTicket:(NSString*)ticket session:(NSString*)session outcome:(ELWordInsertionOutcome)outcome generation:(std::uint64_t)generation {
    if((self=[super init])){
        _ticket=[ticket copy];_session=[session copy];_outcome=outcome;_generation=generation;
        _deadline=[NSDate dateWithTimeIntervalSinceNow:AcknowledgementDeadlineSeconds];_state=@"pending";
    }
    return self;
}
- (NSString*)key {return acknowledgementKey(self.ticket,self.session);}
- (void)finishConfirmed:(BOOL)confirmed {
    if(![self.state isEqual:@"pending"])return;
    self.state=confirmed?@"confirmed":@"unconfirmed";
    id request=self.request;self.request=nil;
    if(!confirmed&&[request respondsToSelector:@selector(cancel)])[request cancel];
    if(acknowledgementQueue()[self.key]==self)[acknowledgementQueue() removeObjectForKey:self.key];
    recordAcknowledgement(self);
    if(self.generation==insertionGeneration)acknowledgementError=self.outcome==ELWordInsertionOutcomeUnconfirmed||!confirmed?7:0;
    if(!confirmed)logInsertionFailure("acknowledgement",7);
}
- (void)retryOrFail {
    if(![self.state isEqual:@"pending"])return;
    if(self.attempts>=MaximumAcknowledgementAttempts||self.deadline.timeIntervalSinceNow<=0){[self finishConfirmed:NO];return;}
    NSUInteger delayIndex=self.attempts-1;
    NSTimeInterval delay=AcknowledgementRetryDelays[delayIndex];
    if(delay>=self.deadline.timeIntervalSinceNow){[self finishConfirmed:NO];return;}
    __weak ELWordAcknowledgement* weakSelf=self;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW,static_cast<std::int64_t>(delay*NSEC_PER_SEC)),dispatch_get_main_queue(),^{
        ELWordAcknowledgement* state=weakSelf;
        if(state&&[state.state isEqual:@"pending"]&&acknowledgementQueue()[state.key]==state)[state send];
    });
}
- (void)send {
    if(![self.state isEqual:@"pending"])return;
    if(self.deadline.timeIntervalSinceNow<=0||self.attempts>=MaximumAcknowledgementAttempts){[self finishConfirmed:NO];return;}
    self.attempts++;
    NSDictionary* body=self.outcome==ELWordInsertionOutcomeUnconfirmed
        ?@{@"ticket":self.ticket,@"session":self.session,@"ok":@NO,@"uncertain":@YES}
        :@{@"ticket":self.ticket,@"session":self.session,@"ok":@(self.outcome==ELWordInsertionOutcomeCommitted)};
    __weak ELWordAcknowledgement* weakSelf=self;
    self.request=EquationLabTransportRequest(@"/api/native-ack",body,^(NSDictionary* result,NSError* error){
        ELWordAcknowledgement* state=weakSelf;
        if(!state||![state.state isEqual:@"pending"]||acknowledgementQueue()[state.key]!=state)return;
        state.request=nil;
        NSString* expected=state.outcome==ELWordInsertionOutcomeUnconfirmed?@"unconfirmed":state.outcome==ELWordInsertionOutcomeCommitted?@"committed":@"failed";
        id returnedState=result[@"state"];
        if(![returnedState isKindOfClass:NSString.class]){
            id receipt=result[@"receipt"];
            returnedState=[receipt isKindOfClass:NSDictionary.class]?receipt[@"state"]:receipt;
        }
        BOOL includesOK=[result[@"ok"] isKindOfClass:NSNumber.class];
        BOOL coherent=!includesOK||(state.outcome==ELWordInsertionOutcomeUnconfirmed?![result[@"ok"] boolValue]:[result[@"ok"] boolValue]);
        if(!error&&coherent&&[returnedState isKindOfClass:NSString.class]&&[returnedState isEqual:expected]){
            [state finishConfirmed:YES];return;
        }
        [state retryOrFail];
    });
}
- (void)start {
    std::int64_t delay=static_cast<std::int64_t>(AcknowledgementDeadlineSeconds*NSEC_PER_SEC);
    __weak ELWordAcknowledgement* weakSelf=self;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW,delay),dispatch_get_main_queue(),^{
        ELWordAcknowledgement* state=weakSelf;
        if(state&&[state.state isEqual:@"pending"])[state finishConfirmed:NO];
    });
    [self send];
}
@end

static void queueAcknowledgement(NSString* ticket,NSString* session,ELWordInsertionOutcome outcome,std::uint64_t generation) {
    if(!ticket.length||!session.length)return;
    NSString* key=acknowledgementKey(ticket,session);
    if(acknowledgementQueue()[key]||hasAcknowledgementKey(key))return;
    ELWordAcknowledgement* acknowledgement=[[ELWordAcknowledgement alloc] initWithTicket:ticket session:session outcome:outcome generation:generation];
    acknowledgementQueue()[key]=acknowledgement;
    if(generation==insertionGeneration)acknowledgementError=outcome==ELWordInsertionOutcomeUnconfirmed?7:0;
    [acknowledgement start];
}

@implementation ELWordInsertion
- (void)checkServiceWakeDeadline {
    // Bound the wait for LaunchServices and the start of each retry. A request
    // already parsing a large snapshot has its own NSURLSession deadline.
    if(isCurrentInsertion(self)&&!self.ticket&&!self.openInFlight&&self.serviceWakeDeadline&&
       NSProcessInfo.processInfo.systemUptime>=self.serviceWakeDeadline){
        logInsertionFailure("open-retry-timeout",1);endInsertion(self,1,false);
    }
}
- (void)checkEditorLaunchDeadline {
    if(isCurrentInsertion(self)&&self.editorLaunchDeadline&&self.editorLaunchDeadline.timeIntervalSinceNow<=0){
        logInsertionFailure("launch-editor-timeout",2);endInsertion(self,2,true);
    }
}
- (void)retryOpenWithBody:(NSDictionary*)body {
    [self checkServiceWakeDeadline];
    if(!isCurrentInsertion(self))return;
    const int delayMs=self.openRetries==0?250:self.openRetries==1?500:1000;
    self.openRetries++;
    __weak ELWordInsertion* weak=self;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW,delayMs*NSEC_PER_MSEC),dispatch_get_main_queue(),^{[weak openWithBody:body];});
}
- (void)openWithBody:(NSDictionary*)body {
    [self checkServiceWakeDeadline];
    if(!isCurrentInsertion(self))return;
    self.openInFlight=YES;
    __weak ELWordInsertion* opening=self;
    // Keep the callback alive after cancellation to retire any ticket the
    // service issued just before Word cancelled the open.
    self.request=EquationLabTransportRequest(@"/api/native-insert-open",body,^(NSDictionary* result,NSError* error){
        NSString* ticket=[result[@"ticket"] isKindOfClass:NSString.class]?result[@"ticket"]:nil;
        NSCharacterSet* invalid=[[NSCharacterSet characterSetWithCharactersInString:@"0123456789abcdef"] invertedSet];
        BOOL valid=ticket.length==64&&[ticket rangeOfCharacterFromSet:invalid].location==NSNotFound;
        BOOL replay=[result[@"insertionReplay"] isEqual:@YES];
        if(!isCurrentInsertion(self)){if(valid)retireInsertionTicket(ticket,self.session,self.generation,replay);return;}
        self.request=nil;self.openInFlight=NO;
        if(error||!valid){
            using namespace bridge_probe::word_open;
            const auto action=recovery(error,Kind::Insertion);
            if(action==Recovery::Fail){
                logInsertionFailure(error?"open":"open-invalid-ticket",1,error);endInsertion(self,1,false);return;
            }
            __weak ELWordInsertion* weak=self;
            if(!self.serviceWakeDeadline){
                self.serviceWakeDeadline=NSProcessInfo.processInfo.systemUptime+ServiceWakeSeconds;
                dispatch_after(dispatch_time(DISPATCH_TIME_NOW,ServiceWakeSeconds*NSEC_PER_SEC),dispatch_get_main_queue(),^{
                    [weak checkServiceWakeDeadline];
                });
            }
            [self checkServiceWakeDeadline];
            if(!isCurrentInsertion(self))return;
            if(action==Recovery::Retry||self.wakeAttempted){
                logInsertionOpen("open-retry",self.openRetries,error);
                [self retryOpenWithBody:body];return;
            }
            self.wakeAttempted=YES;
            if(action==Recovery::Reconnect){
                // A stale keep-alive socket can break while the service is
                // healthy. Reconnect even if LaunchServices stalls or fails.
                logInsertionOpen("open-reconnect",self.openRetries,error);
                [self retryOpenWithBody:body];
                launchInsertion(@"equationlab://wake",^(NSError* wakeError){
                    ELWordInsertion* state=weak;
                    if(wakeError&&isCurrentInsertion(state)&&!state.ticket)
                        logInsertionOpen("wake-during-reconnect",state.openRetries,wakeError);
                });
                return;
            }
            logInsertionOpen("open-wake",self.openRetries,error);
            launchInsertion(@"equationlab://wake",^(NSError* wakeError){
                ELWordInsertion* state=weak;if(!isCurrentInsertion(state))return;
                [state checkServiceWakeDeadline];
                if(!isCurrentInsertion(state))return;
                if(wakeError){logInsertionFailure("wake-service",2,wakeError);endInsertion(state,2,false);return;}
                [state retryOpenWithBody:body];
            });
            return;
        }
        if(self.openRetries)logInsertionOpen("open-recovered",self.openRetries);
        self.ticket=ticket;self.replayDelivery=replay;
        // A long cold parse plus a retry may outlive an App-initiated request.
        // Do not launch an editor after its cancellation watch has expired.
        if(self.documentRequestId.length&&self.documentRequestWatchUntil.timeIntervalSinceNow<=0){
            logInsertionOpen("open-request-expired",self.openRetries);endInsertion(self,0,true);return;
        }
        NSString* url=[@"equationlab://word-edit/" stringByAppendingString:ticket];
        if(self.documentRequestId.length)url=[url stringByAppendingFormat:@"?request=%@",self.documentRequestId];
        self.editorLaunchDeadline=[NSDate dateWithTimeIntervalSinceNow:EditorLaunchSeconds];
        __weak ELWordInsertion* weak=self;
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW,EditorLaunchSeconds*NSEC_PER_SEC),dispatch_get_main_queue(),^{[weak checkEditorLaunchDeadline];});
        launchInsertion(url,^(NSError* launchError){
            ELWordInsertion* state=weak;if(!isCurrentInsertion(state))return;
            [state checkEditorLaunchDeadline];
            if(!isCurrentInsertion(state)||!state.editorLaunchDeadline)return;
            state.editorLaunchDeadline=nil;
            if(launchError){logInsertionFailure("launch-editor",2,launchError);endInsertion(state,2,true);return;}
            [state poll];
        });
    });
    if([self.request respondsToSelector:@selector(setMaySend:)])
        [(id<ELWordQueuedRequest>)self.request setMaySend:^BOOL{return isCurrentInsertion(opening);}];
}
- (void)schedulePollAfter:(int)milliseconds {
    // A target check may finish while an old-server retry is queued. Replace
    // that timer and leave the VBA callback before posting the response.
    const auto generation=++self.pollGeneration;
    __weak ELWordInsertion* weak=self;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW,milliseconds*NSEC_PER_MSEC),dispatch_get_main_queue(),^{
        ELWordInsertion* state=weak;
        if(isCurrentInsertion(state)&&state.pollGeneration==generation)[state poll];
    });
}
- (void)poll {
    if(!isCurrentInsertion(self)||self.request||self.fragment)return;
    ++self.pollGeneration;
    if(self.deadline.timeIntervalSinceNow<=0){endInsertion(self,3,true);return;}
    // An App request can be cancelled before its delayed URL is delivered.
    // Bound the watch to that request's TTL; ordinary long editing sessions
    // must outlive the short-lived request catalog record.
    const BOOL watchingRequest=self.documentRequestId.length&&(!self.documentRequestCheckedAt||
        self.documentRequestFailures||self.documentRequestWatchUntil.timeIntervalSinceNow>0);
    if(watchingRequest&&(!self.documentRequestCheckedAt||self.documentRequestFailures||self.documentRequestCheckedAt.timeIntervalSinceNow< -0.5)){
        self.documentRequestCheckedAt=NSDate.date;__weak ELWordInsertion* weak=self;
        self.request=EquationLabTransportRequest(@"/api/native-document-status",@{@"requestId":self.documentRequestId},^(NSDictionary* status,NSError* error){
            ELWordInsertion* state=weak;if(!state||state.ended||state!=insertion)return;state.request=nil;
            if(error){if(++state.documentRequestFailures>3){endInsertion(state,4,true);return;}}
            else if(![@[@"queued",@"delivered",@"opened"] containsObject:status[@"state"]]){endInsertion(state,0,true);return;}
            else state.documentRequestFailures=0;
            if(error)[state schedulePollAfter:250];
            else [state poll];
        });
        return;
    }
    __weak ELWordInsertion* weak=self;
    NSMutableDictionary* body=[insertionPollBody(self.ticket,self.session,self.replayDelivery) mutableCopy];
    NSDictionary* targetCheck=self.targetCheckNonce&&self.targetCheckResult?@{@"nonce":self.targetCheckNonce,@"valid":self.targetCheckResult}:nil;
    if(targetCheck)body[@"insertionTargetCheck"]=targetCheck;
    // The App request has a separate cancellation channel. Keep checking it
    // every half second until its TTL expires, even during a quiet edit.
    if(!self.legacyPoll)body[@"waitMs"]=@(watchingRequest?500:bridge_probe::native_poll::waitMilliseconds(InsertionPollInterval));
    const NSTimeInterval started=NSProcessInfo.processInfo.systemUptime;
    self.request=EquationLabTransportRequest(@"/api/native-poll",body,^(NSDictionary* result,NSError* error){
        ELWordInsertion* state=weak;if(!isCurrentInsertion(state))return;state.request=nil;
        const NSTimeInterval elapsed=NSProcessInfo.processInfo.systemUptime-started;
        if(!state.legacyPoll&&[error.domain isEqual:@"NativeEquationHTTP"]&&error.code==400){
            // Older strict services reject extra request fields.
            state.legacyPoll=YES;[state schedulePollAfter:0];return;
        }
        NSString* previousNonce=state.targetCheckNonce;
        BOOL newCapture=NO;
        if(error){if(++state.attempts>3){logInsertionFailure("poll",4,error);endInsertion(state,4,true);return;}}
        else if([result[@"state"] isEqual:@"complete"]){
            // A check only applies to a flow that received a challenge.
            // Ordinary inserts can still complete on their first poll.
            if(state.targetCheckNonce&&![targetCheck[@"valid"] boolValue]){
                logInsertionFailure("target-check-missing",6);EquationLabFinishWordInsertion(false);return;
            }
            NSString* mode=[result[@"insertionMode"] isKindOfClass:NSString.class]?result[@"insertionMode"]:nil;
            if(!mode||![@[@"inline",@"display",@"numbered-left",@"numbered-right"] containsObject:mode]){EquationLabFinishWordInsertion(false);return;}
            id value=result[@"insertionNumberFormat"];
            if(value&&value!=NSNull.null&&![value isKindOfClass:NSString.class]){EquationLabFinishWordInsertion(false);return;}
            NSString* numberFormat=[value isKindOfClass:NSString.class]?value:@"";
            BOOL numbered=[mode hasPrefix:@"numbered-"];
            if(numberFormat.length>128||(!numbered&&numberFormat.length)||[numberFormat rangeOfCharacterFromSet:NSCharacterSet.controlCharacterSet].location!=NSNotFound){EquationLabFinishWordInsertion(false);return;}
            NSString* encoded=[result[@"docx"] isKindOfClass:NSString.class]?result[@"docx"]:nil;
            NSData* fragment=encoded.length<=24*1024*1024?[[NSData alloc] initWithBase64EncodedString:encoded options:0]:nil;
            if(fragment.length<4||memcmp(fragment.bytes,"PK\x03\x04",4)){EquationLabFinishWordInsertion(false);return;}
            state.mode=mode;state.numberFormat=numberFormat;state.numberFormatCursor=0;state.fragment=fragment;
            scheduleDeliveryCleanup(state);EquationLabWakeWordHost();return;
        }else if([result[@"state"] isEqual:@"cancelled"]){endInsertion(state,0,false);return;}
        else if(![result[@"state"] isEqual:@"editing"]){endInsertion(state,5,true);return;}
        else if(!updateInsertionTargetCheck(state,result[@"verifyInsertionTarget"])){
            logInsertionFailure("target-check-nonce",5);endInsertion(state,5,true);return;
        }else if([result[@"loadDocument"] boolValue]&&[state.initialDocument[@"scope"] isEqual:@"insertion"]&&!state.enrichmentFinished){
            if(!state.enrichmentDeadline){
                newCapture=YES;state.enrichmentDeadline=[NSDate dateWithTimeIntervalSinceNow:60];EquationLabWakeWordHost();
                dispatch_after(dispatch_time(DISPATCH_TIME_NOW,60*NSEC_PER_SEC),dispatch_get_main_queue(),^{
                    ELWordInsertion* current=weak;
                    if(current&&current==insertion&&!current.ended&&!current.fragment&&!current.enrichmentFinished)EquationLabFailInsertionDocumentCapture();
                });
            }else if(state.enrichmentDeadline.timeIntervalSinceNow<=0)EquationLabFailInsertionDocumentCapture();
        }
        if(!error)state.attempts=0;
        // Repeated challenges and loadDocument stay visible until Word has
        // answered. Only a transition (or an unsent answer) bypasses backoff.
        const BOOL changedNonce=(previousNonce||state.targetCheckNonce)&&![previousNonce isEqual:state.targetCheckNonce];
        const BOOL changed=newCapture||changedNonce||(!targetCheck&&state.targetCheckResult);
        const int idleDelay=bridge_probe::native_poll::idleDelay(InsertionPollInterval,[body[@"waitMs"] intValue],elapsed);
        [state schedulePollAfter:error?InsertionPollInterval:(changed?0:idleDelay)];
    });
}
@end

std::int32_t EquationLabBeginWordInsertion(NSURL* directory,NSDictionary* document,NSDictionary* layout,std::int32_t token,bool targetCheckSupport) {
    if(!NSThread.isMainThread||!directory||!document||token<=0||insertion)return -1;
    bridge_probe::word_temporary_files::sweep(directory);
    ELWordInsertion* state=[ELWordInsertion new];state.directory=directory;state.token=token;state.initialDocument=[document copy];
    state.targetCheckSupport=targetCheckSupport;
    // Reserve a disjoint, random uint64 session namespace from live OLE IDs.
    std::uint64_t identity=0;arc4random_buf(&identity,sizeof(identity));identity|=1ull<<63;
    state.session=[NSString stringWithFormat:@"%llu",static_cast<unsigned long long>(identity)];
    state.documentRequestId=[bridge_probe::openingWordDocumentRequestId() copy];
    state.documentRequestWatchUntil=[NSDate dateWithTimeIntervalSinceNow:65];
    state.generation=++insertionGeneration;state.deadline=[NSDate dateWithTimeIntervalSinceNow:20*60];insertion=state;insertionError=0;acknowledgementError=0;
    NSMutableDictionary* body=[@{@"session":state.session,@"acknowledgement":@YES,@"numberingContextSupport":@YES,@"document":document,@"layout":layout} mutableCopy];
    if(targetCheckSupport)body[@"insertionTargetCheckSupport"]=@YES;
    [state openWithBody:body];
    return 0;
}
bool EquationLabWordInsertionActive(){return NSThread.isMainThread&&insertion!=nil;}
void EquationLabCancelWordInsertion(){
    if(!NSThread.isMainThread||!insertion)return;
    if(insertion.claimed)finishInsertion(insertion,ELWordInsertionOutcomeUnconfirmed);
    else if(insertion.fragment)finishInsertion(insertion,ELWordInsertionOutcomeFailed);
    else endInsertion(insertion,0,true);
}
NSData* EquationLabClaimWordInsertion(std::int32_t* token){
    if(!NSThread.isMainThread||!insertion.fragment||insertion.claimed)return nil;
    // A delayed main-queue timer cannot let a late macro claim expired work.
    if(NSProcessInfo.processInfo.systemUptime>=insertion.deliveryCleanupAt){expireUnclaimedDelivery(insertion);return nil;}
    insertion.claimed=YES;
    cancelDeliveryCleanup(insertion);
    scheduleClaimCleanup(insertion,ClaimCleanupSeconds);
    if(token)*token=insertion.token;
    return insertion.fragment;
}
std::int32_t EquationLabTakeWordInsertionFile(){
    std::int32_t token=0;NSData* data=EquationLabClaimWordInsertion(&token);
    if(!data)return 0;
    ELWordInsertion* state=insertion;
    NSString* nonce=[NSUUID.UUID.UUIDString.lowercaseString stringByReplacingOccurrencesOfString:@"-" withString:@""];
    NSURL* file=[state.directory URLByAppendingPathComponent:[NSString stringWithFormat:@"word-insert-%@.docx",nonce]];
    // Never replace an earlier path, even if its file is still open in Word.
    const int directory=bridge_probe::word_temporary_files::openDirectory(state.directory);
    if(directory<0){logInsertionFailure("open-fragment-directory",errno);EquationLabFinishWordInsertion(false);return -2;}
    const int fd=openat(directory,file.lastPathComponent.fileSystemRepresentation,O_WRONLY|O_CREAT|O_EXCL|O_NOFOLLOW|O_CLOEXEC,0600);
    const int openError=fd<0?errno:0;
    close(directory);
    if(fd<0){logInsertionFailure("open-fragment",openError);EquationLabFinishWordInsertion(false);return -2;}
    state.fragmentFile=file;
    state.fragmentDescriptor=fd;
    struct stat stat{};bool ok=!flock(fd,LOCK_SH|LOCK_NB)&&!fstat(fd,&stat)&&bridge_probe::word_temporary_files::ownedRegular(stat)&&!fchmod(fd,0600);
    const auto* bytes=static_cast<const unsigned char*>(data.bytes);std::size_t used=0;
    while(ok&&used<data.length){
        const auto count=write(fd,bytes+used,data.length-used);
        if(count<0&&errno==EINTR)continue;
        if(count<=0)ok=false;else used+=static_cast<std::size_t>(count);
    }
    if(!ok){logInsertionFailure("write-fragment",errno);EquationLabFinishWordInsertion(false);return -2;}
    state.fileNameCursor=0;return token;
}
std::int32_t EquationLabWordInsertionFileNameNext(){
    if(!NSThread.isMainThread||!insertion.claimed||!insertion.fragmentFile)return -1;
    NSString* name=insertion.fragmentFile.lastPathComponent;
    if(insertion.fileNameCursor>=name.length)return 0;
    return static_cast<std::int32_t>([name characterAtIndex:insertion.fileNameCursor++])+1;
}
std::int32_t EquationLabWordInsertionInline(){
    if(!NSThread.isMainThread||!insertion.claimed||!insertion.fragment)return -1;
    return [insertion.mode isEqual:@"inline"]?1:0;
}
std::int32_t EquationLabWordInsertionNumberingNext(){
    if(!NSThread.isMainThread||!insertion.claimed||!insertion.fragment)return -1;
    if(insertion.numberFormatCursor>=insertion.numberFormat.length)return 0;
    return static_cast<std::int32_t>([insertion.numberFormat characterAtIndex:insertion.numberFormatCursor++])+1;
}
void EquationLabFinishWordInsertion(bool ok){
    if(!NSThread.isMainThread||!insertion||insertion.ended)return;
    finishInsertion(insertion,ok?ELWordInsertionOutcomeCommitted:ELWordInsertionOutcomeFailed);
}
void EquationLabFinishWordInsertionUncertain(){
    if(!NSThread.isMainThread||!insertion||insertion.ended)return;
    finishInsertion(insertion,ELWordInsertionOutcomeUnconfirmed);
}
std::int32_t EquationLabFinishClaimedWordInsertion(std::int32_t token,WordInsertionOutcome outcome){
    if(!NSThread.isMainThread||token<=0)return -1;
    if(!isCurrentInsertion(insertion)||!insertion.claimed||insertion.token!=token)return 1;
    finishInsertion(insertion,outcome);
    return 0;
}
std::int32_t EquationLabWordInsertionError(){return insertionError?insertionError:acknowledgementError;}

std::int32_t EquationLabTakeInsertionTargetCheck(){
    if(!NSThread.isMainThread||!isCurrentInsertion(insertion)||!insertion.targetCheckNonce||insertion.targetCheckClaim||insertion.targetCheckResult)return 0;
    if(insertionTargetCheckSerial==INT32_MAX)insertionTargetCheckSerial=0;
    insertion.targetCheckClaim=++insertionTargetCheckSerial;
    return insertion.targetCheckClaim;
}

std::int32_t EquationLabInsertionTargetCheckToken(){
    return NSThread.isMainThread&&isCurrentInsertion(insertion)&&insertion.targetCheckClaim?insertion.token:0;
}

std::int32_t EquationLabFinishInsertionTargetCheck(std::int32_t signedClaim){
    if(!NSThread.isMainThread||signedClaim==0||signedClaim==INT32_MIN)return -1;
    const auto claim=signedClaim<0?-signedClaim:signedClaim;
    if(!isCurrentInsertion(insertion)||insertion.targetCheckClaim!=claim)return 1;
    insertion.targetCheckClaim=0;
    insertion.targetCheckResult=@(signedClaim>0);
    if(!insertion.request)[insertion schedulePollAfter:0];
    return 0;
}

std::int32_t EquationLabInsertionDocumentRequestToken(){
    if(!NSThread.isMainThread||!insertion||insertion.ended||insertion.fragment||!insertion.enrichmentDeadline||insertion.enrichmentFinished||insertion.enrichmentRequest)return 0;
    if(insertion.enrichmentDeadline.timeIntervalSinceNow<=0){EquationLabFailInsertionDocumentCapture();return 0;}
    return insertion.enrichmentClaimed?insertion.token:0;
}
std::int32_t EquationLabTakeInsertionDocumentRequest(){
    if(!NSThread.isMainThread||!insertion||insertion.enrichmentClaimed||!insertion.enrichmentDeadline||insertion.enrichmentFinished||insertion.fragment)return 0;
    insertion.enrichmentClaimed=YES;
    return EquationLabInsertionDocumentRequestToken();
}
void EquationLabFailInsertionDocumentCapture(){
    ELWordInsertion* state=insertion;
    if(!NSThread.isMainThread||!state||state.ended||state.fragment||state.enrichmentFinished||![state.initialDocument[@"scope"] isEqual:@"insertion"])return;
    state.enrichmentFinished=YES;state.enrichmentRequest=nil;
    EquationLabDiscardDocumentParts();
    EquationLabTransportRequest(@"/api/native-enrich",@{@"ticket":state.ticket,@"session":state.session,@"initialSnapshot":state.initialDocument[@"snapshot"],@"failed":@YES},^(NSDictionary*,NSError*){});
}
std::int32_t EquationLabFinishInsertionDocumentCapture(NSDictionary* context){
    ELWordInsertion* state=insertion;const auto token=EquationLabInsertionDocumentRequestToken();
    if(!token||[context[@"captureToken"] intValue]!=token||![context[@"identity"] isEqual:state.initialDocument[@"identity"]]||![context[@"count"] isEqual:state.initialDocument[@"count"]]||[context[@"index"] integerValue]!=-1||[context[@"snapshot"] isEqual:state.initialDocument[@"snapshot"]]||context[@"scope"]||!context[@"ooxml"])return -1;
    NSMutableDictionary* document=[context mutableCopy];[document removeObjectForKey:@"captureToken"];
    if(state.initialDocument[@"insertionAfter"])document[@"insertionAfter"]=state.initialDocument[@"insertionAfter"];
    state.enrichmentFinished=YES;__weak ELWordInsertion* weak=state;
    state.enrichmentRequest=EquationLabTransportRequest(@"/api/native-enrich",@{@"ticket":state.ticket,@"session":state.session,@"initialSnapshot":state.initialDocument[@"snapshot"],@"document":document},^(NSDictionary*,NSError* error){
        ELWordInsertion* current=weak;if(!current||current!=insertion||current.ended||current.fragment)return;
        current.enrichmentRequest=nil;
        if(error){current.enrichmentFinished=NO;EquationLabFailInsertionDocumentCapture();}
    });
    if([state.enrichmentRequest respondsToSelector:@selector(setMaySend:)])
        [(id<ELWordQueuedRequest>)state.enrichmentRequest setMaySend:^BOOL{
            ELWordInsertion* current=weak;
            return isCurrentInsertion(current)&&current.token==token&&!current.fragment&&current.enrichmentDeadline.timeIntervalSinceNow>0;
        }];
    return 0;
}
