// Include the implementation to exercise its private production launcher;
// no testing symbol or mutable launcher hook is added to the shipping bundle.
#include "editor_transport.mm"
#include "word_document_requests.mm"
#include <iostream>
#include <stdexcept>

namespace { NSDictionary* fixtureDocumentContext; BOOL fixtureSelectionPending=NO; NSDictionary* fixtureActivationAnchor; NSDictionary* fixturePreCapturedActivation; BOOL emulateDeferredReopen=NO; NSString* reopenedDocumentIdentity=@"process:77"; std::uint64_t fixtureLiveOwner=0; BOOL fixtureAllowBindDocument=YES; bridge_probe::EditCommitResult fixtureCommitOutcome{}; BOOL fixtureUseCustomCommit=NO; }
void EquationLabDiscardDocumentParts(){}
// This launcher fixture owns edit sessions only. The document request manager
// also checks insertion ownership; insertion lifecycle has its own runner.
bool EquationLabWordInsertionActive(){return false;}
NSDictionary* EquationLabCapturedDocumentContext(){return fixtureDocumentContext;}
BOOL EquationLabDocumentContextIsPendingSelection(NSDictionary* context){return context&&fixtureSelectionPending&&context==fixtureDocumentContext;}
void EquationLabConsumeDocumentSelection(NSDictionary* context){if(EquationLabDocumentContextIsPendingSelection(context)){fixtureDocumentContext=nil;fixtureSelectionPending=NO;EquationLabDocumentContextDidClearSelection();}}
void EquationLabSetNavigationTarget(std::int32_t){}
std::int32_t EquationLabNewDocumentToken(){static std::int32_t token=100;return ++token;}
BOOL EquationLabArmDocumentActivationAnchor(NSDictionary* context){
    if(![context[@"identity"] isKindOfClass:NSString.class]||![context[@"snapshot"] isKindOfClass:NSNumber.class]||![context[@"index"] isKindOfClass:NSNumber.class])return NO;
    fixtureActivationAnchor=@{@"identity":context[@"identity"],@"snapshot":context[@"snapshot"],@"index":context[@"index"]};return YES;
}
NSDictionary* EquationLabTakeDocumentActivationAnchor(){NSDictionary* result=fixtureActivationAnchor;fixtureActivationAnchor=nil;return result;}
void EquationLabClearDocumentActivationAnchor(){fixtureActivationAnchor=nil;}
BOOL EquationLabActivationAnchorIsPending(){return fixtureActivationAnchor!=nil;}
NSDictionary* EquationLabTakePreCapturedDocumentActivation(){NSDictionary* result=fixturePreCapturedActivation;fixturePreCapturedActivation=nil;return result;}
BOOL EquationLabPreCapturedActivationIsPending(){return [fixturePreCapturedActivation[@"_preCapturedActivation"] boolValue];}

namespace bridge_probe {
void setEditorHooks(OpenEditor,void*){}
void setEditorCancelHook(CancelEditor){}
void setEditorOwnerForgetHook(ForgetEditorOwner){}
void setEditorOwnerWrittenHook(EditorOwnerWritten){}
std::uint64_t editObjectIdentity(std::uint64_t){return fixtureLiveOwner;}
bool canBindEditDocument(std::uint64_t,const char*){return fixtureAllowBindDocument;}
bool bindEditDocument(std::uint64_t,const char*){return fixtureAllowBindDocument;}
std::int32_t diagnosticValue(std::uint32_t){return 0;}
std::function<HResult()> retainEditReopen(std::uint64_t session){
    const auto owner=transport.edits[@(session)].ownerIdentity;
    return [session,owner]{
        ProbeEditState* fresh=[ProbeEditState new];fresh.sessionId=session+1000;fresh.activation=++transport.activation;fresh.ownerIdentity=owner;fresh.ticket=[@"e" stringByPaddingToLength:64 withString:@"e" startingAtIndex:0];
        fresh.documentContext=@{@"identity":reopenedDocumentIdentity,@"snapshot":@772,@"index":@12};transport.edits[@(fresh.sessionId)]=fresh;
        NSDictionary* handoff=transport.reopenToolHandoff;transport.reopenToolHandoff=nil;
        if([handoff[@"owner"] unsignedLongLongValue]==owner)fresh.deferredReopenTool=handoff;
        [transport openState:fresh];
        return Ok;
    };
}
HResult completeEdit(std::uint64_t session,const std::uint8_t*,std::size_t,bool,bool reopen){
    auto resume=retainEditReopen(session);
    [transport cleanup:session];
    return reopen&&emulateDeferredReopen?resume():Ok;
}
EditCommitResult commitEdit(std::uint64_t session,const std::uint8_t*,std::size_t,const std::uint8_t*,std::size_t,SizeL,bool reopen,void(*afterCommit)(void*),void* afterCommitContext){
    EditCommitResult out=fixtureUseCustomCommit?fixtureCommitOutcome:EditCommitResult{};
    if(out.commitResult==Ok){
        [transport cleanup:session];
        if(afterCommit)afterCommit(afterCommitContext);
        if(reopen&&emulateDeferredReopen&&out.reopenResult==Ok){
            ProbeEditState* fresh=[ProbeEditState new];fresh.sessionId=session+1000;fresh.activation=++transport.activation;fresh.ownerIdentity=fixtureLiveOwner;fresh.ticket=[@"e" stringByPaddingToLength:64 withString:@"e" startingAtIndex:0];
            fresh.documentContext=@{@"identity":reopenedDocumentIdentity,@"snapshot":@772,@"index":@12};transport.edits[@(fresh.sessionId)]=fresh;
        }
    }
    return out;
}
HResult setSessionPreview(std::uint64_t,const std::uint8_t*,std::size_t,SizeL){return Unexpected;}
}

@interface FakeEquationWorkspace : NSObject
@property(nonatomic,strong) NSURL* targetApplication;
@property(nonatomic,strong) NSString* queriedBundle;
@property(nonatomic,strong) NSURL* openedApplication;
@property(nonatomic,strong) NSArray<NSURL*>* openedURLs;
@property(nonatomic) NSUInteger resolveCalls;
@property(nonatomic) NSUInteger explicitOpenCalls;
@property(nonatomic) NSUInteger defaultHandlerCalls;
@property(nonatomic) BOOL activated;
@property(nonatomic) BOOL failOpen;
@property(nonatomic) BOOL missingRunningApplication;
- (NSURL*)URLForApplicationWithBundleIdentifier:(NSString*)bundle;
- (void)openURLs:(NSArray<NSURL*>*)urls withApplicationAtURL:(NSURL*)application configuration:(NSWorkspaceOpenConfiguration*)config completionHandler:(void(^)(NSRunningApplication*,NSError*))completion;
- (void)openURL:(NSURL*)url configuration:(NSWorkspaceOpenConfiguration*)config completionHandler:(void(^)(NSRunningApplication*,NSError*))completion;
@end

@interface FakeRunningEquationApp : NSObject
@property(nonatomic,strong) NSURL* bundleURL;
@property(nonatomic,getter=isTerminated) BOOL terminated;
@end
@implementation FakeRunningEquationApp
@end

@interface CaptureTestTransport : ProbeEditorTransport
@property(nonatomic) NSUInteger openedContexts;
@end

@interface ReopenToolHandoffTestTransport : ProbeEditorTransport
@property(nonatomic,strong) NSString* reopenedURL;
@end
@implementation ReopenToolHandoffTestTransport
- (void)openState:(ProbeEditState*)state {[self applyDeferredReopenTool:state];self.reopenedURL=editorLaunchURL(state);}
@end
@implementation CaptureTestTransport
- (void)openState:(ProbeEditState*)state {if(state.documentContext)++self.openedContexts;}
@end

// Inspect the actual prepared HTTP packet without starting a network task.
@interface PacketTestRequest : ProbeJsonRequest
@property(nonatomic,strong) NSURLRequest* packet;
@end
@implementation PacketTestRequest
- (void)start:(NSURLRequest*)request {
    if(!request||self.cancelled){[super start:request];return;}
    self.packet=request;
}
@end

@interface ServiceBodyTestTransport : ProbeEditorTransport
@property(nonatomic,strong) NSDictionary* submittedBody;
@end
@implementation ServiceBodyTestTransport
- (ProbeJsonRequest*)request:(NSString*)path body:(NSDictionary*)body reply:(ProbeReply)reply {
    (void)reply;
    if([path isEqual:@"/api/native-open"])self.submittedBody=body;
    return nil;
}
@end

@interface RetainedOwnerTestTransport : ServiceBodyTestTransport
@end
@implementation RetainedOwnerTestTransport
- (BOOL)canEditRetainedOwner:(ProbeEditState*)state {return retainedOwnerEditingAllowed(true,state.ownerIdentity,bridge_probe::editObjectIdentity(state.sessionId),state.documentRequestId);}
@end

@interface SavedCaptureRetryTestTransport : RetainedOwnerTestTransport
@property(nonatomic) NSUInteger nativeOpenRequests;
@end
@implementation SavedCaptureRetryTestTransport
- (ProbeJsonRequest*)request:(NSString*)path body:(NSDictionary*)body reply:(ProbeReply)reply {
    if([path isEqual:@"/api/native-open"]&&++self.nativeOpenRequests==1)
        dispatch_async(dispatch_get_main_queue(),^{reply(nil,[NSError errorWithDomain:@"NativeEquationHTTP" code:400 userInfo:nil]);});
    return [super request:path body:body reply:reply];
}
@end

@interface NumberingReceiptTestTransport : ProbeEditorTransport
@property(nonatomic,strong) NSDictionary* receipt;
@end
@implementation NumberingReceiptTestTransport
- (ProbeJsonRequest*)request:(NSString*)path body:(NSDictionary*)body reply:(ProbeReply)reply {
    (void)reply;if([path isEqual:@"/api/native-ack"])self.receipt=body;return nil;
}
@end

@interface RebindTestTransport : NumberingReceiptTestTransport
@property(nonatomic) BOOL holdRebind;
@property(nonatomic) NSUInteger polls;
@property(nonatomic) NSUInteger receipts;
@property(nonatomic,copy) ProbeReply heldReply;
@property(nonatomic,strong) NSMutableArray<NSDictionary*>* rebindBodies;
@property(nonatomic,strong) NSDictionary* pollReply;
@property(nonatomic) BOOL failNextRebind;
@property(nonatomic) NSInteger failNextRebindHttpCode;
@end
@implementation RebindTestTransport
- (instancetype)init {if((self=[super init])){_rebindBodies=[NSMutableArray array];}return self;}
- (ProbeJsonRequest*)request:(NSString*)path body:(NSDictionary*)body reply:(ProbeReply)reply {
    if([path isEqual:@"/api/native-poll"])++self.polls;
    if([path isEqual:@"/api/native-ack"])++self.receipts;
    if([path isEqual:@"/api/native-rebind"]){
        [self.rebindBodies addObject:body];
        if(self.holdRebind&&body[@"document"]){self.heldReply=reply;return [ProbeJsonRequest new];}
        if(self.failNextRebind){
            self.failNextRebind=NO;
            NSInteger code=self.failNextRebindHttpCode?:400;
            self.failNextRebindHttpCode=0;
            reply(nil,[NSError errorWithDomain:@"NativeEquationHTTP" code:code userInfo:nil]);
        }else{
            reply(@{@"ok":@YES},nil);
        }
        return nil;
    }
    if([path isEqual:@"/api/native-poll"]&&self.pollReply){
        NSDictionary* payload=self.pollReply;self.pollReply=nil;
        reply(payload,nil);
        return nil;
    }
    return [super request:path body:body reply:reply];
}
@end

@interface CommitOutcomeTestTransport : ProbeEditorTransport
@property(nonatomic) NSUInteger forwards;
@property(nonatomic,strong) NSDictionary* pollReply;
@property(nonatomic,strong) NSMutableArray<NSDictionary*>* ackBodies;
@property(nonatomic,strong) NSDictionary* lastPoll;
@property(nonatomic,copy) ProbeReply inFlight;
@property(nonatomic,copy) ProbeReply verification;
@property(nonatomic) NSUInteger delay;
@property(nonatomic) NSUInteger retired;
@end
@implementation CommitOutcomeTestTransport
- (void)openEditorURL:(NSString*)url completion:(void(^)(NSError*))completion {
    (void)url;++self.forwards;completion(nil);
}
- (void)schedule:(ProbeEditState*)state after:(std::uint32_t)delay {(void)state;self.delay=delay;}
- (void)retireTicket:(NSString*)ticket state:(ProbeEditState*)state attempt:(NSUInteger)attempt {
    (void)ticket;(void)state;(void)attempt;++self.retired;
}
- (instancetype)init {if((self=[super init])){_ackBodies=[NSMutableArray array];}return self;}
- (ProbeJsonRequest*)request:(NSString*)path body:(NSDictionary*)body reply:(ProbeReply)reply {
    if([path isEqual:@"/api/native-read"]){self.verification=reply;return [ProbeJsonRequest new];}
    if([path isEqual:@"/api/native-poll"]){
        self.lastPoll=body;
        if(!self.pollReply)self.inFlight=reply;
    }
    if([path isEqual:@"/api/native-ack"]){[self.ackBodies addObject:body];return nil;}
    if([path isEqual:@"/api/native-poll"]&&self.pollReply){
        NSDictionary* payload=self.pollReply;self.pollReply=nil;
        reply(payload,nil);
        return nil;
    }
    return nil;
}
@end

@interface EnrichmentTestTransport : ProbeEditorTransport
@property(nonatomic,strong) NSDictionary* enrichmentBody;
@end
@implementation EnrichmentTestTransport
- (ProbeJsonRequest*)request:(NSString*)path body:(NSDictionary*)body reply:(ProbeReply)reply {
    if([path isEqual:@"/api/native-enrich"]){self.enrichmentBody=body;if(body[@"document"])reply(@{@"ok":@YES},nil);}
    return nil;
}
@end

@interface MockTicketLaunchTransport : ProbeEditorTransport
@property(nonatomic,strong) NSMutableArray<NSString*>* attemptedURLs;
@property(nonatomic,strong) NSMutableArray* outcomes;
@property(nonatomic,copy) void(^queuedCompletion)(NSError*);
@property(nonatomic) NSUInteger scheduledPolls;
@end
@implementation MockTicketLaunchTransport
- (instancetype)init {self=[super init];if(self){_attemptedURLs=[NSMutableArray new];_outcomes=[NSMutableArray new];}return self;}
- (void)openEditorURL:(NSString*)url completion:(void(^)(NSError*))completion {
    [self.attemptedURLs addObject:url];
    if(self.queuedCompletion){self.queuedCompletion=[completion copy];return;}
    id outcome=self.outcomes.count?self.outcomes.firstObject:NSNull.null;
    if(self.outcomes.count)[self.outcomes removeObjectAtIndex:0];
    completion(outcome==NSNull.null?nil:outcome);
}
- (void)schedule:(ProbeEditState*)state {++self.scheduledPolls;state.pollScheduled=YES;}
@end

@interface RejectingPreCaptureTransport : ProbeEditorTransport
@property(nonatomic) NSUInteger nativeOpenRequests;
@property(nonatomic,strong) NSDictionary* submittedBody;
@end
@implementation RejectingPreCaptureTransport
- (ProbeJsonRequest*)request:(NSString*)path body:(NSDictionary*)body reply:(ProbeReply)reply {
    if([path isEqual:@"/api/native-open"]){
        ++self.nativeOpenRequests;self.submittedBody=body;
        dispatch_async(dispatch_get_main_queue(),^{reply(nil,[NSError errorWithDomain:@"MockService" code:422 userInfo:nil]);});
    }
    return nil;
}
@end

@interface FakeActivationSource : NSObject
@property(nonatomic,getter=isActive) BOOL active;
@property(nonatomic,strong) NSMutableArray<NSString*>* yields;
- (void)yieldActivationToApplicationWithBundleIdentifier:(NSString*)bundle;
@end
@implementation FakeActivationSource
- (instancetype)init {self=[super init];if(self)self.yields=[NSMutableArray new];return self;}
- (void)yieldActivationToApplicationWithBundleIdentifier:(NSString*)bundle {[self.yields addObject:bundle];}
@end
@implementation FakeEquationWorkspace
- (NSURL*)URLForApplicationWithBundleIdentifier:(NSString*)bundle {self.queriedBundle=bundle;++self.resolveCalls;return self.targetApplication;}
- (void)openURLs:(NSArray<NSURL*>*)urls withApplicationAtURL:(NSURL*)application configuration:(NSWorkspaceOpenConfiguration*)config completionHandler:(void(^)(NSRunningApplication*,NSError*))completion {
    ++self.explicitOpenCalls;self.openedURLs=urls;self.openedApplication=application;self.activated=config.activates;
    NSError* error=self.failOpen?[NSError errorWithDomain:@"FakeLaunch" code:99 userInfo:nil]:nil;
    // The production helper only checks the success object's presence.
    NSRunningApplication* app=self.failOpen||self.missingRunningApplication?nil:(NSRunningApplication*)[NSObject new];completion(app,error);
}
- (void)openURL:(NSURL*)url configuration:(NSWorkspaceOpenConfiguration*)config completionHandler:(void(^)(NSRunningApplication*,NSError*))completion {
    (void)url;(void)config;++self.defaultHandlerCalls;completion(nil,[NSError errorWithDomain:@"WrongDefaultHandler" code:1 userInfo:nil]);
}
@end

namespace {
void check(bool value,const char* message){if(!value)throw std::runtime_error(message);}
void runCase(NSString* url,BOOL available,BOOL failOpen,BOOL missingRunningApplication){
    FakeEquationWorkspace* workspace=[FakeEquationWorkspace new];
    // Neither this fake target nor the obsolete default path is opened.
    workspace.targetApplication=available?[NSURL fileURLWithPath:@"/tmp/qa/Equation Lab.app"]:nil;
    workspace.failOpen=failOpen;workspace.missingRunningApplication=missingRunningApplication;
    __block NSUInteger callbacks=0;__block NSError* result=nil;
    launchEquationLabURL((NSWorkspace*)workspace,[NSURL URLWithString:url],^(NSError* error){++callbacks;result=error;},@[]);
    check(callbacks==1,"launch callback count");check(workspace.resolveCalls==1,"stable application not resolved exactly once");
    check([workspace.queriedBundle isEqualToString:@"app.equationlab.mac"],"wrong bundle identity");
    check(workspace.defaultHandlerCalls==0,"launch fell back to scheme handler");
    check(workspace.explicitOpenCalls==(available?1u:0u),"unexpected explicit open count");
    if(available){check([workspace.openedApplication isEqual:workspace.targetApplication],"resolved application URL was discarded");check(workspace.openedURLs.count==1&&[workspace.openedURLs[0].absoluteString isEqualToString:url],"wake/edit URL changed");check(!workspace.activated,"transport must wait for the App's accepted ticket before activating its editor");}
    if(!available||failOpen||missingRunningApplication)check(result&&result.code==LaunchFailure&&[result.domain isEqualToString:@"NativeEquationTransport"],"failure not classified as LaunchFailure");
    else check(!result,"successful explicit launch failed");
}
void runRunningCase(NSString* url,BOOL terminated){
    FakeEquationWorkspace* workspace=[FakeEquationWorkspace new];
    workspace.targetApplication=[NSURL fileURLWithPath:@"/Applications/Old Equation Lab.app"];
    FakeRunningEquationApp* running=[FakeRunningEquationApp new];running.bundleURL=[NSURL fileURLWithPath:@"/tmp/current/Equation Lab.app"];running.terminated=terminated;
    __block NSUInteger callbacks=0;
    launchEquationLabURL((NSWorkspace*)workspace,[NSURL URLWithString:url],^(NSError* error){++callbacks;check(!error,"running-copy launch failed");},@[(NSRunningApplication*)running]);
    check(callbacks==1&&workspace.explicitOpenCalls==1,"running-copy callback/open count");
    check(workspace.resolveCalls==(terminated?1u:0u),"running-copy selection queried an obsolete registration");
    check([workspace.openedApplication isEqual:terminated?workspace.targetApplication:running.bundleURL],"running app copy was not preferred");
}
void runCooperativeActivationCases(){
    for(BOOL active: {NO,YES})for(NSString* host in @[@"wake",@"word-edit",@"word-tool"]){
        FakeEquationWorkspace* workspace=[FakeEquationWorkspace new];workspace.targetApplication=[NSURL fileURLWithPath:@"/tmp/qa/Equation Lab.app"];
        FakeActivationSource* source=[FakeActivationSource new];source.active=active;
        NSString* path=[host isEqualToString:@"word-edit"]?@"/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa":([host isEqualToString:@"word-tool"]?@"/editor":@"");
        NSURL* url=[NSURL URLWithString:[NSString stringWithFormat:@"equationlab://%@%@",host,path]];
        launchEquationLabURL((NSWorkspace*)workspace,url,^(NSError* error){check(!error,"cooperative launch failed");},@[],(NSApplication*)source);
        const bool expected=active&&![host isEqualToString:@"wake"];
        check(source.yields.count==(expected?1u:0u),"wake or inactive host yielded focus, or active editor intent did not yield");
        if(expected)check([source.yields.firstObject isEqualToString:@"app.equationlab.mac"],"yield did not target the shipping App");
        check(!workspace.activated,"cooperative handoff revealed the editor before its content was ready");
    }
}
void runTicketToolCases(){
    auto saved=transport;transport=[ProbeEditorTransport new];transport.activation=12;
    ProbeEditState* old=[ProbeEditState new];old.activation=11;old.sessionId=1;old.ticket=[@"a" stringByPaddingToLength:64 withString:@"a" startingAtIndex:0];transport.edits[@1]=old;
    check(EquationLabQueueEditorTool(@"spacing")==-3&&!old.toolIntent,"tool attached to an obsolete activation");
    ProbeEditState* latest=[ProbeEditState new];latest.activation=12;latest.sessionId=2;transport.edits[@2]=latest;
    check(EquationLabQueueEditorTool(@"spacing")==0&&[latest.toolIntent isEqual:@"spacing"]&&!old.toolIntent,"tool not bound to the exact pending edit activation");
    latest.ticket=[@"b" stringByPaddingToLength:64 withString:@"b" startingAtIndex:0];
    check([editorLaunchURL(latest) isEqual:[@"equationlab://word-edit/" stringByAppendingFormat:@"%@?tool=spacing",latest.ticket]],"tool URL lost its edit ticket");
    latest.documentRequestId=[@"c" stringByPaddingToLength:64 withString:@"c" startingAtIndex:0];
    check([editorLaunchURL(latest) isEqual:[@"equationlab://word-edit/" stringByAppendingFormat:@"%@?tool=spacing&request=%@",latest.ticket,latest.documentRequestId]],"document request correlation was not combined with the existing tool query");
    latest.toolIntent=nil;
    check([editorLaunchURL(latest) isEqual:[@"equationlab://word-edit/" stringByAppendingFormat:@"%@?request=%@",latest.ticket,latest.documentRequestId]],"document request correlation was omitted without a tool intent");
    latest.documentRequestId=nil;
    check([editorLaunchURL(latest) isEqual:[@"equationlab://word-edit/" stringByAppendingString:latest.ticket]],"an ordinary double-click inherited stale document request correlation");
    check(EquationLabQueueEditorTool(@"invalid?tool=export")==-1,"unrecognized tool accepted");
    latest.terminal=YES;check(EquationLabQueueEditorTool(@"export")==-3,"terminal edit accepted a tool intent");transport=saved;
}
void runDeferredReopenToolHandoffCases(){
    ProbeEditorTransport* savedTransport=transport;BOOL savedEmulation=emulateDeferredReopen;NSString* savedIdentity=reopenedDocumentIdentity;
    ReopenToolHandoffTestTransport* client=[ReopenToolHandoffTestTransport new];client.activation=91;transport=client;emulateDeferredReopen=YES;reopenedDocumentIdentity=@"process:77";
    ProbeEditState* old=[ProbeEditState new];old.sessionId=910;old.activation=91;old.ownerIdentity=77;old.reopenRequested=YES;old.bindingContext=@{@"identity":@"process:77",@"index":@12};client.edits[@910]=old;
    old.reopenActivation=old.activation;
    check(EquationLabQueueEditorTool(@"spacing")==0,"same-owner deferred reopen rejected a current spacing intent");
    check([client completeCancelledState:old]==bridge_probe::Ok,"same-owner cancelled reopen did not complete");
    NSString* expected=[@"equationlab://word-edit/" stringByAppendingFormat:@"%@?tool=spacing",[@"e" stringByPaddingToLength:64 withString:@"e" startingAtIndex:0]];
    check([client.reopenedURL isEqual:expected],"immediate cancel/reopen lost the queued tool marker on the fresh ticket");

    client.reopenedURL=nil;client.activation=92;reopenedDocumentIdentity=@"process:88";
    ProbeEditState* wrongDocument=[ProbeEditState new];wrongDocument.sessionId=911;wrongDocument.activation=92;wrongDocument.ownerIdentity=78;wrongDocument.reopenRequested=YES;wrongDocument.bindingContext=@{@"identity":@"process:77",@"index":@12};client.edits[@911]=wrongDocument;
    wrongDocument.reopenActivation=wrongDocument.activation;
    check(EquationLabQueueEditorTool(@"export")==0,"mismatched-document test did not queue its tool intent");
    NSString* expectedWithoutTool=[@"equationlab://word-edit/" stringByAppendingString:[@"e" stringByPaddingToLength:64 withString:@"e" startingAtIndex:0]];
    check([client completeCancelledState:wrongDocument]==bridge_probe::Ok&&[client.reopenedURL isEqual:expectedWithoutTool],"deferred tool intent crossed a document identity");
    [client cleanup:1010];[client cleanup:1011];transport=savedTransport;emulateDeferredReopen=savedEmulation;reopenedDocumentIdentity=savedIdentity;
}
void pumpUntil(BOOL(^predicate)(void),double seconds,const char* message){
    const auto deadline=CFAbsoluteTimeGetCurrent()+seconds;
    while(!predicate()&&CFAbsoluteTimeGetCurrent()<deadline)CFRunLoopRunInMode(kCFRunLoopDefaultMode,.01,true);
    check(predicate(),message);
}
void runTicketLaunchRetryCases(){
    ProbeEditorTransport* savedTransport=transport;
    auto make=[&](std::uint64_t session,std::uint64_t activation){
        MockTicketLaunchTransport* client=[MockTicketLaunchTransport new];client.activation=activation;
        ProbeEditState* state=[ProbeEditState new];state.sessionId=session;state.activation=activation;
        state.ticket=[@"d" stringByPaddingToLength:64 withString:@"d" startingAtIndex:0];
        client.edits[@(session)]=state;transport=client;return std::pair<MockTicketLaunchTransport*,ProbeEditState*>(client,state);
    };
    {
        auto first=make(801,41);auto client=first.first;auto state=first.second;
        [client.outcomes addObject:[NSError errorWithDomain:@"LaunchServices" code:409 userInfo:@{@"retryable":@YES}]];[client.outcomes addObject:NSNull.null];
        [client launchTicket:state];
        pumpUntil(^{return client.attemptedURLs.count==2&&state.pollScheduled;},2,"transient ticket launch failure did not recover");
        check(client.attemptedURLs.count==2&&[client.attemptedURLs[0] isEqual:client.attemptedURLs[1]],"ticket retry changed its URL");
        check(state.launchAttempts==2&&[client.attemptedURLs[0] isEqual:editorLaunchURL(state)],"ticket retry did not reuse the original editor URL");
        [client cleanup:state.sessionId];
    }
    {
        auto second=make(802,42);auto client=second.first;auto state=second.second;
        [client.outcomes addObject:[NSError errorWithDomain:@"LaunchServices" code:409 userInfo:@{@"retryable":@YES}]];[client.outcomes addObject:[NSError errorWithDomain:@"LaunchServices" code:409 userInfo:@{@"retryable":@YES}]];
        [client launchTicket:state];
        pumpUntil(^{return client.attemptedURLs.count==2&&!client.edits[@(state.sessionId)];},2,"exhausted ticket launch did not fail cleanly");
        check(state.terminal&&client.edits.count==0&&state.launchAttempts==2,"exhausted ticket launch left an active edit");
    }
    {
        auto third=make(803,43);auto client=third.first;auto state=third.second;
        [client.outcomes addObject:[NSError errorWithDomain:@"LaunchServices" code:409 userInfo:@{@"retryable":@YES}]];
        [client launchTicket:state];pumpUntil(^{return client.attemptedURLs.count==1&&state.launchAttempts==1;},1,"initial launch failure was not observed");
        [client cleanup:state.sessionId];CFRunLoopRunInMode(kCFRunLoopDefaultMode,.2,false);
        check(client.attemptedURLs.count==1,"cancelled ticket launched after delayed retry");
    }
    {
        auto fourth=make(804,44);auto client=fourth.first;auto state=fourth.second;
        [client.outcomes addObject:[NSError errorWithDomain:@"LaunchServices" code:409 userInfo:@{@"retryable":@YES}]];
        [client launchTicket:state];pumpUntil(^{return client.attemptedURLs.count==1&&state.launchAttempts==1;},1,"initial launch failure was not observed before owner switch");
        client.activation=45;ProbeEditState* owner=[ProbeEditState new];owner.sessionId=805;owner.activation=45;client.edits[@805]=owner;
        CFRunLoopRunInMode(kCFRunLoopDefaultMode,.2,false);
        check(client.attemptedURLs.count==1&&client.edits[@805]==owner,"stale activation launched after a new owner became current");
        [client cleanup:state.sessionId];[client cleanup:owner.sessionId];
    }
    {
        auto fifth=make(806,46);auto client=fifth.first;auto state=fifth.second;
        state.launchURL=@"equationlab://word-edit/test-ticket";client.queuedCompletion=^(NSError*){};
        [client launchTicket:state];
        auto delivered=client.queuedCompletion;client.queuedCompletion=nil;
        check(client.attemptedURLs.count==1&&client.scheduledPolls==0,"queued launch unexpectedly polled before completion");
        client.activation=47;ProbeEditState* owner=[ProbeEditState new];owner.sessionId=807;owner.activation=47;client.edits[@807]=owner;
        delivered(nil);
        pumpUntil(^{return client.scheduledPolls==1;},2,"successful stale-activation launch did not schedule polling");
        check(client.scheduledPolls==1&&client.edits[@806]==state&&client.edits[@807]==owner,"old delivered ticket did not remain pollable beside the new owner");
        [client cleanup:owner.sessionId];
    }
    transport=savedTransport;
}
ProbeEditState* cacheState(std::uint64_t owner,NSUInteger snapshot,NSUInteger index,NSString* xml){
    ProbeEditState* state=[ProbeEditState new];state.ownerIdentity=owner;state.openDigest=@"same-native-sha";
    state.documentContext=@{@"identity":@"process:1",@"snapshot":@(snapshot),@"index":@(index),@"name":@"same-name.docx",@"ooxml":xml};return state;
}
void runCaptureWatchCases(){
    ProbeEditorTransport* previous=transport;transport=[ProbeEditorTransport new];
    ELWordDocumentRequestManager* previousManager=bridge_probe::manager;
    // Model a pending native-document-take without contacting a real service.
    auto requests=[ELWordDocumentRequestManager new];bridge_probe::manager=requests;
    requests.installed=YES;requests.taking=YES;
    check(MathTypeBridgeCaptureWatch()==0,"idle installed request manager kept VBA polling");
    NSDictionary* anchor=@{@"identity":@"process:42",@"snapshot":@5,@"index":@1};
    for(unsigned owner=1;owner<=32;++owner)[transport rememberCaptureOwner:owner context:anchor digest:@"digest"];
    check(transport.ownerCaptureBindings.count==32&&MathTypeBridgeCaptureWatch()==0,"cached owner bindings kept idle VBA polling");
    requests.taking=NO;requests.claim=@{@"requestId":@"test"};requests.checking=YES;
    check(MathTypeBridgeCaptureWatch()==1,"delivered document request lost its watch during revalidation");
    [requests clearClaim];requests.taking=YES;
    transport.edits[@1]=[ProbeEditState new];
    check(MathTypeBridgeCaptureWatch()==1,"pending edit lost its watch");
    [transport.edits removeAllObjects];
    transport.captureRequest=[ProbeCaptureRequest new];
    check(MathTypeBridgeCaptureWatch()==1,"pending capture lost its watch");
    transport.captureRequest=nil;
    transport.backgroundSave=[ProbeBackgroundSave new];
    check(MathTypeBridgeCaptureWatch()==1,"pending background save lost its watch");
    transport.backgroundSave=nil;
    check(EquationLabArmDocumentActivationAnchor(anchor)&&MathTypeBridgeCaptureWatch()==1,"armed activation lost its watch");
    EquationLabClearDocumentActivationAnchor();
    fixturePreCapturedActivation=@{@"_preCapturedActivation":@YES};
    check(MathTypeBridgeCaptureWatch()==1,"prepared activation lost its watch");
    fixturePreCapturedActivation=nil;
    check(MathTypeBridgeCaptureWatch()==0,"completed work left a cached owner watch alive");
    bridge_probe::manager=previousManager;transport=previous;
}
void runDocumentCacheCases(){
    ProbeEditorTransport* client=[ProbeEditorTransport new];NSString* xml=@"<shared-document/>";
    auto remember=[&](ProbeEditState* state){state.documentEpoch=client.documentEpoch;state.editGeneration=client.cacheGeneration;[client rememberDocument:state];};
    ProbeEditState* sameNativeA=cacheState(70,70,5,xml);sameNativeA.documentContext=@{@"identity":@"process:70",@"snapshot":@70,@"index":@5,@"name":@"same-name.docx",@"ooxml":xml};
    ProbeEditState* sameNativeB=cacheState(71,71,5,xml);sameNativeB.documentContext=@{@"identity":@"process:71",@"snapshot":@71,@"index":@5,@"name":@"same-name.docx",@"ooxml":xml};
    remember(sameNativeA);remember(sameNativeB);
    check([[client documentForOwner:sameNativeA][@"identity"] isEqual:@"process:70"]&&[[client documentForOwner:sameNativeB][@"identity"] isEqual:@"process:71"],"identical Native hashes in same-named documents shared owner identity");
    [client forgetOwner:70];check([client documentForOwner:sameNativeB]!=nil,"releasing one same-Native owner removed the other document's binding");[client forgetOwner:71];
    for(unsigned owner=1;owner<=33;owner++)remember(cacheState(owner,1,owner-1,xml));
    check(client.documentSnapshots.count==1&&client.ownerDocuments.count==32&&client.documentBytes==xml.length*sizeof(unichar),"same document snapshot was duplicated per OLE owner or owner cap failed");
    check(![client documentForOwner:cacheState(1,1,0,xml)]&&[[client documentForOwner:cacheState(33,1,0,xml)][@"index"] intValue]==32,"owner LRU/index association failed");
    ProbeEditState* wrong=cacheState(33,1,0,xml);wrong.openDigest=@"changed-native-sha";
    check(![client documentForOwner:wrong],"changed Native SHA inherited the old owner document");
    [client invalidateDocuments];check(!client.ownerDocuments.count&&!client.documentSnapshots.count&&client.documentBytes==0,"document clear retained full XML");
    for(unsigned owner=1;owner<=5;owner++)remember(cacheState(owner,owner,owner-1,xml));
    check(client.documentSnapshots.count==4&&client.ownerDocuments.count==4&&![client documentForOwner:cacheState(1,1,0,xml)],"document snapshot count cap or eviction cleanup failed");
    [client invalidateDocuments];
    NSString* large=[@"x" stringByPaddingToLength:9*1024*1024 withString:@"x" startingAtIndex:0];
    for(unsigned owner=1;owner<=3;owner++){remember(cacheState(owner,owner,owner-1,large));check(client.documentBytes<=32*1024*1024&&client.documentSnapshots.count<=4,"document XML cache exceeded its total budget");}
    check(client.documentSnapshots.count==1&&client.ownerDocuments.count==1,"byte-budget eviction retained orphaned owner associations");
    [client forgetOwner:3];check(client.documentBytes==0&&!client.documentSnapshots.count,"last owner close retained its XML snapshot");
    for(unsigned snapshot=1;snapshot<=5;snapshot++)remember(cacheState(40,snapshot,0,xml));
    check(client.documentSnapshots.count==1&&client.ownerDocuments.count==1,"rebinding one owner retained orphaned old XML snapshots");[client forgetOwner:40];
    check(client.documentBytes==0&&!client.documentSnapshots.count,"closing a rebound owner retained old XML");
    remember(cacheState(4,4,0,xml));
    NSString* tooLarge=[@"x" stringByPaddingToLength:17*1024*1024 withString:@"x" startingAtIndex:0];remember(cacheState(4,5,0,tooLarge));
    check(client.documentBytes==0&&!client.ownerDocuments.count,"oversized individual document entered the cache");
    check(client.ownerCaptureBindings.count<=32&&client.ownerCaptureOrder.count<=32,"lightweight capture bindings exceeded owner budget");
    for(NSDictionary* binding in client.ownerCaptureBindings.allValues)check(binding.count==4&&!binding[@"ooxml"]&&!binding[@"name"]&&!binding[@"path"],"capture binding retained XML or document names/paths");
}
void runCaptureRequestCases(){
    ProbeEditorTransport* savedTransport=transport;CaptureTestTransport* client=[CaptureTestTransport new];transport=client;
    NSDictionary* clearHint=@{@"identity":@"process:99",@"snapshot":@99,@"index":@1};
    check(EquationLabArmDocumentActivationAnchor(clearHint),"document-clear activation setup");EquationLabDocumentContextDidClear();
    check(!EquationLabActivationAnchorIsPending(),"document clear retained an armed activation hint");
    check(EquationLabArmDocumentActivationAnchor(clearHint),"document-close activation setup");EquationLabDocumentContextDidCloseIdentity(99);
    check(!EquationLabActivationAnchorIsPending(),"document close retained an armed activation hint");
    auto makePending=[&](std::uint64_t owner){ProbeEditState* state=cacheState(owner,10,12,@"<never-reused/>");state.sessionId=owner+1000;state.activation=++client.activation;state.awaitingDocument=YES;state.requiresDocumentCapture=YES;state.documentDeadline=[NSDate dateWithTimeIntervalSinceNow:8];client.edits[@(state.sessionId)]=state;return state;};
    auto remember=[&](ProbeEditState* state){state.documentEpoch=client.documentEpoch;state.editGeneration=client.cacheGeneration;[client rememberDocument:state];};
    ProbeEditState* first=makePending(11);remember(first);[client invalidateDocuments];
    check(client.documentBytes==0&&!client.documentSnapshots.count&&client.ownerCaptureBindings.count==1,"write invalidation lost tiny anchor or retained XML");
    [client requestCapture:first];auto token=client.captureRequest.token;check(token>0,"verified owner did not request fresh capture");
    [client requestCapture:first];check(client.captureRequest.token==token,"repeated context checks duplicated a capture request");
    [client begin:first.sessionId native:nil];check(client.captureRequest.token==token&&client.captureRequest.activation==first.activation,"repeat DoVerb invalidated the same pending request");
    client.applying=YES;check(MathTypeBridgeTakeDocumentCaptureRequest()==0,"capture request was claimed reentrantly inside SaveObject");client.applying=NO;
    check(MathTypeBridgeTakeDocumentCaptureRequest()==token&&MathTypeBridgeTakeDocumentCaptureRequest()==0,"capture request was not one-shot");
    check(MathTypeBridgeDocumentCaptureSnapshot()==10&&MathTypeBridgeDocumentCaptureIndex()==13&&MathTypeBridgeDocumentCaptureIdentity()==1,"capture request changed its precise live anchor");
    [client begin:first.sessionId native:nil];check(client.captureRequest.token==token,"repeat DoVerb duplicated a claimed capture");
    [[NSRunLoop currentRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:1.15]];
    client.testDocumentContext=@{@"identity":@"process:1",@"snapshot":@11,@"index":@12,@"captureToken":@(token),@"name":@"ignored.docx",@"ooxml":@"<fresh-after-delay/>"};
    EquationLabDocumentContextDidCapture();check(!client.openedContexts,"claimed capture opened before finish validation");
    check(MathTypeBridgeFinishDocumentCaptureRequest()==0&&client.openedContexts==1&&[first.documentContext[@"index"] intValue]==12,"capture taking more than one second did not rebind the exact live Range");
    [client cleanup:first.sessionId];

    ProbeEditState* anchored=makePending(13);
    NSDictionary* activation=@{@"identity":@"process:9",@"snapshot":@90,@"index":@4};
    check(EquationLabArmDocumentActivationAnchor(activation)&&EquationLabActivationAnchorIsPending(),"precise preactivation hint was not armed");
    EquationLabDocumentContextDidClearSelection();check(EquationLabActivationAnchorIsPending(),"ordinary selection clear discarded the preactivation hint");
    [client begin:anchored.sessionId native:nil];
    check(!EquationLabActivationAnchorIsPending()&&client.captureRequest&&client.captureRequest.binding,"DoVerb did not consume the exact hint into a fresh capture request");
    auto anchoredToken=MathTypeBridgeTakeDocumentCaptureRequest();
    check(anchoredToken>0&&MathTypeBridgeDocumentCaptureSnapshot()==90&&MathTypeBridgeDocumentCaptureIndex()==5&&MathTypeBridgeDocumentCaptureIdentity()==9,"selection-loss request did not retain the hinted Doc+Range");
    client.testDocumentContext=@{@"identity":@"process:9",@"snapshot":@90,@"index":@4,@"captureToken":@(anchoredToken),@"name":@"same-name.docx",@"ooxml":@"<identical-formula/>"};EquationLabDocumentContextDidCapture();
    check(MathTypeBridgeFinishDocumentCaptureRequest()==-3&&client.captureRequest,"stale preactivation snapshot was accepted as the fresh ELCTX4 response");
    auto foreignAnchorToken=MathTypeBridgeTakeDocumentCaptureRequest();
    check(foreignAnchorToken>0&&MathTypeBridgeDocumentCaptureSnapshot()==90&&MathTypeBridgeDocumentCaptureIndex()==5&&MathTypeBridgeDocumentCaptureIdentity()==9,"stale response replaced the retained exact target");
    client.testDocumentContext=@{@"identity":@"other-process:10",@"snapshot":@91,@"index":@4,@"captureToken":@(foreignAnchorToken),@"name":@"same-name.docx",@"ooxml":@"<identical-formula/>"};EquationLabDocumentContextDidCapture();
    check(MathTypeBridgeFinishDocumentCaptureRequest()==-3&&client.captureRequest,"identical formula from a foreign document satisfied the one-shot hint");
    auto anchoredRetry=MathTypeBridgeTakeDocumentCaptureRequest();
    check(anchoredRetry>0&&MathTypeBridgeDocumentCaptureSnapshot()==90&&MathTypeBridgeDocumentCaptureIndex()==5&&MathTypeBridgeDocumentCaptureIdentity()==9,"foreign response replaced the retained exact target");
    client.testDocumentContext=@{@"identity":@"process:9",@"snapshot":@91,@"index":@4,@"captureToken":@(anchoredRetry),@"name":@"same-name.docx",@"ooxml":@"<identical-formula/>"};EquationLabDocumentContextDidCapture();
    check(MathTypeBridgeFinishDocumentCaptureRequest()==0&&anchored.documentContext&&[anchored.documentContext[@"snapshot"] intValue]==91&&[anchored.documentContext[@"index"] intValue]==4,"fresh ELCTX4 did not resolve the exact retained target after selection loss");
    [client cleanup:anchored.sessionId];

    // A document can close during the delay before the first capture is issued.
    auto beforeRequest=makePending(14);beforeRequest.documentContext=nil;beforeRequest.activationBinding=activation;
    EquationLabDocumentContextDidCloseIdentity(9);
    [client requestCapture:beforeRequest];
    check(!beforeRequest.activationBinding&&!client.captureRequest,"closed activation issued a new capture without a cached owner");
    [client cleanup:beforeRequest.sessionId];

    client.testDocumentContext=nil;documentCapturedAt=nil;ProbeEditState* foreign=makePending(12);[client requestCapture:foreign];check(client.captureRequest&&!client.captureRequest.binding,"an unbound owner did not receive its own on-demand capture request");
    auto foreignToken=MathTypeBridgeTakeDocumentCaptureRequest();
    check(foreignToken>0&&MathTypeBridgeDocumentCaptureRequestToken()==foreignToken&&MathTypeBridgeDocumentCaptureSnapshot()==0&&MathTypeBridgeDocumentCaptureIndex()==0&&MathTypeBridgeDocumentCaptureIdentity()==0,"unbound first activation exposed a fabricated equation index to VBA");
    client.testDocumentContext=@{@"identity":@"process:2",@"snapshot":@31,@"index":@12,@"captureToken":@(foreignToken),@"name":@"same-name.docx",@"ooxml":@"<same-native-other-document/>"};EquationLabDocumentContextDidCapture();
    check(MathTypeBridgeFinishDocumentCaptureRequest()==0&&[foreign.documentContext[@"identity"] isEqual:@"process:2"],"identical Native from a different document borrowed the previous document identity");[client cleanup:foreign.sessionId];
    ProbeEditState* wrongSha=makePending(11);wrongSha.openDigest=@"untracked-native-change";[client requestCapture:wrongSha];check(!client.captureRequest,"untracked Native SHA inherited a live capture anchor");[client cleanup:wrongSha.sessionId];

    ProbeEditState* strict=makePending(11);[client requestCapture:strict];auto strictToken=MathTypeBridgeTakeDocumentCaptureRequest();
    client.testDocumentContext=@{@"identity":@"other-process:9",@"snapshot":@12,@"index":@12,@"captureToken":@(strictToken),@"name":@"same-name.docx",@"ooxml":@"<wrong-document/>"};EquationLabDocumentContextDidCapture();
    check(MathTypeBridgeFinishDocumentCaptureRequest()==-3&&client.captureRequest&&!strict.terminal,"bound recapture accepted a different document or failed without retry");
    auto indexRetry=MathTypeBridgeTakeDocumentCaptureRequest();client.testDocumentContext=@{@"identity":@"process:1",@"snapshot":@13,@"index":@13,@"captureToken":@(indexRetry),@"name":@"same-name.docx",@"ooxml":@"<wrong-index/>"};EquationLabDocumentContextDidCapture();
    check(MathTypeBridgeFinishDocumentCaptureRequest()==-3&&client.captureRequest&&!strict.terminal,"bound recapture accepted a different formula index or failed without retry");
    auto exactRetry=MathTypeBridgeTakeDocumentCaptureRequest();client.testDocumentContext=@{@"identity":@"process:1",@"snapshot":@14,@"index":@12,@"captureToken":@(exactRetry),@"name":@"same-name.docx",@"ooxml":@"<same-native-exact-anchor/>"};EquationLabDocumentContextDidCapture();
    check(MathTypeBridgeFinishDocumentCaptureRequest()==0&&[strict.documentContext[@"index"] intValue]==12,"strict bound recapture did not accept its exact identity/index/Native binding");[client cleanup:strict.sessionId];

    ProbeEditState* stale=makePending(11);[client requestCapture:stale];auto oldToken=MathTypeBridgeTakeDocumentCaptureRequest();check(oldToken>0,"latest request setup");
    ProbeEditState* latest=makePending(22);latest.documentContext=@{@"identity":@"other-process:2",@"snapshot":@20,@"index":@4,@"name":@"same-name.docx",@"ooxml":@"<other-document/>"};remember(latest);[client invalidateDocuments];[client requestCapture:latest];
    auto newToken=MathTypeBridgeTakeDocumentCaptureRequest();check(newToken>0&&newToken!=oldToken&&MathTypeBridgeDocumentCaptureSnapshot()==20&&MathTypeBridgeDocumentCaptureIdentity()==2,"latest activation reused the superseded owner's request");
    client.testDocumentContext=@{@"identity":@"process:1",@"snapshot":@21,@"index":@4,@"captureToken":@(oldToken),@"name":@"same-name.docx",@"ooxml":@"<superseded/>"};EquationLabDocumentContextDidCapture();
    check(MathTypeBridgeFinishDocumentCaptureRequest()==-3&&client.captureRequest&&client.edits[@(latest.sessionId)],"superseded capture token was accepted or did not retry the active owner");[client cleanup:stale.sessionId];

    ProbeEditState* clear=makePending(22);[client requestCapture:clear];auto clearedToken=MathTypeBridgeTakeDocumentCaptureRequest();check(clearedToken>0,"document clear setup");EquationLabDocumentContextDidClear();
    check(client.captureRequest&&!client.captureRequest.claimed&&client.captureRequest.token!=clearedToken&&client.ownerCaptureBindings[@22]&&!client.documentSnapshots.count&&client.edits[@(clear.sessionId)]&&MathTypeBridgeCaptureWatch()!=0,"global document clear lost its live owner anchor or failed to issue a fresh request");
    [client forgetOwner:22];check(!client.ownerCaptureBindings[@22]&&!client.captureRequest,"exact owner release did not retire its capture binding and pending request");[client cleanup:clear.sessionId];
    auto bindingsBeforeClose=client.ownerCaptureBindings.count;ProbeEditState* closed=makePending(33);remember(closed);[client forgetOwner:33];check(client.ownerCaptureBindings.count==bindingsBeforeClose&&!client.documentSnapshots.count,"owner close did not retire only the released owner's metadata/XML");[client cleanup:closed.sessionId];
    ProbeEditState* documentClosed=cacheState(54,54,0,@"<closed-document/>");documentClosed.documentContext=@{@"identity":@"process:54",@"snapshot":@54,@"index":@0,@"name":@"closed.docx",@"ooxml":@"<closed-document/>"};remember(documentClosed);
    ProbeEditState* otherDocument=cacheState(55,55,0,@"<open-document/>");otherDocument.documentContext=@{@"identity":@"process:55",@"snapshot":@55,@"index":@0,@"name":@"open.docx",@"ooxml":@"<open-document/>"};remember(otherDocument);
    EquationLabDocumentContextDidCloseIdentity(54);
    check(!client.ownerCaptureBindings[@54]&&client.ownerCaptureBindings[@55]&&[client documentForOwner:otherDocument],"exact document close retired another document's live owner or retained the closed binding");
    ProbeEditState* written=cacheState(56,56,2,@"<before-word-replaced-ole/>");remember(written);
    bridge_probe::writtenTransportOwner(56,nullptr,0,nullptr);
    check(!client.ownerCaptureBindings[@56]&&![client documentForOwner:written]&&client.ownerCaptureBindings[@55],"written OLE retained a stale VBA Range binding or retired an unrelated owner");
    [client forgetOwner:55];
    ProbeEditState* expired=makePending(44);remember(expired);[client invalidateDocuments];[client requestCapture:expired];expired.documentDeadline=[NSDate dateWithTimeIntervalSinceNow:-1];
    check(MathTypeBridgeTakeDocumentCaptureRequest()==0&&!client.captureRequest&&!client.edits.count&&lastCaptureState==CaptureTimedOut,"expired unclaimed capture remained busy or could still be claimed");
    ProbeEditState* expiredResponse=makePending(44);[client requestCapture:expiredResponse];check(MathTypeBridgeTakeDocumentCaptureRequest()>0,"timeout left owner unable to retry");expiredResponse.documentDeadline=[NSDate dateWithTimeIntervalSinceNow:-1];
    check(MathTypeBridgeFinishDocumentCaptureRequest()==-4&&!client.captureRequest&&!client.edits.count,"late capture response reopened an expired session");EquationLabDocumentContextDidClear();
    transport=savedTransport;
}
void runPreCapturedActivationCases(){
    ProbeEditorTransport* savedTransport=transport;RejectingPreCaptureTransport* client=[RejectingPreCaptureTransport new];transport=client;
    NSDictionary* context=@{@"identity":@"process:77",@"snapshot":@770,@"index":@12,@"captureToken":@700,@"name":@"same-name.docx",@"ooxml":@"<same-formula/>",@"_preCapturedActivation":@YES};
    fixturePreCapturedActivation=context;
    check(MathTypeBridgeCaptureWatch()==1,"cold pre-captured activation did not keep Word's callback alive");
    [client begin:7700 native:[NSData dataWithBytes:"native" length:6]];
    check(client.nativeOpenRequests==1&&client.submittedBody[@"document"]&&[client.submittedBody[@"document"][@"identity"] isEqual:@"process:77"]&&[client.submittedBody[@"document"][@"index"] intValue]==12&&!client.submittedBody[@"document"][@"captureToken"]&&!client.submittedBody[@"document"][@"_preCapturedActivation"],"DoVerb did not submit the one-shot pre-captured ELCTX4 candidate directly");
    [[NSRunLoop currentRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:.05]];
    check(client.edits.count==0&&!client.captureRequest&&client.nativeOpenRequests==1,"service SHA rejection fell back to a post-DoVerb capture");
    fixturePreCapturedActivation=@{@"_preCaptureRejected":@YES};client.nativeOpenRequests=0;client.submittedBody=nil;
    [client begin:7701 native:[NSData dataWithBytes:"native" length:6]];
    check(client.nativeOpenRequests==0&&client.edits.count==0&&!client.captureRequest,"rejected/expired fast-path attempt launched a fallback capture");
    check(MathTypeBridgeCaptureWatch()==0,"idle transport kept the Word callback alive");
    client.backgroundSave=[ProbeBackgroundSave new];
    check(!client.backgroundSave.claimed&&MathTypeBridgeCaptureWatch()==1,"unclaimed sidebar save lost the Word callback after owner release");
    client.backgroundSave=nil;
    check(MathTypeBridgeCaptureWatch()==0,"finished sidebar save kept the callback alive");
    transport=savedTransport;
}
void runSavedCaptureRetryCases(){
    ProbeEditorTransport* saved=transport;SavedCaptureRetryTestTransport* client=[SavedCaptureRetryTestTransport new];transport=client;
    std::uint8_t bytes[29]={28};bytes[8]=1;
    NSData* native=[NSData dataWithBytes:bytes length:sizeof(bytes)];
    client.numberingSupportRegistered=YES;client.numberingContextSupportRegistered=YES;fixtureLiveOwner=42;
    fixturePreCapturedActivation=@{@"identity":@"process:77",@"snapshot":@770,@"index":@12,@"captureToken":@700,@"name":@"small.docx",@"ooxml":@"stale-zip",@"encoding":@"docx-base64",@"_preCapturedActivation":@YES};
    [client begin:9912 native:native];
    [[NSRunLoop currentRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:.05]];
    check(client.nativeOpenRequests==1&&client.captureRequest,"saved snapshot validation did not request live XML");
    auto token=MathTypeBridgeTakeDocumentCaptureRequest();
    check(token>0&&MathTypeBridgeDocumentCaptureRequiresLiveXML()==1&&MathTypeBridgeDocumentCaptureSnapshot()==770&&MathTypeBridgeDocumentCaptureIdentity()==77&&MathTypeBridgeDocumentCaptureIndex()==13,"live XML retry lost the exact Word Range binding");
    client.testDocumentContext=@{@"identity":@"process:78",@"snapshot":@771,@"index":@12,@"captureToken":@(token),@"name":@"small.docx",@"ooxml":@"<foreign-document/>"};
    EquationLabDocumentContextDidCapture();
    check(MathTypeBridgeFinishDocumentCaptureRequest()==-3&&client.nativeOpenRequests==1,"live retry accepted another document");
    token=MathTypeBridgeTakeDocumentCaptureRequest();
    client.testDocumentContext=@{@"identity":@"process:77",@"snapshot":@772,@"index":@12,@"captureToken":@(token),@"name":@"small.docx",@"ooxml":@"<fresh-live-document/>"};
    EquationLabDocumentContextDidCapture();
    check(token>0&&MathTypeBridgeFinishDocumentCaptureRequest()==0&&client.nativeOpenRequests==2&&[client.submittedBody[@"document"][@"snapshot"] isEqual:@772]&&[client.submittedBody[@"numberingContextSupport"] boolValue],"matching live XML did not retain document metadata and numbering capability");
    [client cleanup:9912];fixtureLiveOwner=0;transport=saved;
}
void runRetainedOwnerCases(){
    check(retainedOwnerEditingAllowed(true,42,42,nil),"direct live Word owner was not eligible");
    check(!retainedOwnerEditingAllowed(false,42,42,nil)&&!retainedOwnerEditingAllowed(true,0,0,nil)&&!retainedOwnerEditingAllowed(true,42,43,nil)&&!retainedOwnerEditingAllowed(true,42,42,@"request"),"foreign/closed/targeted owner acquired direct editing");
    ProbeEditorTransport* savedTransport=transport;RetainedOwnerTestTransport* client=[RetainedOwnerTestTransport new];transport=client;client.numberingSupportRegistered=YES;client.numberingContextSupportRegistered=YES;
    std::uint8_t bytes[29]={28};bytes[8]=1;NSData* native=[NSData dataWithBytes:bytes length:sizeof(bytes)];
    fixtureLiveOwner=42;
    auto state=[&](std::uint64_t id){ProbeEditState* s=[ProbeEditState new];s.sessionId=id;s.ownerIdentity=42;s.openNative=native;s.activation=++client.activation;s.documentContext=@{@"identity":@"untrusted:1",@"snapshot":@1,@"index":@9};s.bindingContext=s.documentContext;s.activationBinding=s.documentContext;s.preCapturedActivation=YES;s.awaitingDocument=YES;client.edits[@(id)]=s;return s;};
    ProbeEditState* direct=state(88001);[client captureFailed:direct];
    check(direct.retainedOwnerOnly&&!direct.awaitingDocument&&!direct.documentContext&&!direct.bindingContext&&!direct.activationBinding,"failed metadata survived in direct OLE editing");
    check(client.submittedBody[@"native"]&&!client.submittedBody[@"document"]&&!client.submittedBody[@"numberingSupport"]&&!client.submittedBody[@"numberingContextSupport"],"owner-only request retained document-wide write capabilities");
    check(![client openRetainedOwner:direct],"owner-only fallback repeated");[client cleanup:direct.sessionId];client.submittedBody=nil;
    ProbeEditState* targeted=state(88002);targeted.documentRequestId=@"explicit-document-request";[client captureFailed:targeted];
    check(!client.submittedBody&&![client active:targeted],"targeted document request bypassed identity validation");
    ProbeEditState* closed=state(88003);fixtureLiveOwner=0;[client captureFailed:closed];
    check(!client.submittedBody&&![client active:closed],"closed OLE owner was reopened");
    fixtureLiveOwner=42;
    auto timeoutCase=[&](std::uint64_t id,BOOL claimed,BOOL allowed){
        client.submittedBody=nil;
        ProbeEditState* pending=state(id);pending.documentContext=nil;pending.bindingContext=nil;pending.activationBinding=nil;
        pending.openDigest=@"test-native-sha";pending.requiresDocumentCapture=YES;pending.documentDeadline=[NSDate dateWithTimeIntervalSinceNow:8];
        if(!allowed)pending.documentRequestId=@"explicit-document-request";
        [client requestCapture:pending];check(client.captureRequest!=nil,"timeout fallback setup did not issue a capture request");
        if(claimed)check([client takeCaptureRequest]>0,"timeout fallback setup failed to claim request");
        pending.documentDeadline=[NSDate dateWithTimeIntervalSinceNow:-1];
        if(claimed)check([client finishCaptureRequest:YES]==-4,"expired claimed capture returned wrong result");
        else check([client takeCaptureRequest]==0,"expired unclaimed capture was claimed");
        check(!client.captureRequest,"expired capture request remained active");
        if(allowed){
            check(lastCaptureState==CaptureReady&&pending.retainedOwnerOnly&&[client active:pending],"successful retained-owner fallback was incorrectly marked timed out");
            check(client.submittedBody[@"native"]&&!client.submittedBody[@"document"],"timeout fallback did not submit only the exact live owner");
            [client cleanup:pending.sessionId];
        }else check(lastCaptureState==CaptureTimedOut&&![client active:pending]&&!client.submittedBody,"failed retained-owner fallback did not remain a timeout");
    };
    timeoutCase(88005,NO,YES);timeoutCase(88006,YES,YES);
    timeoutCase(88007,NO,NO);timeoutCase(88008,YES,NO);
    fixtureLiveOwner=42;ProbeEditState* stale=state(88004);++client.activation;
    check(![client openRetainedOwner:stale]&&!client.submittedBody,"superseded activation opened old owner");[client cleanup:stale.sessionId];
    fixtureLiveOwner=0;transport=savedTransport;
}
void runSelectionSnapshotCases(){
    ProbeEditorTransport* savedTransport=transport;CaptureTestTransport* client=[CaptureTestTransport new];transport=client;
    auto makePending=[&](std::uint64_t id){ProbeEditState* state=[ProbeEditState new];state.sessionId=id;state.ownerIdentity=id;state.openDigest=@"selection-native-sha";state.activation=++client.activation;state.awaitingDocument=YES;state.documentDeadline=[NSDate dateWithTimeIntervalSinceNow:2];client.edits[@(id)]=state;return state;};
    fixtureDocumentContext=@{@"identity":@"process:1",@"snapshot":@7,@"index":@9,@"name":@"same-name.docx",@"ooxml":@"<full-document/>"};NSDictionary* selectedContext=fixtureDocumentContext;fixtureSelectionPending=YES;documentCapturedAt=[NSDate dateWithTimeIntervalSinceNow:-1];
    ProbeEditState* first=makePending(701);[client documentReady];
    check(client.openedContexts==1&&first.documentContext==selectedContext,"aged ELCTX3 selection snapshot was not dispatched to the first owner");
    check(!fixtureDocumentContext&&!fixtureSelectionPending&&!documentCapturedAt,"ELCTX3 selection snapshot was not consumed when dispatched");
    ProbeEditState* second=makePending(702);[client documentReady];
    check(client.openedContexts==1&&!second.documentContext,"a second owner borrowed the consumed selection snapshot");
    [client cleanup:first.sessionId];[client cleanup:second.sessionId];

    ProbeEditState* cached=cacheState(703,7,9,@"<owned-snapshot/>");cached.documentEpoch=client.documentEpoch;cached.editGeneration=client.cacheGeneration;[client rememberDocument:cached];
    auto bytes=client.documentBytes,owners=client.ownerDocuments.count,bindings=client.ownerCaptureBindings.count;
    fixtureDocumentContext=@{@"identity":@"process:1",@"snapshot":@7,@"index":@9,@"name":@"same-name.docx",@"ooxml":@"<full-document/>"};fixtureSelectionPending=YES;documentCapturedAt=NSDate.date;
    EquationLabDocumentContextDidClearSelection();fixtureDocumentContext=nil;fixtureSelectionPending=NO;
    check(client.documentBytes==bytes&&client.ownerDocuments.count==owners&&client.ownerCaptureBindings.count==bindings,"selection clear invalidated retained owner cache");

    fixtureDocumentContext=@{@"identity":@"process:1",@"snapshot":@8,@"index":@9,@"name":@"same-name.docx",@"ooxml":@"<invalidated-selection/>"};fixtureSelectionPending=YES;documentCapturedAt=nil;
    ProbeEditState* invalidated=makePending(705);auto openedAfterClear=client.openedContexts;[client documentReady];
    check(client.openedContexts==openedAfterClear&&!invalidated.documentContext,"ELCTX3 bypassed a missing capture timestamp after write/cache invalidation");
    [client cleanup:invalidated.sessionId];fixtureDocumentContext=nil;fixtureSelectionPending=NO;

    fixtureDocumentContext=@{@"identity":@"process:1",@"snapshot":@8,@"index":@9,@"name":@"same-name.docx",@"ooxml":@"<legacy-document/>"};fixtureSelectionPending=NO;documentCapturedAt=[NSDate dateWithTimeIntervalSinceNow:-1];
    ProbeEditState* expired=makePending(704);auto opened=client.openedContexts;[client documentReady];
    check(client.openedContexts==opened&&!expired.documentContext,"ELCTX2 capture unexpectedly bypassed its 0.5-second TTL");
    [client cleanup:expired.sessionId];client.testDocumentContext=nil;fixtureDocumentContext=nil;fixtureSelectionPending=NO;documentCapturedAt=nil;

    fixtureDocumentContext=@{@"identity":@"process:1",@"snapshot":@9,@"index":@9,@"name":@"same-name.docx",@"ooxml":@"<late-exact-selection/>"};NSDictionary* lateExact=fixtureDocumentContext;fixtureSelectionPending=YES;documentCapturedAt=[NSDate dateWithTimeIntervalSinceNow:-1];
    ProbeEditState* late=makePending(706);late.documentDeadline=[NSDate dateWithTimeIntervalSinceNow:-1];auto beforeLate=client.openedContexts;[client documentReady];
    check(client.openedContexts==beforeLate+1&&late.documentContext==lateExact&&!late.awaitingDocument,"fresh anchored capture arriving after the wall-clock deadline was discarded");
    check(!fixtureDocumentContext&&!fixtureSelectionPending&&!documentCapturedAt,"late exact selection was not consumed once dispatched");[client cleanup:late.sessionId];

    fixtureDocumentContext=@{@"identity":@"process:1",@"snapshot":@10,@"index":@10,@"name":@"same-name.docx",@"ooxml":@"<stale-legacy-capture/>"};fixtureSelectionPending=NO;documentCapturedAt=[NSDate dateWithTimeIntervalSinceNow:-1];
    ProbeEditState* staleLegacy=makePending(707);staleLegacy.documentDeadline=[NSDate dateWithTimeIntervalSinceNow:-1];beforeLate=client.openedContexts;[client documentReady];
    check(client.openedContexts==beforeLate&&!staleLegacy.documentContext,"wall-clock-expired legacy capture bypassed its freshness limit");[client cleanup:staleLegacy.sessionId];

    fixtureDocumentContext=@{@"identity":@"process:1",@"snapshot":@12,@"index":@10,@"name":@"same-name.docx",@"ooxml":@"<sticky-selection/>"};fixtureSelectionPending=YES;documentCapturedAt=NSDate.date;
    ProbeEditState* tokenRequired=makePending(709);tokenRequired.requiresDocumentCapture=YES;beforeLate=client.openedContexts;[client documentReady];
    check(client.openedContexts==beforeLate&&tokenRequired.awaitingDocument&&client.captureRequest.state==tokenRequired,"sticky ELCTX3 selection proved initial ownership without a fresh activation token");[client cleanup:tokenRequired.sessionId];client.captureRequest=nil;

    ProbeEditState* ended=makePending(708);ended.requiresDocumentCapture=YES;ended.documentDeadline=[NSDate dateWithTimeIntervalSinceNow:-1];lastCaptureState=CaptureTimedOut;[client fail:ended code:InvalidReply];
    check(!client.edits[@(ended.sessionId)]&&ended.terminal,"expired on-demand capture did not retire its state");
    fixtureDocumentContext=@{@"identity":@"process:1",@"snapshot":@11,@"index":@11,@"name":@"same-name.docx",@"ooxml":@"<post-timeout-selection/>"};fixtureSelectionPending=YES;documentCapturedAt=NSDate.date;
    beforeLate=client.openedContexts;[client documentReady];
    check(client.openedContexts==beforeLate&&!ended.documentContext,"a later exact selection resurrected a timeout-retired OLE state");
    fixtureDocumentContext=nil;fixtureSelectionPending=NO;documentCapturedAt=nil;
    transport=savedTransport;
}
NSString* minimalSinglePagePdfBase64(){
    const char* objects[]={
        "<< /Type /Catalog /Pages 2 0 R >>",
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 72 36] /Resources << >> /Contents 4 0 R >>",
        "<< /Length 23 >>\nstream\n0 0 0 RG 4 4 64 28 re S\nendstream"
    };
    std::string pdf="%PDF-1.4\n";
    std::vector<std::size_t> offsets;
    for(std::size_t i=0;i<4;++i){
        offsets.push_back(pdf.size());
        pdf+=std::to_string(i+1)+" 0 obj\n"+objects[i]+"\nendobj\n";
    }
    const std::size_t xref=pdf.size();
    pdf+="xref\n0 5\n0000000000 65535 f \n";
    for(auto off:offsets){
        char line[32];std::snprintf(line,sizeof(line),"%010zu 00000 n \n",off);pdf+=line;
    }
    pdf+="trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n"+std::to_string(xref)+"\n%%EOF\n";
    return [[NSData dataWithBytes:pdf.data() length:pdf.size()] base64EncodedStringWithOptions:0];
}
void runEncodingCases(){
    auto gate=dispatch_semaphore_create(0);
    dispatch_async(wordEncodingQueue(),^{dispatch_semaphore_wait(gate,dispatch_time(DISPATCH_TIME_NOW,3*NSEC_PER_SEC));});
    auto payload=[ELWordPayload encodeBytes:MaxWordXMLBytes using:^NSString*{
        return NSThread.isMainThread?nil:@"encoded";
    }];
    check(payload&&![ELWordPayload encodeBytes:1 using:^NSString*{return @"overflow";}],"pending XML exceeded the shared byte budget");
    NSMutableDictionary* document=[@{@"ooxml":payload,@"captureToken":@5,@"snapshot":@6} mutableCopy];
    NSMutableData* native=[[@"abc" dataUsingEncoding:NSUTF8StringEncoding] mutableCopy];
    NSMutableArray<PacketTestRequest*>* requests=[NSMutableArray array];
    for(NSString* path in @[@"native-open",@"native-insert-open",@"native-rebind",@"native-enrich"]){
        auto url=[NSURL URLWithString:[@"http://127.0.0.1:1/api/" stringByAppendingString:path]];
        NSMutableDictionary* body=[@{@"document":document} mutableCopy];
        if([path isEqual:@"native-open"])body[@"native"]=native;
        auto request=[[PacketTestRequest alloc] initWithURL:url body:body completion:nil];
        check(!request.packet&&!request.task,"queued XML blocked the owner thread");
        [requests addObject:request];
    }
    document[@"snapshot"]=@7;[native setLength:0];
    auto url=[NSURL URLWithString:@"http://127.0.0.1:1/api/native-open"];
    __block BOOL cancelledCallback=NO;
    auto cancelled=[[ProbeJsonRequest alloc] initWithURL:url body:@{@"document":document} completion:^(NSDictionary*,NSError*){cancelledCallback=YES;}];
    [cancelled cancel];
    __block BOOL rejected=NO;
    auto invalid=[[ProbeJsonRequest alloc] initWithURL:url body:@{@"document":document} completion:^(NSDictionary*,NSError* error){
        rejected=NSThread.isMainThread&&[error.domain isEqual:@"NativeEquationTransport"];
    }];
    invalid.maySend=^BOOL{return NO;};
    dispatch_semaphore_signal(gate);
    pumpUntil(^{return rejected&&requests.lastObject.packet!=nil;},3,"encoding did not finish on the main queue");
    check(!cancelledCallback&&!cancelled.task&&!invalid.task,"cancelled or stale snapshot issued HTTP");
    for(PacketTestRequest* request in requests){
        NSDictionary* body=[NSJSONSerialization JSONObjectWithData:request.packet.HTTPBody options:0 error:nullptr];
        check([body[@"document"][@"snapshot"] isEqual:@6]&&!body[@"document"][@"captureToken"]&&[body[@"document"][@"ooxml"] isEqual:@"encoded"],"HTTP encoding leaked private fields or sent a mutable snapshot");
        if(request==requests.firstObject)check([body[@"native"] isEqual:@"YWJj"],"native base64 changed");
        auto config=[ProbeHttpSession forURL:request.packet.URL].session.configuration;
        if([request.packet.URL.path isEqual:@"/api/native-insert-open"])
            check(config.timeoutIntervalForRequest==30&&config.timeoutIntervalForResource==35,"insertion lost its cold snapshot timeout");
        else check(config.timeoutIntervalForRequest==10&&config.timeoutIntervalForResource==15,"insertion changed unrelated request timeouts");
    }
    auto client=[ProbeEditorTransport new];auto state=[ProbeEditState new];state.sessionId=44;
    state.ownerIdentity=fixtureLiveOwner;state.documentContext=[document copy];client.edits[@44]=state;
    check([client currentSnapshot:state.documentContext forState:state],"live snapshot rejected");
    check(![client currentSnapshot:document forState:state],"replacement snapshot borrowed a token");
    [client invalidateDocuments];
    check(![client currentSnapshot:state.documentContext forState:state],"previous epoch installed a late snapshot");
    check(jsonRequest(url,[@"{}" dataUsingEncoding:NSUTF8StringEncoding],1500).timeoutInterval==6.5,"incorrect long poll timeout");
}
double runPollCases(){
    ProbeEditorTransport* saved=transport;
    auto client=[CommitOutcomeTestTransport new];transport=client;
    auto start=[&](){
        auto state=[ProbeEditState new];state.sessionId=77;state.activation=++client.activation;
        state.expires=[NSDate dateWithTimeIntervalSinceNow:60];state.ticket=@"ticket";
        client.edits[@77]=state;[client poll:state];return state;
    };
    auto state=start();
    check([client.lastPoll[@"waitMs"] isEqual:@1500],"production poll must be bounded");
    client.inFlight(@{@"state":@"editing"},nil);
    check(client.delay>=145&&client.delay<=150,"fast empty poll must back off");
    [client poll:state];
    const auto startTime=NSProcessInfo.processInfo.systemUptime;
    [NSThread sleepForTimeInterval:.065];
    client.inFlight(@{@"state":@"editing"},nil);
    const double idlePeriod=(NSProcessInfo.processInfo.systemUptime-startTime)*1000+client.delay;
    check(idlePeriod>=148&&idlePeriod<=154,"65 ms empty poll missed the 150 ms period");
    [client poll:state];
    [NSThread sleepForTimeInterval:.160];
    client.inFlight(@{@"state":@"editing"},nil);
    check(client.delay==0,"long poll paid a second delay");
    [client poll:state];client.inFlight(nil,[NSError errorWithDomain:@"NativeEquationHTTP" code:400 userInfo:nil]);
    check(state.legacyPoll&&client.delay==0,"strict service did not downgrade");
    [client poll:state];check(!client.lastPoll[@"waitMs"],"legacy service received waitMs");
    client.inFlight(@{@"state":@"editing"},nil);check(client.delay>=145&&client.delay<=150,"legacy service busy loop");
    [client poll:state];client.inFlight(@{@"state":@"cancelled"},nil);
    check(!client.retired&&!client.edits.count,"consumed cancellation was retired twice");
    client.interval=10;state=start();
    check([client.lastPoll[@"waitMs"] isEqual:@10],"test interval ignored");
    client.inFlight(@{@"state":@"navigate",@"index":@1},nil);
    check(!client.retired&&!client.edits.count,"consumed navigation was retired twice");
    state=start();client.inFlight(@{@"state":@"unknown"},nil);
    check(client.retired==1&&!client.edits.count,"unknown state skipped retirement");
    state=start();[client cleanup:state.sessionId];client.inFlight(@{@"state":@"complete"},nil);
    check(client.retired==2&&client.ackBodies.count==1&&[client.ackBodies[0][@"ok"] isEqual:@NO],"Close lost a concurrent delivery");
    client.inFlight(@{@"state":@"complete"},nil);
    check(client.ackBodies.count==1,"late duplicate callback acknowledged twice");
    for(auto code:{NSURLErrorTimedOut,NSURLErrorNetworkConnectionLost,NSURLErrorCancelled}){
        state=start();auto expired=client.inFlight;
        expired(nil,[NSError errorWithDomain:NSURLErrorDomain code:code userInfo:nil]);
        check(state.failures==1&&client.delay==10,"transient poll failure did not back off");
        [client poll:state];auto pending=[ProbeJsonRequest new];state.request=pending;
        expired(@{@"state":@"complete"},nil);
        check(state.request==pending&&[client active:state]&&client.ackBodies.count==1,"obsolete callback consumed the next poll");
        client.inFlight(@{@"state":@"cancelled"},nil);
        check(!client.edits.count,"replacement poll could not retire the owner");
    }
    const BOOL previous=emulateDeferredReopen;emulateDeferredReopen=YES;
    state=start();state.request=[ProbeJsonRequest new];
    [client begin:state.sessionId native:nil];
    pumpUntil(^BOOL{return client.forwards==1;},.1,"in-flight poll delayed bringForward");
    check(client.verification!=nil,"forwarding during a long poll skipped verification");
    client.verification(@{@"verified":@"true"},nil);
    client.inFlight(@{@"state":@"editing"},nil);
    check([client wantsReopen:state]&&client.forwards==1,"old editing confirmed a new activation or launched twice");
    [client poll:state];check(!client.lastPoll[@"waitMs"],"fresh ticket check waited on a long poll");
    client.inFlight(@{@"state":@"editing"},nil);
    check(![client wantsReopen:state]&&client.forwards==1,"fresh editing failed to clear cancel recovery");
    [client poll:state];client.inFlight(@{@"state":@"cancelled"},nil);
    check(!client.edits.count,"ordinary cancel reopened an already confirmed ticket");
    // Two verbs may share both the ticket and the original long poll.
    state=start();auto poll=[ProbeJsonRequest new];state.request=poll;
    [client begin:state.sessionId native:nil];
    pumpUntil(^BOOL{return client.forwards==2;},.1,"first activation was not forwarded");
    auto older=client.verification;client.verification=nil;
    [client begin:state.sessionId native:nil];
    pumpUntil(^BOOL{return client.forwards==3;},.1,"second activation was not forwarded");
    older(@{@"verified":@YES},nil);
    check([client wantsReopen:state]&&client.verification,"old verification confirmed a later verb");
    client.verification(@{@"verified":@YES},nil);client.verification=nil;
    check(![client wantsReopen:state]&&state.request==poll,"verification lost the active poll or left recovery armed");
    client.inFlight(@{@"state":@"cancelled"},nil);
    check(!client.edits.count,"verified activation reopened on user cancel");
    // Close may arrive after the poll retired the edit but before the read.
    state=start();state.request=[ProbeJsonRequest new];state.ownerIdentity=77;
    [client begin:state.sessionId native:nil];
    pumpUntil(^BOOL{return client.forwards==4;},.1,"close test did not forward A");
    auto read=client.reopenVerification.request;
    client.inFlight(@{@"state":@"cancelled"},nil);
    check(!client.edits.count&&read&&!read.cancelled,"cleanup lost the pending verification or kept an edit");
    [client forgetOwner:77];
    client.verification(nil,[NSError errorWithDomain:@"NativeEquationHTTP" code:400 userInfo:nil]);
    check(read.cancelled&&!client.reopenVerification&&!client.edits.count,"late verification revived a closed owner");
    client.verification=nil;
    // Supersede A before its queued bring-forward or terminal callback runs.
    for(NSString* status in @[@"editing",@"cancelled",@"navigate"]){
        state=start();state.request=[ProbeJsonRequest new];state.ownerIdentity=1;
        [client begin:state.sessionId native:nil];++client.activation;
        check(![client wantsReopen:state],"superseded A still owns its reopen");
        client.inFlight(@{@"state":status,@"index":@1},nil);
        if([status isEqual:@"editing"]){[client poll:state];client.inFlight(@{@"state":@"cancelled"},nil);}
        check(!client.edits.count&&!client.reopenToolHandoff,"late A recreated its session over B");
    }
    emulateDeferredReopen=previous;
    client.inFlight=nil;transport=saved;lastError=0;
    return idlePeriod;
}
void runCommitOutcomeAndReopenReceiptCases(){
    ProbeEditorTransport* saved=transport;
    std::uint8_t rawNative[29]={28};rawNative[8]=1;rawNative[28]=0x5a;
    NSString* nativeB64=[[NSData dataWithBytes:rawNative length:sizeof(rawNative)] base64EncodedStringWithOptions:0];
    NSString* pdfB64=minimalSinglePagePdfBase64();
    NSDictionary* completePayload=@{@"state":@"complete",@"native":nativeB64,@"pdf":pdfB64,@"width":@2540,@"height":@1270};
    {
        auto client=[CommitOutcomeTestTransport new];transport=client;
        auto edit=[ProbeEditState new];edit.sessionId=95000;edit.activation=++client.activation;
        edit.ticket=@"complete";edit.expires=[NSDate dateWithTimeIntervalSinceNow:60];client.edits[@95000]=edit;
        [client poll:edit];edit.request=[ProbeJsonRequest new];
        [client begin:edit.sessionId native:nil];
        const BOOL previous=emulateDeferredReopen;emulateDeferredReopen=YES;
        client.inFlight(completePayload,nil);client.inFlight=nil;emulateDeferredReopen=previous;
        check(!client.edits.count&&client.ackBodies.count==1&&[client.ackBodies[0][@"ok"] isEqual:@YES],
              "complete before queued bringForward lost the commit or reopened A");
    }
    auto runPollCase=[&](std::uint64_t sid,BOOL reopen,bridge_probe::EditCommitResult outcome){
        CommitOutcomeTestTransport* client=[CommitOutcomeTestTransport new];transport=client;
        lastError=0;fixtureUseCustomCommit=YES;fixtureCommitOutcome=outcome;
        ProbeEditState* st=[ProbeEditState new];
        st.sessionId=sid;st.ownerIdentity=99;st.activation=++client.activation;
        st.ticket=[@"c" stringByPaddingToLength:64 withString:@"c" startingAtIndex:0];
        st.expires=[NSDate dateWithTimeIntervalSinceNow:60];
        st.reopenRequested=reopen;st.reopenActivation=st.activation;
        client.edits[@(sid)]=st;
        client.pollReply=completePayload;
        [client poll:st];
        fixtureUseCustomCommit=NO;
        check(client.retired==(outcome.commitResult==bridge_probe::Ok?0u:1u),"wrong cleanup for commit outcome");
        return client;
    };
    // Case 1: Clean rollback failure -> definite ok:false without uncertain.
    {
        bridge_probe::EditCommitResult failClean{};failClean.commitResult=bridge_probe::Unexpected;failClean.rolledBack=true;failClean.uncertain=false;
        CommitOutcomeTestTransport* client=runPollCase(95001,NO,failClean);
        check(client.ackBodies.count==1&&![client.ackBodies[0][@"ok"] boolValue]&&!client.ackBodies[0][@"uncertain"],"clean rollback failure must ack definite ok:false");
        check(!client.edits[@95001]&&lastError==ApplyFailure,"clean rollback failure did not retire session or record ApplyFailure");
    }
    // Case 2: Uncertain failure (host notified / storage touched) -> ok:false + uncertain:true.
    {
        bridge_probe::EditCommitResult failUncertain{};failUncertain.commitResult=bridge_probe::Unexpected;failUncertain.hostNotified=true;failUncertain.uncertain=true;
        CommitOutcomeTestTransport* client=runPollCase(95002,NO,failUncertain);
        check(client.ackBodies.count==1&&![client.ackBodies[0][@"ok"] boolValue]&&[client.ackBodies[0][@"uncertain"] boolValue],"uncertain save failure must ack ok:false with uncertain:true");
        check(!client.edits[@95002]&&lastError==ApplyFailure,"uncertain save failure did not retire session");
    }
    // Case 3 (P1-3): Reopen DoVerb failure after committed save -> ack MUST remain ok:true!
    {
        bridge_probe::EditCommitResult commitOkReopenFail{};commitOkReopenFail.commitResult=bridge_probe::Ok;commitOkReopenFail.reopenResult=bridge_probe::Unexpected;
        CommitOutcomeTestTransport* client=runPollCase(95003,YES,commitOkReopenFail);
        check(client.ackBodies.count==1&&[client.ackBodies[0][@"ok"] boolValue]&&!client.ackBodies[0][@"uncertain"],"reopen failure must NOT overwrite previous committed save receipt with ok:false");
        check(!client.edits[@95003]&&lastError==LaunchFailure,"reopen failure should record independent LaunchFailure without touching committed ack");
    }
    // Case 4: Background save uncertain failure -> ackBackgroundUncertain.
    {
        CommitOutcomeTestTransport* client=[CommitOutcomeTestTransport new];transport=client;
        fixtureUseCustomCommit=YES;
        fixtureCommitOutcome={};fixtureCommitOutcome.commitResult=bridge_probe::Unexpected;fixtureCommitOutcome.hostNotified=true;fixtureCommitOutcome.uncertain=true;
        NSData* nativeData=[NSData dataWithBytes:rawNative length:sizeof(rawNative)];
        NSData* pdfData=[[NSData alloc] initWithBase64EncodedString:pdfB64 options:0];
        ProbeBackgroundSave* save=[ProbeBackgroundSave new];
        save.claimed=YES;save.ticket=[@"b" stringByPaddingToLength:64 withString:@"b" startingAtIndex:0];save.session=@"95004";
        save.native=nativeData;save.pdf=pdfData;save.extent={2540,1270};save.index=0;
        save.expectedDigest=nativeDigest(nativeData);save.binding=@{@"identity":@"doc:1",@"snapshot":@10,@"index":@0};
        client.backgroundSave=save;
        check([client applyBackground:95004 native:nativeData],"background save did not execute");
        fixtureUseCustomCommit=NO;
        check(client.ackBodies.count==1&&![client.ackBodies[0][@"ok"] boolValue]&&[client.ackBodies[0][@"uncertain"] boolValue],"background save uncertain failure must send uncertain ack");
    }
    transport=saved;
}
void runCaptureDeadlineCase(){
    auto saved=transport;auto client=[CommitOutcomeTestTransport new];transport=client;
    auto state=[ProbeEditState new];state.sessionId=95111;state.activation=++client.activation;
    state.ownerIdentity=1;state.openNative=[NSMutableData dataWithLength:29];state.openDigest=nativeDigest(state.openNative);
    state.awaitingDocument=YES;state.requiresDocumentCapture=YES;
    state.expires=[NSDate dateWithTimeIntervalSinceNow:90];
    state.documentDeadline=[NSDate dateWithTimeIntervalSinceNow:3];client.edits[@95111]=state;
    [client scheduleCaptureDeadline:state];[client requestCapture:state];
    const auto first=MathTypeBridgeTakeDocumentCaptureRequest();
    check(first>0,"initial capture not claimed");
    client.testDocumentContext=@{@"identity":@"process:11",@"snapshot":@91,@"index":@0,@"captureToken":@(first),@"scope":@"selection",@"count":@2,@"ooxml":@"<selection/>"};
    EquationLabDocumentContextDidCapture();
    check(MathTypeBridgeFinishDocumentCaptureRequest()==0&&state.opening&&!state.awaitingDocument,"initial selection capture did not finish");
    state.ticket=@"deadline";state.opening=NO;state.bindingContext=state.documentContext;state.documentContext=nil;
    client.pollReply=@{@"state":@"editing",@"loadDocument":@YES};[client poll:state];
    const auto second=MathTypeBridgeTakeDocumentCaptureRequest();
    check(second>0&&second!=first&&state.documentDeadline.timeIntervalSinceNow>59,"missing 60s enrichment deadline");
    [[NSRunLoop mainRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:3.2]];
    check(state.enrichingDocument&&state.awaitingDocument&&MathTypeBridgeDocumentCaptureRequestToken()==second,"old 3s deadline killed active 60s enrichment");
    client.testDocumentContext=@{@"identity":@"process:11",@"snapshot":@92,@"index":@0,@"captureToken":@(second),@"ooxml":@"<full/>"};
    EquationLabDocumentContextDidCapture();
    check(MathTypeBridgeFinishDocumentCaptureRequest()==0&&!state.awaitingDocument,"full capture rejected after original deadline");
    [client cleanup:state.sessionId];transport=saved;
}
void runWordRebindRecoveryCases(){
    ProbeEditorTransport* saved=transport;
    RebindTestTransport* client=[RebindTestTransport new];transport=client;
    client.numberingSupportRegistered=YES;client.numberingContextSupportRegistered=YES;client.numberingExistingSupportRegistered=YES;
    std::uint8_t bytes[29]={28};bytes[8]=1;bytes[28]=0x77;NSData* native=[NSData dataWithBytes:bytes length:sizeof(bytes)];
    fixtureLiveOwner=501;

    // 1. Timeout fallback retains activationBinding for later rebind, and rebindDocument succeeds on matching capture.
    ProbeEditState* st=[ProbeEditState new];
    st.sessionId=96001;st.ownerIdentity=501;st.openNative=native;st.openDigest=nativeDigest(native);
    st.activation=++client.activation;st.expires=[NSDate dateWithTimeIntervalSinceNow:60];
    st.activationBinding=@{@"identity":@"process:50",@"snapshot":@500,@"index":@3};
    st.retainedOwnerOnly=YES;st.retainedActivationBinding=st.activationBinding;st.activationBinding=nil;
    st.ticket=[@"a" stringByPaddingToLength:64 withString:@"a" startingAtIndex:0];
    client.edits[@96001]=st;

    client.pollReply=@{@"state":@"editing",@"rebindDocument":@YES};
    [client poll:st];
    check(st.rebindingDocument&&st.awaitingDocument&&client.captureRequest!=nil,"rebindDocument poll flag did not trigger document capture");
    std::int32_t token=MathTypeBridgeTakeDocumentCaptureRequest();
    check(token>0&&MathTypeBridgeDocumentCaptureIsEnrichment()==0&&MathTypeBridgeDocumentCaptureSnapshot()==500&&MathTypeBridgeDocumentCaptureIndex()==4,"rebind capture request lost retained anchor or set enrichment flag");
    client.testDocumentContext=@{@"identity":@"process:50",@"snapshot":@501,@"index":@3,@"captureToken":@(token),@"name":@"paper.docx",@"ooxml":@"<rebound-doc/>"};
    EquationLabDocumentContextDidCapture();
    client.holdRebind=YES;
    check(MathTypeBridgeFinishDocumentCaptureRequest()==0,"rebind capture did not complete cleanly");
    check(st.rebindRequest.maySend&&st.rebindRequest.maySend(),"fresh rebind blocked before submission");
    EquationLabDocumentContextDidClear();
    check(!st.rebindRequest.maySend(),"stale queued rebind allowed to send");
    client.heldReply(@{@"ok":@YES},nil);client.heldReply=nil;
    check(client.rebindBodies.count==1&&!client.rebindBodies[0][@"document"][@"captureToken"]&&[client.rebindBodies[0][@"numberingSupport"] boolValue],"rebind request omitted capabilities or leaked captureToken");
    check(!st.retainedOwnerOnly&&!st.rebindingDocument&&[st.bindingContext[@"identity"] isEqual:@"process:50"]&&[st.bindingContext[@"snapshot"] isEqual:@501],"successful rebind did not upgrade active session out of single-equation mode");
    check(!client.documentSnapshots.count&&!client.ownerDocuments.count,"clear republished expired XML");
    NSDictionary* targetSave=@{@"state":@"complete",@"native":[native base64EncodedStringWithOptions:0],
                       @"pdf":minimalSinglePagePdfBase64(),@"width":@2540,@"height":@1270,
                       @"target":@{@"index":@4,@"expectedNativeSha256":nativeDigest(native),@"documentIdentity":@"process:50"}};
    client.pollReply=targetSave;
    [client poll:st];
    check(MathTypeBridgeTakeBackgroundSave()==501&&MathTypeBridgeBackgroundSaveIndex()==5,"post-clear sidebar target lost snapshot 501");
    [client begin:97001 native:native];
    check([client.receipt[@"ok"] isEqual:@YES]&&[client.receipt[@"session"] isEqual:@"96001"]&&!client.backgroundSave,"post-clear sidebar write failed ACK");

    // Node has accepted snapshot 501, but the poll connection wins the race
    // against the rebind HTTP response. Use the real target validation and ACK.
    enum class Delivery { Accepted, Closed, Failed, CleanedUp, ClosedAfterBind, ClosedBeforeClaim, Foreign };
    for(auto scenario:{Delivery::Accepted,Delivery::Closed,Delivery::Failed,Delivery::CleanedUp,
                       Delivery::ClosedAfterBind,Delivery::ClosedBeforeClaim,Delivery::Foreign}){
        client.receipt=nil;client.receipts=0;
        auto edit=[ProbeEditState new];edit.sessionId=96101;edit.ownerIdentity=fixtureLiveOwner;
        edit.activation=++client.activation;edit.expires=[NSDate dateWithTimeIntervalSinceNow:60];
        edit.ticket=@"early-target";edit.openDigest=nativeDigest(native);edit.retainedOwnerOnly=YES;
        edit.retainedActivationBinding=@{@"identity":@"process:50",@"snapshot":@500,@"index":@3};
        client.edits[@96101]=edit;
        client.pollReply=@{@"state":@"editing",@"rebindDocument":@YES};[client poll:edit];
        token=MathTypeBridgeTakeDocumentCaptureRequest();
        check(token>0&&MathTypeBridgeDocumentCaptureSnapshot()==500,"early save lost rebind anchor");
        NSMutableDictionary* context=[client.testDocumentContext mutableCopy];context[@"captureToken"]=@(token);
        client.testDocumentContext=context;EquationLabDocumentContextDidCapture();
        check(MathTypeBridgeFinishDocumentCaptureRequest()==0&&client.heldReply&&edit.rebindRequest.maySend()&&
              [client.rebindBodies.lastObject[@"document"][@"snapshot"] isEqual:@501],"missing in-flight snapshot 501");
        auto respond=client.heldReply;client.heldReply=nil;
        EquationLabDocumentContextDidClear();
        if(scenario==Delivery::ClosedAfterBind){
            respond(@{@"ok":@YES},nil);EquationLabDocumentContextDidCloseIdentity(50);
            client.pollReply=targetSave;[client poll:edit];
        }else{
            NSMutableDictionary* payload=[targetSave mutableCopy];
            if(scenario==Delivery::Foreign){
                NSMutableDictionary* target=[targetSave[@"target"] mutableCopy];
                target[@"documentIdentity"]=@"process:51";payload[@"target"]=target;
            }
            client.pollReply=payload;[client poll:edit];
            check([client active:edit]&&!client.backgroundSave&&!client.receipts,"early target rejected or applied before rebind settled");
            const auto polls=client.polls;
            [client poll:edit];
            check(client.polls==polls,"consumed target ticket was polled again");
            if(scenario==Delivery::Closed)EquationLabDocumentContextDidCloseIdentity(50);
            if(scenario==Delivery::CleanedUp)[client cleanup:edit.sessionId];
            if(scenario==Delivery::Failed)respond(nil,[NSError errorWithDomain:@"NativeEquationHTTP" code:400 userInfo:nil]);
            else respond(@{@"ok":@YES},nil);
            if(scenario==Delivery::ClosedBeforeClaim)EquationLabDocumentContextDidCloseIdentity(50);
        }
        if(scenario==Delivery::Accepted){
            check(!client.receipts&&MathTypeBridgeTakeBackgroundSave()==501&&MathTypeBridgeBackgroundSaveIndex()==5,
                  "early target did not resume on snapshot 501");
            [client begin:97101 native:native];
        }
        check(![client active:edit]&&!client.backgroundSave&&client.receipts==1&&[client.receipt[@"session"] isEqual:@"96101"]&&
              [client.receipt[@"ok"] isEqual:@(scenario==Delivery::Accepted)]&&!client.receipt[@"uncertain"],
              "deferred target received the wrong final acknowledgement");
        check(!client.documentSnapshots.count&&!client.ownerDocuments.count,"deferred target cached expired XML");
    }

    for(BOOL closed:{YES,NO}){
        auto pending=[ProbeEditState new];pending.sessionId=96100;pending.ownerIdentity=fixtureLiveOwner;
        pending.activation=++client.activation;pending.documentEpoch=client.documentEpoch;
        pending.ticket=@"held";pending.retainedOwnerOnly=YES;pending.rebindingDocument=YES;
        pending.activationBinding=@{@"identity":@"process:50",@"snapshot":@500,@"index":@3};
        pending.documentContext=client.testDocumentContext;client.edits[@96100]=pending;
        [client rebindDocument:pending];
        check(client.heldReply!=nil,"missing held rebind response");
        if(closed)EquationLabDocumentContextDidCloseIdentity(50);else pending.ticket=@"replacement";
        client.heldReply(@{@"ok":@YES},nil);client.heldReply=nil;
        check(pending.retainedOwnerOnly&&!pending.bindingContext,"closed document or different ticket accepted late rebind");
        [client cleanup:96100];
    }
    client.holdRebind=NO;

    // 2. Saved docx-base64 rejected with 400 triggers anchored live-XML retry once without cancelling session.
    client.rebindBodies=[NSMutableArray array];
    fixtureLiveOwner=502;
    ProbeEditState* st2=[ProbeEditState new];
    st2.sessionId=96002;st2.ownerIdentity=502;st2.openNative=native;st2.openDigest=nativeDigest(native);
    st2.activation=++client.activation;st2.expires=[NSDate dateWithTimeIntervalSinceNow:60];
    st2.retainedActivationBinding=@{@"identity":@"process:51",@"snapshot":@599,@"index":@1};
    st2.retainedOwnerOnly=YES;st2.ticket=[@"b" stringByPaddingToLength:64 withString:@"b" startingAtIndex:0];
    client.edits[@96002]=st2;
    [client startDocumentRebind:st2];
    token=MathTypeBridgeTakeDocumentCaptureRequest();
    client.failNextRebind=YES;client.failNextRebindHttpCode=400;
    client.testDocumentContext=@{@"identity":@"process:51",@"snapshot":@600,@"index":@1,@"encoding":@"docx-base64",@"captureToken":@(token),@"name":@"unsaved.docx",@"ooxml":@"UEs="};
    EquationLabDocumentContextDidCapture();
    check(MathTypeBridgeFinishDocumentCaptureRequest()==0,"saved-package rebind submit failed");
    check(st2.retainedOwnerOnly&&st2.retryingLiveCapture&&st2.awaitingDocument,"400 on saved docx-base64 rebind did not arm live-XML retry");
    token=MathTypeBridgeTakeDocumentCaptureRequest();
    check(token>0&&MathTypeBridgeDocumentCaptureRequiresLiveXML()==1&&MathTypeBridgeDocumentCaptureIdentity()==51&&MathTypeBridgeDocumentCaptureSnapshot()==600&&MathTypeBridgeDocumentCaptureIndex()==2,"live-XML rebind retry did not retain exact anchor or set RequiresLiveXML");
    client.testDocumentContext=@{@"identity":@"process:51",@"snapshot":@601,@"index":@1,@"captureToken":@(token),@"name":@"unsaved.docx",@"ooxml":@"<live-xml/>"};
    EquationLabDocumentContextDidCapture();
    check(MathTypeBridgeFinishDocumentCaptureRequest()==0,"live-XML rebind retry did not succeed");
    check(!st2.retainedOwnerOnly&&[st2.bindingContext[@"snapshot"] isEqual:@601],"live-XML rebind retry did not upgrade session");
    [client cleanup:96002];

    // 3. Rebind failure/timeout preserves active single-equation session and keeps lastCaptureState == CaptureReady (no VBA MsgBox).
    client.rebindBodies=[NSMutableArray array];
    fixtureLiveOwner=503;
    ProbeEditState* st3=[ProbeEditState new];
    st3.sessionId=96003;st3.ownerIdentity=503;st3.openNative=native;st3.openDigest=nativeDigest(native);
    st3.activation=++client.activation;st3.expires=[NSDate dateWithTimeIntervalSinceNow:60];
    st3.retainedActivationBinding=@{@"identity":@"process:52",@"snapshot":@700,@"index":@0};
    st3.retainedOwnerOnly=YES;st3.ticket=[@"c" stringByPaddingToLength:64 withString:@"c" startingAtIndex:0];
    client.edits[@96003]=st3;
    [client startDocumentRebind:st3];
    st3.documentDeadline=[NSDate dateWithTimeIntervalSinceNow:-1];
    check([client takeCaptureRequest]==0,"expired rebind request should not be claimed");
    check([client active:st3]&&st3.retainedOwnerOnly&&!st3.rebindingDocument&&lastCaptureState==CaptureReady,"rebind timeout cancelled active session or raised modal capture state");
    check(client.rebindBodies.count==1&&[client.rebindBodies[0][@"failed"] boolValue],"rebind timeout did not notify service");
    [client cleanup:96003];

    // 4. Fix #3: Missing anchor is refused immediately without issuing an unbound capture (prevents ActiveDocument blind-bind).
    client.rebindBodies=[NSMutableArray array];
    fixtureLiveOwner=504;
    ProbeEditState* st4=[ProbeEditState new];
    st4.sessionId=96004;st4.ownerIdentity=504;st4.openNative=native;st4.openDigest=nativeDigest(native);
    st4.activation=++client.activation;st4.expires=[NSDate dateWithTimeIntervalSinceNow:60];
    st4.retainedOwnerOnly=YES;st4.ticket=[@"d" stringByPaddingToLength:64 withString:@"d" startingAtIndex:0];
    client.edits[@96004]=st4;
    [client startDocumentRebind:st4];
    check(!st4.rebindingDocument&&client.captureRequest==nil,"unanchored rebind must not start an unbound capture");
    check([client active:st4]&&st4.retainedOwnerOnly,"unanchored rebind refusal must keep single-equation session alive");
    check(client.rebindBodies.count==1&&[client.rebindBodies[0][@"failed"] boolValue]&&[client.rebindBodies[0][@"reason"] isEqual:@"missing-anchor"],"unanchored rebind did not report missing-anchor");
    [client cleanup:96004];

    // 5. Fix #3: Foreign Document B with identical equation bytes is rejected on all retries and NEVER clears the original anchor.
    client.rebindBodies=[NSMutableArray array];
    fixtureLiveOwner=505;
    ProbeEditState* st5=[ProbeEditState new];
    st5.sessionId=96005;st5.ownerIdentity=505;st5.openNative=native;st5.openDigest=nativeDigest(native);
    st5.activation=++client.activation;st5.expires=[NSDate dateWithTimeIntervalSinceNow:60];
    st5.retainedActivationBinding=@{@"identity":@"process:55",@"snapshot":@800,@"index":@2};
    st5.retainedOwnerOnly=YES;st5.ticket=[@"e" stringByPaddingToLength:64 withString:@"e" startingAtIndex:0];
    client.edits[@96005]=st5;
    [client startDocumentRebind:st5];
    for(int attempt=0;attempt<3;++attempt){
        token=MathTypeBridgeTakeDocumentCaptureRequest();
        check(token>0&&MathTypeBridgeDocumentCaptureIdentity()==55&&MathTypeBridgeDocumentCaptureSnapshot()==800&&MathTypeBridgeDocumentCaptureIndex()==3,"rebind retry cleared or altered the original owner anchor");
        client.testDocumentContext=@{@"identity":@"process:99",@"snapshot":@(801+attempt),@"index":@2,@"captureToken":@(token),@"name":@"foreign-copy.docx",@"ooxml":@"<identical-native-in-doc-b/>"};
        EquationLabDocumentContextDidCapture();
        check(MathTypeBridgeFinishDocumentCaptureRequest()==-3,"foreign document B copy was erroneously accepted by rebind");
    }
    check([client active:st5]&&st5.retainedOwnerOnly&&!st5.rebindingDocument&&st5.retainedActivationBinding!=nil,"exhausted foreign mismatch must preserve single-equation session and retained anchor");
    check(client.rebindBodies.count==1&&[client.rebindBodies[0][@"failed"] boolValue],"foreign mismatch must never publish foreign document to service");
    [client cleanup:96005];

    // 6. Fix #3: Conflicting owner document binding aborts BEFORE publishing to /api/native-rebind.
    client.rebindBodies=[NSMutableArray array];
    fixtureLiveOwner=506;fixtureAllowBindDocument=NO;
    ProbeEditState* st6=[ProbeEditState new];
    st6.sessionId=96006;st6.ownerIdentity=506;st6.openNative=native;st6.openDigest=nativeDigest(native);
    st6.activation=++client.activation;st6.expires=[NSDate dateWithTimeIntervalSinceNow:60];
    st6.retainedActivationBinding=@{@"identity":@"process:56",@"snapshot":@900,@"index":@0};
    st6.retainedOwnerOnly=YES;st6.ticket=[@"f" stringByPaddingToLength:64 withString:@"f" startingAtIndex:0];
    client.edits[@96006]=st6;
    [client startDocumentRebind:st6];
    check(!st6.rebindingDocument&&client.captureRequest==nil,"conflicting owner document identity must abort before capture");
    check(client.rebindBodies.count==1&&[client.rebindBodies[0][@"failed"] boolValue]&&[client.rebindBodies[0][@"reason"] isEqual:@"mismatch"],"conflicting owner did not report mismatch");
    fixtureAllowBindDocument=YES;
    [client cleanup:96006];

    // A first fallback has no cached owner binding. Close may precede rebind,
    // race the host's claim, or leave only the capture's copy of the anchor.
    fixtureLiveOwner=507;
    enum class CloseAt { BeforeClaim, RequestOnly, BeforeRebind };
    for(auto stage:{CloseAt::BeforeClaim,CloseAt::RequestOnly,CloseAt::BeforeRebind}){
        auto edit=[ProbeEditState new];edit.sessionId=96007;edit.ownerIdentity=fixtureLiveOwner;
        edit.activation=++client.activation;edit.openDigest=nativeDigest(native);
        edit.retainedOwnerOnly=YES;edit.ticket=@"fallback";
        edit.retainedActivationBinding=@{@"identity":@"process:57",@"snapshot":@901,@"index":@0};
        client.edits[@96007]=edit;
        check(!client.ownerCaptureBindings[@507],"unexpected cached owner before first rebind");
        if(stage!=CloseAt::BeforeRebind){
            [client startDocumentRebind:edit];
            const auto pendingToken=client.captureRequest.token;
            check(pendingToken>0&&!client.captureRequest.claimed&&[client.captureRequest.binding[@"identity"] isEqual:@"process:57"],
                  "first fallback did not queue an anchored capture");
            if(stage==CloseAt::RequestOnly){edit.activationBinding=nil;edit.retainedActivationBinding=nil;}
            EquationLabDocumentContextDidCloseIdentity(58);
            check(client.captureRequest.token==pendingToken,"closing another document revoked the pending capture");
        }
        EquationLabDocumentContextDidCloseIdentity(57);
        check(MathTypeBridgeTakeDocumentCaptureRequest()==0&&!client.captureRequest,"closed fallback capture could still be claimed");
        check([client active:edit]&&!edit.awaitingDocument&&!edit.captureRequested&&!edit.rebindingDocument&&
              !edit.activationBinding&&!edit.retainedActivationBinding&&lastCaptureState!=CapturePending,
              "document close lost the fallback draft or left a pending capture or stale anchor");
        [client startDocumentRebind:edit];
        check(!client.captureRequest&&!edit.rebindingDocument,"closed anchor reissued a capture on retry");
        [client cleanup:edit.sessionId];
    }

    client.testDocumentContext=nil;fixtureLiveOwner=0;transport=saved;
}
}
int main(){@autoreleasepool{
    try {
        NSArray<NSString*>* urls=@[@"equationlab://wake",[@"equationlab://word-edit/" stringByAppendingString:[@"a" stringByPaddingToLength:64 withString:@"a" startingAtIndex:0]]];
        for(NSString* url in urls){runCase(url,YES,NO,NO);runCase(url,NO,NO,NO);runCase(url,YES,YES,NO);runCase(url,YES,NO,YES);}
        runRunningCase(urls[1],NO);runRunningCase(urls[1],YES);
        runCooperativeActivationCases();
        runTicketToolCases();
        runDeferredReopenToolHandoffCases();
        runTicketLaunchRetryCases();
        ServiceBodyTestTransport* serviceClient=[ServiceBodyTestTransport new];
        ProbeEditState* serviceState=[ProbeEditState new];serviceState.sessionId=9001;serviceState.openNative=[NSData data];
        serviceState.documentContext=@{@"captureToken":@123,@"identity":@"process:1",@"snapshot":@124,@"index":@0,@"name":@"test.docx",@"ooxml":@"<document/>"};
        serviceClient.edits[@9001]=serviceState;[serviceClient openState:serviceState];
        NSDictionary* submittedDocument=serviceClient.submittedBody[@"document"];
        check(submittedDocument.count==5&&!submittedDocument[@"captureToken"]&&[submittedDocument[@"identity"] isEqual:@"process:1"]&&[submittedDocument[@"snapshot"] isEqual:@124],"internal ELCTX4 token leaked into the service's strict public document schema");
        check([serviceState.documentContext[@"captureToken"] isEqual:@123],"service serialization mutated the verified host context");
        ProbeEditorTransport* previousTransport=transport;NumberingReceiptTestTransport* receiptClient=[NumberingReceiptTestTransport new];transport=receiptClient;
        check(MathTypeBridgeRegisterNumberingSupport()==0&&receiptClient.numberingSupportRegistered,"matching Word template could not register numbering capability");
        check(MathTypeBridgeRegisterNumberingContextSupport()==0&&receiptClient.numberingContextSupportRegistered,"matching Word template could not register chapter context capability");
        check(MathTypeBridgeRegisterNumberingExistingSupport()==0&&receiptClient.numberingExistingSupportRegistered,"matching Word template could not register existing-number capability");
        ProbeBackgroundSave* numberSave=[ProbeBackgroundSave new];numberSave.claimed=YES;numberSave.nativeApplied=YES;numberSave.ticket=@"ticket";numberSave.session=@"1";numberSave.numbering=@{@"format":@"(#C1.#E1)",@"side":@"left"};receiptClient.backgroundSave=numberSave;
        check(MathTypeBridgeBackgroundNumberingSide()==1,"verified numbering side lost");NSMutableString* format=[NSMutableString string];std::int32_t character=0;
        check(MathTypeBridgeBackgroundNumberingChapter()==0&&MathTypeBridgeBackgroundNumberingExpectedChapter()==-1,"legacy format save acquired a chapter mutation");
        check(MathTypeBridgeBackgroundNumberingExistingRevision()==-1,"legacy format save acquired an existing revision guard");
        numberSave.numbering=@{@"format":@"(#C1.#E1)",@"side":@"left",@"existingRevision":@0};
        check(MathTypeBridgeBackgroundNumberingExistingRevision()==0,"revision zero was not passed to the Word host");
        numberSave.claimed=NO;
        check(MathTypeBridgeBackgroundNumberingExistingRevision()==-1,"unclaimed save leaked its numbering revision");
        numberSave.claimed=YES;
        numberSave.numbering=@{@"format":@"(#C1.#E1)",@"side":@"left",@"context":@{@"chapter":@4,@"section":@2,@"expectedChapter":@3,@"expectedSection":@1}};
        check(MathTypeBridgeBackgroundNumberingChapter()==4&&MathTypeBridgeBackgroundNumberingSection()==2&&MathTypeBridgeBackgroundNumberingExpectedChapter()==3&&MathTypeBridgeBackgroundNumberingExpectedSection()==1,"target-bound chapter context was lost before VBA delivery");
        while((character=MathTypeBridgeBackgroundNumberingNext())>0)[format appendFormat:@"%C",static_cast<unichar>(character-1)];
        check([format isEqual:@"(#C1.#E1)"]&&MathTypeBridgeFinishBackgroundNumbering()==0&&[receiptClient.receipt[@"ok"] boolValue]&&!receiptClient.backgroundSave,"numbering completion did not acknowledge exactly once");
        check(!receiptClient.receipt[@"numberingLocal"],"ordinary numbering acknowledged a document-wide edit as local");
        numberSave.numbering=@{@"format":@"(#E1)",@"side":@"right"};receiptClient.backgroundSave=numberSave;
        check(MathTypeBridgeFinishBackgroundNumberingDisplayOnly()==0&&[receiptClient.receipt[@"numberingLocal"] boolValue]&&!receiptClient.backgroundSave,"display-only numbering lost its local acknowledgement");
        receiptClient.receipt=nil;numberSave=[ProbeBackgroundSave new];numberSave.claimed=YES;numberSave.nativeApplied=YES;numberSave.ticket=@"ticket";numberSave.session=@"1";numberSave.numbering=@{@"format":@"(#E1)",@"side":@"right"};receiptClient.backgroundSave=numberSave;
        check(MathTypeBridgeFailBackgroundSave()==0&&[receiptClient.receipt[@"uncertain"] boolValue]&&![receiptClient.receipt[@"ok"] boolValue]&&!receiptClient.backgroundSave,"post-save numbering failure was incorrectly reported as a retryable failure");transport=previousTransport;
        runCaptureWatchCases();
        runDocumentCacheCases();
        runCaptureRequestCases();
        runPreCapturedActivationCases();
        runSavedCaptureRetryCases();
        runRetainedOwnerCases();
        runSelectionSnapshotCases();
        runEncodingCases();const auto idlePeriod=runPollCases();runCommitOutcomeAndReopenReceiptCases();
        runWordRebindRecoveryCases();runCaptureDeadlineCase();
        EnrichmentTestTransport* enrichment=[EnrichmentTestTransport new];ProbeEditState* partial=[ProbeEditState new];
        partial.sessionId=99001;partial.ownerIdentity=77;partial.openDigest=@"native-sha";partial.ticket=[@"d" stringByPaddingToLength:64 withString:@"d" startingAtIndex:0];
        partial.documentContext=@{@"scope":@"selection",@"count":@112,@"index":@25,@"identity":@"live:42",@"snapshot":@900,@"ooxml":@"fragment"};
        partial.documentEpoch=enrichment.documentEpoch;partial.editGeneration=enrichment.cacheGeneration;enrichment.edits[@99001]=partial;
        [enrichment rememberDocument:partial];check(enrichment.ownerCaptureBindings.count==1&&enrichment.documentSnapshots.count==0,"partial owner was cached as a complete document");
        partial.bindingContext=partial.documentContext;partial.enrichingDocument=YES;partial.awaitingDocument=YES;
        [enrichment captureFailed:partial];check([enrichment active:partial]&&!partial.awaitingDocument&&[enrichment.enrichmentBody[@"failed"] boolValue],"list failure cancelled the live owner instead of reporting metadata failure");
        partial.enrichingDocument=YES;partial.documentContext=@{@"count":@112,@"index":@25,@"identity":@"live:42",@"snapshot":@901,@"captureToken":@902,@"ooxml":@"full"};
        fixtureLiveOwner=partial.ownerIdentity;
        [enrichment enrichDocument:partial];check([enrichment active:partial]&&!partial.enrichingDocument&&[partial.bindingContext[@"snapshot"] isEqual:@901]&&!enrichment.enrichmentBody[@"document"][@"captureToken"],"full list changed owner or lost the fresh snapshot binding");
        std::cout<<"{\"fresh_editing_confirms_activation\":true,\"verification_scoped_to_activation\":true,\"complete_before_forward_single_ack\":true,";
        std::cout<<"\"document_close_revokes_unclaimed_capture\":true,\"closed_anchor_cannot_retry\":true,";
        std::cout<<"\"early_target_501_ack\":true,\"early_target_close_rejected\":true,\"idle_65ms_period_ms\":"<<idlePeriod<<",\"rebind_clear_target_501_ack\":true,\"enrichment_survives_3s\":true,\"on_demand_capture_cases\":16,\"timeout_owner_fallback_state_cases\":4,\"capture_written_owner_anchor_invalidated\":true,\"capture_request_latest_and_deduplicated\":true,\"capture_request_live_anchor_and_native_sha_guard\":true,\"capture_request_document_clear_close_release\":true,\"capture_request_no_xml_in_tiny_binding\":true,\"capture_request_rejects_old_or_foreign_snapshot\":true,\"capture_request_no_saveobject_reentry\":true,\"capture_request_failure_retryable\":true,\"capture_request_rebinds_fresh_index\":true,\"one_shot_activation_hint_consumed_at_DoVerb\":true,\"precaptured_ELCTX4_consumed_at_DoVerb\":true,\"service_rejection_does_not_fallback_to_post_DoVerb_capture\":true,\"ordinary_selection_clear_preserves_activation_anchor\":true,\"document_clear_close_clear_activation_anchor\":true,\"foreign_identical_formula_rejected\":true,\"fresh_ELCTX4_exact_target_after_selection_loss\":true,";
        std::cout<<"\"cases\":16,\"cooperative_focus_yield_cases\":6,\"deferred_same_owner_reopen_preserves_tool_intent\":true,\"deferred_tool_intent_rejects_other_document\":true,\"ticket_launch_retry_recovers\":true,\"ticket_launch_retry_exhausts_cleanly\":true,\"ticket_launch_retry_stops_after_cancel_or_new_activation\":true,\"wake_and_inactive_host_do_not_yield\":true,\"stable_bundle_id\":\"app.equationlab.mac\",\"running_copy_preferred\":true,\"wake_and_edit_use_explicit_application\":true,\"foreground_deferred_until_app_accepts_ticket\":true,\"missing_app_is_launch_failure\":true,\"open_error_is_launch_failure\":true,\"missing_running_app_is_launch_failure\":true,\"default_handler_never_used\":true,\"document_request_url_cases\":3,\"document_cache_shared_snapshot\":true,\"document_cache_owner_limit\":32,\"document_cache_snapshot_limit\":4,\"document_cache_byte_limit\":33554432,\"document_cache_clear_and_close_release_xml\":true,\"document_cache_sha_guard\":true,\"elctx3_survives_ttl_once\":true,\"elctx3_requires_live_capture_timestamp\":true,\"selection_clear_preserves_owned_cache\":true,\"elctx2_ttl_unchanged\":true,\"late_exact_capture_beats_queued_deadline\":true,\"timeout_retirement_not_resurrected\":true,\"stale_legacy_capture_still_expires\":true,\"real_workspace_or_gui_used\":false}\n";
        return 0;
    }catch(const std::exception& error){std::cerr<<error.what()<<'\n';return 1;}
}}
