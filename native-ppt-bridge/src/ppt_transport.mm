#include "ppt_bridge.hpp"
#import <AppKit/AppKit.h>
#import <Foundation/Foundation.h>
#include <CommonCrypto/CommonDigest.h>
#include <atomic>
#include <cerrno>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fcntl.h>
#include <memory>
#include <os/log.h>
#include <pwd.h>
#include <string>
#include <sys/stat.h>
#include <unistd.h>

using namespace bridge_probe;
using ppt_bridge::Bytes;
using ppt_bridge::PendingInsertPayload;

namespace {
constexpr NSUInteger MaxBlob = 16 * 1024 * 1024;
constexpr NSUInteger MaxResponse = 46 * 1024 * 1024;
constexpr std::uint64_t MaxSnapshotBytes = 64ULL * 1024ULL * 1024ULL;
constexpr NSTimeInterval PollInterval = 0.15;
constexpr NSTimeInterval SessionTTL = 20.0 * 60.0;
constexpr NSUInteger MaxWakeRetries = 8;
constexpr NSTimeInterval WakeRetryDelay = 1.2;
constexpr HResult Conflict = static_cast<HResult>(0x800401fbu);

std::string baseURL = "http://127.0.0.1:37952";
std::string receiptDirectoryOverride;
std::string ownBinaryPath;
std::string ownHelperVersion = "0.1.1";
std::uint64_t nextPumpGeneration = 0;
void (*testLaunchHook)(const char*) = nullptr;
void (*testPumpHook)(const char*) = nullptr;

os_log_t pptLogger() {
    static os_log_t logger = os_log_create("app.equationlab.mac", "PowerPointBridge");
    return logger;
}

std::uint64_t nextInsertSessionId() {
    std::uint64_t value = 0;
    arc4random_buf(&value, sizeof(value));
    return (value & 0x7fffffffffffffffull) | 1;
}

bool validNativeData(NSData* data) {
    if (!data || data.length < 29 || data.length > MaxBlob) return false;
    auto* b = static_cast<const std::uint8_t*>(data.bytes);
    const auto size = static_cast<std::uint32_t>(b[8]) |
                      (static_cast<std::uint32_t>(b[9]) << 8) |
                      (static_cast<std::uint32_t>(b[10]) << 16) |
                      (static_cast<std::uint32_t>(b[11]) << 24);
    return b[0] == 28 && b[1] == 0 && size == data.length - 28;
}

bool validSinglePagePdf(NSData* data) {
    if (!data || data.length < 16 || data.length > MaxBlob) return false;
    if (std::memcmp(data.bytes, "%PDF-", 5) != 0) return false;
    CGDataProviderRef provider = CGDataProviderCreateWithCFData((__bridge CFDataRef)data);
    if (!provider) return false;
    CGPDFDocumentRef doc = CGPDFDocumentCreateWithProvider(provider);
    CGDataProviderRelease(provider);
    if (!doc) return false;
    const size_t pages = CGPDFDocumentGetNumberOfPages(doc);
    CGPDFDocumentRelease(doc);
    return pages == 1;
}

bool connectionRefused(NSError* error, unsigned depth = 0) {
    if (!error || depth > 4) return false;
    if ([error.domain isEqualToString:NSPOSIXErrorDomain] && error.code == ECONNREFUSED) return true;
    NSNumber* code = error.userInfo[@"_kCFStreamErrorCodeKey"];
    NSNumber* domain = error.userInfo[@"_kCFStreamErrorDomainKey"];
    if ([code isKindOfClass:NSNumber.class] && [domain isKindOfClass:NSNumber.class] &&
        code.intValue == ECONNREFUSED && domain.intValue == 1) return true;
    id underlying = error.userInfo[NSUnderlyingErrorKey];
    return [underlying isKindOfClass:NSError.class] && connectionRefused(underlying, depth + 1);
}

bool hostHasMarkedText() {
    if (!NSApp || !NSApp.isActive) return false;
    id client = NSTextInputContext.currentInputContext.client;
    if ([client respondsToSelector:@selector(hasMarkedText)] && [(id<NSTextInputClient>)client hasMarkedText]) return true;
    id responder = NSApp.keyWindow.firstResponder;
    if ([responder respondsToSelector:@selector(hasMarkedText)] && [(id<NSTextInputClient>)responder hasMarkedText]) return true;
    return false;
}

void launchEquationLabURL(NSURL* url, void (^completion)(NSError*)) {
    if (!url) {
        if (completion) completion([NSError errorWithDomain:@"PptTransport" code:3 userInfo:nil]);
        return;
    }
    if (testLaunchHook) {
        testLaunchHook(url.absoluteString.UTF8String);
        if (completion) completion(nil);
        return;
    }
    NSWorkspace* workspace = NSWorkspace.sharedWorkspace;
    NSArray<NSRunningApplication*>* running = [NSRunningApplication runningApplicationsWithBundleIdentifier:@"app.equationlab.mac"];
    NSURL* appURL = nil;
    for (NSRunningApplication* app in running.reverseObjectEnumerator) {
        if (!app.terminated && app.bundleURL) { appURL = app.bundleURL; break; }
    }
    if (!appURL) appURL = [workspace URLForApplicationWithBundleIdentifier:@"app.equationlab.mac"];
    if (!appURL) {
        if (completion) completion([NSError errorWithDomain:@"PptTransport" code:3 userInfo:nil]);
        return;
    }
    NSWorkspaceOpenConfiguration* config = [NSWorkspaceOpenConfiguration configuration];
    config.activates = NO;
    if (NSApp.isActive && [url.scheme isEqualToString:@"equationlab"] &&
        ([url.host isEqualToString:@"word-edit"] || [url.host isEqualToString:@"word-tool"])) {
        [NSApp yieldActivationToApplicationWithBundleIdentifier:@"app.equationlab.mac"];
    }
    [workspace openURLs:@[url] withApplicationAtURL:appURL configuration:config completionHandler:^(NSRunningApplication* app, NSError* error) {
        NSError* reported = error ?: (!app ? [NSError errorWithDomain:@"PptTransport" code:3 userInfo:nil] : nil);
        if (reported) os_log_error(pptLogger(), "ppt_launch failed domain=%{public}@ code=%ld", reported.domain, (long)reported.code);
        if (completion) completion(reported);
    }];
}

OSStatus sendPowerPointMacro(NSString* macro) {
    if (testPumpHook) {
        testPumpHook(macro.UTF8String);
        return noErr;
    }
    NSAppleEventDescriptor* event = [NSAppleEventDescriptor appleEventWithEventClass:'sPPT'
                                                                             eventID:'rVbM'
                                                                    targetDescriptor:[NSAppleEventDescriptor descriptorWithProcessIdentifier:getpid()]
                                                                            returnID:kAutoGenerateReturnID
                                                                       transactionID:kAnyTransactionID];
    [event setParamDescriptor:[NSAppleEventDescriptor descriptorWithString:macro] forKeyword:'Str#'];
    [event setParamDescriptor:[NSAppleEventDescriptor listDescriptor] forKeyword:'tpAE'];
    NSError* error = nil;
    [event sendEventWithOptions:NSAppleEventSendNoReply | NSAppleEventSendNeverInteract timeout:1 error:&error];
    return error ? static_cast<OSStatus>(error.code) : noErr;
}

std::string groupContainerDirectory() {
    if (!receiptDirectoryOverride.empty()) return receiptDirectoryOverride;
    char buffer[16384];
    passwd record{};
    passwd* user = nullptr;
    if (getpwuid_r(getuid(), &record, buffer, sizeof(buffer), &user) != 0 ||
        !user || !user->pw_dir || user->pw_dir[0] != '/') return {};
    return std::string(user->pw_dir) + "/Library/Group Containers/UBF8T346G9.Office/EquationLabPpt";
}

std::string sha256Bytes(const std::uint8_t* bytes, std::size_t size) {
    if (!bytes || size == 0) return {};
    unsigned char digest[CC_SHA256_DIGEST_LENGTH];
    CC_SHA256(bytes, static_cast<CC_LONG>(size), digest);
    static constexpr char hex[] = "0123456789abcdef";
    std::string out;
    out.reserve(64);
    for (unsigned char b : digest) {
        out.push_back(hex[b >> 4]);
        out.push_back(hex[b & 0xf]);
    }
    return out;
}

std::string sha256File(const std::string& path) {
    if (path.empty()) return {};
    int fd = open(path.c_str(), O_RDONLY | O_CLOEXEC);
    if (fd < 0) return {};
    CC_SHA256_CTX ctx{};
    CC_SHA256_Init(&ctx);
    unsigned char buf[16384];
    ssize_t n = 0;
    while ((n = read(fd, buf, sizeof(buf))) > 0) {
        CC_SHA256_Update(&ctx, buf, static_cast<CC_LONG>(n));
    }
    close(fd);
    if (n < 0) return {};
    unsigned char digest[CC_SHA256_DIGEST_LENGTH];
    CC_SHA256_Final(digest, &ctx);
    static constexpr char hex[] = "0123456789abcdef";
    std::string out;
    out.reserve(64);
    for (unsigned char b : digest) {
        out.push_back(hex[b >> 4]);
        out.push_back(hex[b & 0xf]);
    }
    return out;
}

} // namespace

typedef void (^ELPptReply)(NSDictionary*, NSError*);

@interface ELPptJsonRequest : NSObject <NSURLSessionDataDelegate>
@property(nonatomic, strong) NSURLSessionDataTask* task;
@property(nonatomic, strong) NSMutableData* response;
@property(nonatomic, copy) ELPptReply completion;
@property(nonatomic) BOOL statusValid;
@property(nonatomic) NSInteger statusCode;
@property(nonatomic) BOOL cancelled;
@property(nonatomic) BOOL longPoll;
- (instancetype)initWithPath:(NSString*)path body:(NSDictionary*)body completion:(ELPptReply)completion;
- (instancetype)initWithPath:(NSString*)path body:(NSDictionary*)body longPoll:(BOOL)longPoll completion:(ELPptReply)completion;
- (instancetype)initWithPath:(NSString*)path jsonBody:(NSData*)jsonBody longPoll:(BOOL)longPoll completion:(ELPptReply)completion;
- (void)cancel;
@end

@interface ELPptHttpClient : NSObject <NSURLSessionDataDelegate>
@property(nonatomic, strong) NSURLSession* session;
@property(nonatomic, strong) NSURLSession* longPollSession;
@property(nonatomic, strong) NSMutableDictionary<NSNumber*, ELPptJsonRequest*>* requests;
@property(nonatomic, strong) NSMutableDictionary<NSNumber*, ELPptJsonRequest*>* longPollRequests;
+ (instancetype)shared;
@end

@implementation ELPptHttpClient
+ (instancetype)shared {
    static ELPptHttpClient* client = nil;
    static dispatch_once_t onceToken;
    dispatch_once(&onceToken, ^{ client = [ELPptHttpClient new]; });
    return client;
}
- (instancetype)init {
    if ((self = [super init])) {
        _requests = [NSMutableDictionary dictionary];
        _longPollRequests = [NSMutableDictionary dictionary];
        NSURLSessionConfiguration* config = NSURLSessionConfiguration.ephemeralSessionConfiguration;
        config.URLCache = nil;
        config.HTTPCookieStorage = nil;
        config.URLCredentialStorage = nil;
        config.requestCachePolicy = NSURLRequestReloadIgnoringLocalCacheData;
        config.timeoutIntervalForRequest = 10;
        config.timeoutIntervalForResource = 15;
        _session = [NSURLSession sessionWithConfiguration:config delegate:self delegateQueue:NSOperationQueue.mainQueue];

        NSURLSessionConfiguration* pollConfig = NSURLSessionConfiguration.ephemeralSessionConfiguration;
        pollConfig.URLCache = nil;
        pollConfig.HTTPCookieStorage = nil;
        pollConfig.URLCredentialStorage = nil;
        pollConfig.requestCachePolicy = NSURLRequestReloadIgnoringLocalCacheData;
        pollConfig.timeoutIntervalForRequest = 30;
        pollConfig.timeoutIntervalForResource = 35;
        _longPollSession = [NSURLSession sessionWithConfiguration:pollConfig delegate:self delegateQueue:NSOperationQueue.mainQueue];
    }
    return self;
}
- (NSMutableDictionary<NSNumber*, ELPptJsonRequest*>*)tableForSession:(NSURLSession*)session {
    return session == self.longPollSession ? self.longPollRequests : self.requests;
}
- (void)URLSession:(NSURLSession*)session task:(NSURLSessionTask*)task
willPerformHTTPRedirection:(NSHTTPURLResponse*)response
        newRequest:(NSURLRequest*)request
 completionHandler:(void (^)(NSURLRequest*))completionHandler {
    (void)session; (void)task; (void)response; (void)request;
    completionHandler(nil);
}
- (void)URLSession:(NSURLSession*)session dataTask:(NSURLSessionDataTask*)task
didReceiveResponse:(NSURLResponse*)response
 completionHandler:(void (^)(NSURLSessionResponseDisposition))completionHandler {
    ELPptJsonRequest* req = [self tableForSession:session][@(task.taskIdentifier)];
    if (req) [req URLSession:session dataTask:task didReceiveResponse:response completionHandler:completionHandler];
    else completionHandler(NSURLSessionResponseCancel);
}
- (void)URLSession:(NSURLSession*)session dataTask:(NSURLSessionDataTask*)task didReceiveData:(NSData*)data {
    [[self tableForSession:session][@(task.taskIdentifier)] URLSession:session dataTask:task didReceiveData:data];
}
- (void)URLSession:(NSURLSession*)session task:(NSURLSessionTask*)task didCompleteWithError:(NSError*)error {
    NSMutableDictionary* table = [self tableForSession:session];
    ELPptJsonRequest* req = table[@(task.taskIdentifier)];
    [table removeObjectForKey:@(task.taskIdentifier)];
    [req URLSession:session task:task didCompleteWithError:error];
}
@end

@implementation ELPptJsonRequest
- (instancetype)initWithPath:(NSString*)path body:(NSDictionary*)body completion:(ELPptReply)completion {
    return [self initWithPath:path body:body longPoll:NO completion:completion];
}
- (instancetype)initWithPath:(NSString*)path body:(NSDictionary*)body longPoll:(BOOL)longPoll completion:(ELPptReply)completion {
    NSData* jsonBody = [NSJSONSerialization dataWithJSONObject:body options:0 error:nil];
    return [self initWithPath:path jsonBody:jsonBody longPoll:longPoll completion:completion];
}
- (instancetype)initWithPath:(NSString*)path jsonBody:(NSData*)jsonBody longPoll:(BOOL)longPoll completion:(ELPptReply)completion {
    if ((self = [super init])) {
        _response = [NSMutableData data];
        _completion = [completion copy];
        _longPoll = longPoll;
        NSString* urlString = [[NSString stringWithUTF8String:baseURL.c_str()] stringByAppendingString:path];
        NSMutableURLRequest* req = [NSMutableURLRequest requestWithURL:[NSURL URLWithString:urlString]];
        req.HTTPMethod = @"POST";
        [req setValue:@"application/json" forHTTPHeaderField:@"Content-Type"];
        req.HTTPBody = jsonBody;
        ELPptHttpClient* client = [ELPptHttpClient shared];
        NSURLSession* targetSession = longPoll ? client.longPollSession : client.session;
        NSMutableDictionary* table = longPoll ? client.longPollRequests : client.requests;
        _task = [targetSession dataTaskWithRequest:req];
        table[@(_task.taskIdentifier)] = self;
        [_task resume];
    }
    return self;
}
- (void)cancel {
    self.cancelled = YES;
    self.completion = nil;
    [self.task cancel];
    if (self.task) {
        ELPptHttpClient* client = [ELPptHttpClient shared];
        NSMutableDictionary* table = self.longPoll ? client.longPollRequests : client.requests;
        [table removeObjectForKey:@(self.task.taskIdentifier)];
    }
    self.response = nil;
    self.task = nil;
}
- (void)URLSession:(NSURLSession*)session dataTask:(NSURLSessionDataTask*)task
didReceiveResponse:(NSURLResponse*)response
 completionHandler:(void (^)(NSURLSessionResponseDisposition))completionHandler {
    (void)session; (void)task;
    self.statusCode = [response isKindOfClass:NSHTTPURLResponse.class] ? ((NSHTTPURLResponse*)response).statusCode : 0;
    self.statusValid = self.statusCode == 200;
    if (response.expectedContentLength > static_cast<long long>(MaxResponse)) self.statusValid = NO;
    completionHandler(self.statusValid ? NSURLSessionResponseAllow : NSURLSessionResponseCancel);
}
- (void)URLSession:(NSURLSession*)session dataTask:(NSURLSessionDataTask*)task didReceiveData:(NSData*)data {
    (void)session; (void)task;
    if (data.length > MaxResponse || self.response.length > MaxResponse - data.length) {
        self.statusValid = NO;
        [self.task cancel];
        return;
    }
    [self.response appendData:data];
}
- (void)URLSession:(NSURLSession*)session task:(NSURLSessionTask*)task didCompleteWithError:(NSError*)error {
    (void)session; (void)task;
    ELPptReply callback = self.completion;
    self.completion = nil;
    NSDictionary* json = nil;
    if (!error && self.statusValid) {
        id parsed = [NSJSONSerialization JSONObjectWithData:self.response options:0 error:&error];
        if ([parsed isKindOfClass:NSDictionary.class]) json = parsed;
    }
    if (self.statusCode >= 400) error = [NSError errorWithDomain:@"PptTransportHTTP" code:self.statusCode userInfo:nil];
    if (!json && !error) error = [NSError errorWithDomain:@"PptTransport" code:2 userInfo:nil];
    self.response = nil;
    self.task = nil;
    if (callback && !self.cancelled) callback(json, error);
}
@end

@interface ELPptSessionController : NSObject
@property(nonatomic) BOOL isInsert;
@property(nonatomic) std::uint64_t sessionId;
@property(nonatomic, strong) NSString* ticket;
@property(nonatomic, strong) NSString* launchURL;
@property(nonatomic, strong) NSData* initialNative;
@property(nonatomic, strong) NSString* documentIdentity;
@property(nonatomic, strong) NSString* instanceToken;
@property(nonatomic, strong) NSString* documentName;
@property(nonatomic, strong) NSString* activationRequestId;
@property(nonatomic, strong) NSString* activationMatch;
@property(nonatomic) std::int64_t slideId;
@property(nonatomic) std::int64_t slideIndex;
@property(nonatomic) std::int64_t shapeId;
@property(nonatomic) std::int32_t slideWidthPt100;
@property(nonatomic) std::int32_t slideHeightPt100;
@property(nonatomic, strong) ELPptJsonRequest* activeRequest;
@property(nonatomic, strong) NSDate* expiresAt;
@property(nonatomic) NSUInteger wakeRetries;
@property(nonatomic) NSUInteger pollFailures;
@property(nonatomic) BOOL legacyPoll;
@property(nonatomic) BOOL wokeApp;
@property(nonatomic) BOOL terminal;
@end

@implementation ELPptSessionController
@end

namespace {

ELPptSessionController* activeSession = nil;

struct PptInsertTarget {
    std::string identity;
    std::string instanceToken;
    std::string name;
    std::int64_t slideId = 0;
    std::int64_t slideIndex = 0;
    std::int32_t slideWidthPt100 = 0;
    std::int32_t slideHeightPt100 = 0;
};

struct ExpectedActivationCommand {
    bool active = false;
    std::string requestId;
    std::string identity;
    std::int64_t slideId = 0;
    std::int64_t slideIndex = 0;
    std::int64_t shapeId = 0;
    std::string expectedNativeSha256;
    CFAbsoluteTime expiresAt = 0;
};
ExpectedActivationCommand expectedActivationCmd;

struct InFlightActivationScope {
    bool active = false;
    std::string requestId;
    std::string actualIdentity;
    std::string actualInstanceToken;
    std::string actualName;
    std::int64_t actualSlideId = 0;
    std::int64_t actualSlideIndex = 0;
    std::int64_t actualShapeId = 0;
    bool fuzzyMatch = false;
    std::string expectedIdentity;
    std::int64_t expectedSlideId = 0;
    std::int64_t expectedShapeId = 0;
    std::string expectedNativeSha256;
    CFAbsoluteTime expiresAt = 0;
};
InFlightActivationScope inFlightActivation;

struct StagedInsert {
    bool active = false;
    bool consumed = false;
    std::uint64_t sessionId = 0;
    std::string ticket;
    PendingInsertPayload payload;
    PptInsertTarget target;
    bool pumpPending = false;
    std::uint64_t pumpGeneration = 0;
    unsigned pumpAttempts = 0;
};
StagedInsert stagedInsert;

bool ensureSecureDir(const std::string& dir);
bool writeAtomicFile(const std::string& target, const std::string& content);
std::string encodeAsciiEscaped(NSString* value);
NSString* decodeAsciiEscaped(NSString* raw);
NSDictionary* activeWorkspaceDocument();

bool validInstanceToken(const std::string& token) {
    if (token.empty() || token.size() > 128) return false;
    for (unsigned char c : token) {
        if (c < 0x21 || c > 0x7e) return false;
    }
    return true;
}

PptInsertTarget consumeInsertTargetFile() {
    PptInsertTarget target;
    const std::string dir = groupContainerDirectory();
    if (dir.empty()) return target;
    const std::string path = dir + "/insert-target.txt";
    NSString* text = [NSString stringWithContentsOfFile:[NSString stringWithUTF8String:path.c_str()]
                                               encoding:NSUTF8StringEncoding
                                                  error:nil];
    unlink(path.c_str());
    if (!text.length) return target;
    for (NSString* rawLine in [text componentsSeparatedByCharactersInSet:NSCharacterSet.newlineCharacterSet]) {
        if (!rawLine.length) continue;
        NSRange eq = [rawLine rangeOfString:@"="];
        if (eq.location == NSNotFound || eq.location == 0) continue;
        NSString* key = [rawLine substringToIndex:eq.location];
        NSString* valText = [rawLine substringFromIndex:eq.location + 1];
        if ([key isEqualToString:@"identity"]) {
            NSString* decoded = decodeAsciiEscaped(valText);
            if ([decoded hasPrefix:@"ppt:"] && decoded.UTF8String) target.identity = decoded.UTF8String;
        } else if ([key isEqualToString:@"instanceToken"]) {
            NSString* decoded = decodeAsciiEscaped(valText);
            if (decoded.length && decoded.UTF8String) {
                std::string tok = decoded.UTF8String;
                if (validInstanceToken(tok)) target.instanceToken = std::move(tok);
            }
        } else if ([key isEqualToString:@"name"]) {
            NSString* decoded = decodeAsciiEscaped(valText);
            if (decoded.length && decoded.UTF8String) target.name = decoded.UTF8String;
        } else if ([key isEqualToString:@"slideId"]) {
            const auto parsed = valText.longLongValue;
            if (parsed > 0 && parsed <= INT32_MAX) target.slideId = parsed;
        } else if ([key isEqualToString:@"slideIndex"]) {
            const auto parsed = valText.longLongValue;
            if (parsed > 0 && parsed <= 100000) target.slideIndex = parsed;
        } else if ([key isEqualToString:@"slideWidthPt100"]) {
            const auto parsed = valText.longLongValue;
            if (parsed >= 100 && parsed <= 10000000) target.slideWidthPt100 = static_cast<std::int32_t>(parsed);
        } else if ([key isEqualToString:@"slideHeightPt100"]) {
            const auto parsed = valText.longLongValue;
            if (parsed >= 100 && parsed <= 10000000) target.slideHeightPt100 = static_cast<std::int32_t>(parsed);
        }
    }
    return target;
}

void writePendingInsertTargetFile(std::uint64_t sessionId, const PptInsertTarget& target) {
    const std::string dir = groupContainerDirectory();
    if (!ensureSecureDir(dir)) return;
    const std::string path = dir + "/pending-insert.txt";
    std::string content;
    content += "session=" + std::to_string(sessionId) + "\n";
    if (!target.identity.empty()) {
        content += "identity=" + encodeAsciiEscaped([NSString stringWithUTF8String:target.identity.c_str()]) + "\n";
    }
    if (!target.instanceToken.empty()) {
        content += "instanceToken=" + encodeAsciiEscaped([NSString stringWithUTF8String:target.instanceToken.c_str()]) + "\n";
    }
    if (!target.name.empty()) {
        content += "name=" + encodeAsciiEscaped([NSString stringWithUTF8String:target.name.c_str()]) + "\n";
    }
    if (target.slideId > 0) content += "slideId=" + std::to_string(target.slideId) + "\n";
    if (target.slideIndex > 0) content += "slideIndex=" + std::to_string(target.slideIndex) + "\n";
    if (target.slideWidthPt100 > 0) content += "slideWidthPt100=" + std::to_string(target.slideWidthPt100) + "\n";
    if (target.slideHeightPt100 > 0) content += "slideHeightPt100=" + std::to_string(target.slideHeightPt100) + "\n";
    (void)writeAtomicFile(path, content);
}

void removePendingInsertTargetFile() {
    const std::string dir = groupContainerDirectory();
    if (!dir.empty()) unlink((dir + "/pending-insert.txt").c_str());
}

void sendAck(NSString* ticket, std::uint64_t sessionId, bool ok, bool uncertain = false, NSString* reason = nil) {
    if (!ticket.length || sessionId == 0) return;
    const bool finalOk = uncertain ? false : ok;
    NSMutableDictionary* body = [@{
        @"ticket": ticket,
        @"session": [NSString stringWithFormat:@"%llu", sessionId],
        @"ok": @(finalOk)
    } mutableCopy];
    if (uncertain) body[@"uncertain"] = @YES;
    if (!finalOk && !uncertain && reason.length) body[@"reason"] = reason;
    (void)[[ELPptJsonRequest alloc] initWithPath:@"/api/native-ack" body:body completion:^(NSDictionary* json, NSError* error) {
        (void)json;
        if (error) os_log_error(pptLogger(), "ppt_ack failed domain=%{public}@ code=%ld", error.domain, (long)error.code);
    }];
}

void clearActiveSession(ELPptSessionController* ctrl) {
    if (!ctrl) return;
    ctrl.terminal = YES;
    [ctrl.activeRequest cancel];
    ctrl.activeRequest = nil;
    if (activeSession == ctrl) activeSession = nil;
}

void dispatchInsertPump(std::uint64_t generation) {
    if (!stagedInsert.active || !stagedInsert.pumpPending || stagedInsert.pumpGeneration != generation) return;
    if (hostHasMarkedText()) {
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 250 * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{
            dispatchInsertPump(generation);
        });
        return;
    }
    ++stagedInsert.pumpAttempts;
    OSStatus status = sendPowerPointMacro(@"EquationLabPowerPoint.ppam!EquationLabPptRibbon.ELPptCompletePendingInsert");
    os_log_info(pptLogger(), "ppt_insert_pump attempt=%u status=%d", stagedInsert.pumpAttempts, (int)status);
    if (!stagedInsert.active || !stagedInsert.pumpPending || stagedInsert.pumpGeneration != generation) return;
    if (stagedInsert.pumpAttempts >= 3) {
        // Give the final asynchronous AppleEvent a grace period to be dispatched on PowerPoint's run loop.
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, static_cast<int64_t>(1.5 * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
            if (!stagedInsert.active || !stagedInsert.pumpPending || stagedInsert.pumpGeneration != generation) return;
            stagedInsert.pumpPending = false;
            NSString* ticket = [NSString stringWithUTF8String:stagedInsert.ticket.c_str()];
            const auto sid = stagedInsert.sessionId;
            stagedInsert = {};
            removePendingInsertTargetFile();
            sendAck(ticket, sid, false);
            os_log_error(pptLogger(), "ppt_insert_pump exhausted retries");
        });
        return;
    }
    const NSTimeInterval delay = stagedInsert.pumpAttempts == 1 ? 0.35 : 1.0;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, static_cast<int64_t>(delay * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
        dispatchInsertPump(generation);
    });
}

void schedulePoll(ELPptSessionController* ctrl);

void handleComplete(ELPptSessionController* ctrl, NSDictionary* reply) {
    NSString* nativeB64 = [reply[@"native"] isKindOfClass:NSString.class] ? reply[@"native"] : nil;
    NSString* pdfB64 = [reply[@"pdf"] isKindOfClass:NSString.class] ? reply[@"pdf"] : nil;
    NSNumber* widthNum = [reply[@"width"] isKindOfClass:NSNumber.class] ? reply[@"width"] : nil;
    NSNumber* heightNum = [reply[@"height"] isKindOfClass:NSNumber.class] ? reply[@"height"] : nil;
    NSData* nativeData = nativeB64 ? [[NSData alloc] initWithBase64EncodedString:nativeB64 options:0] : nil;
    NSData* pdfData = pdfB64 ? [[NSData alloc] initWithBase64EncodedString:pdfB64 options:0] : nil;
    const std::int64_t width = widthNum ? widthNum.longLongValue : 0;
    const std::int64_t height = heightNum ? heightNum.longLongValue : 0;
    const bool validPayload = validNativeData(nativeData) && validSinglePagePdf(pdfData) &&
                              width > 0 && width <= INT32_MAX && height > 0 && height <= INT32_MAX;

    NSString* ticket = ctrl.ticket;
    const auto sid = ctrl.sessionId;
    const bool isInsert = ctrl.isInsert;
    clearActiveSession(ctrl);

    if (!validPayload) {
        if (!isInsert) completeEdit(sid, nullptr, 0, false);
        sendAck(ticket, sid, false);
        return;
    }

    const SizeL extent{static_cast<std::int32_t>(width), static_cast<std::int32_t>(height)};
    if (isInsert) {
        stagedInsert = {};
        stagedInsert.active = true;
        stagedInsert.consumed = false;
        stagedInsert.sessionId = sid;
        stagedInsert.ticket = ticket.UTF8String ? ticket.UTF8String : "";
        stagedInsert.payload.native.assign(static_cast<const std::uint8_t*>(nativeData.bytes),
                                           static_cast<const std::uint8_t*>(nativeData.bytes) + nativeData.length);
        stagedInsert.payload.pdf.assign(static_cast<const std::uint8_t*>(pdfData.bytes),
                                        static_cast<const std::uint8_t*>(pdfData.bytes) + pdfData.length);
        stagedInsert.payload.extent = extent;
        if (ctrl.documentIdentity.length && ctrl.documentIdentity.UTF8String) stagedInsert.target.identity = ctrl.documentIdentity.UTF8String;
        if (ctrl.instanceToken.length && ctrl.instanceToken.UTF8String) stagedInsert.target.instanceToken = ctrl.instanceToken.UTF8String;
        if (ctrl.documentName.length && ctrl.documentName.UTF8String) stagedInsert.target.name = ctrl.documentName.UTF8String;
        stagedInsert.target.slideId = ctrl.slideId;
        stagedInsert.target.slideIndex = ctrl.slideIndex;
        stagedInsert.target.slideWidthPt100 = ctrl.slideWidthPt100;
        stagedInsert.target.slideHeightPt100 = ctrl.slideHeightPt100;
        writePendingInsertTargetFile(sid, stagedInsert.target);
        stagedInsert.pumpPending = true;
        stagedInsert.pumpGeneration = ++nextPumpGeneration;
        const auto gen = stagedInsert.pumpGeneration;
        dispatch_async(dispatch_get_main_queue(), ^{
            dispatchInsertPump(gen);
        });
        return;
    }

    const auto commitResult = commitEdit(
        sid,
        static_cast<const std::uint8_t*>(nativeData.bytes),
        nativeData.length,
        static_cast<const std::uint8_t*>(pdfData.bytes),
        pdfData.length,
        extent,
        false);
    sendAck(ticket, sid, commitResult.commitResult == Ok, commitResult.uncertain);
}

void pollSession(ELPptSessionController* ctrl) {
    if (!ctrl || ctrl.terminal || activeSession != ctrl) return;
    if ([NSDate.date compare:ctrl.expiresAt] != NSOrderedAscending) {
        const auto sid = ctrl.sessionId;
        const bool isInsert = ctrl.isInsert;
        clearActiveSession(ctrl);
        if (!isInsert) completeEdit(sid, nullptr, 0, false);
        return;
    }
    NSMutableDictionary* body = [@{
        @"ticket": ctrl.ticket,
        @"session": [NSString stringWithFormat:@"%llu", ctrl.sessionId]
    } mutableCopy];
    if (!ctrl.legacyPoll) body[@"waitMs"] = @5000;
    const auto started = NSProcessInfo.processInfo.systemUptime;
    ctrl.activeRequest = [[ELPptJsonRequest alloc] initWithPath:@"/api/native-poll" body:body longPoll:!ctrl.legacyPoll completion:^(NSDictionary* json, NSError* error) {
        ctrl.activeRequest = nil;
        if (ctrl.terminal || activeSession != ctrl) return;
        if (error) {
            if (!ctrl.legacyPoll && [error.domain isEqual:@"PptTransportHTTP"] && error.code == 400) {
                // Older strict servers reject waitMs before consuming a result.
                ctrl.legacyPoll = YES;
                schedulePoll(ctrl);
                return;
            }
            if (++ctrl.pollFailures >= 5) {
                const auto sid = ctrl.sessionId;
                const bool isInsert = ctrl.isInsert;
                clearActiveSession(ctrl);
                if (!isInsert) completeEdit(sid, nullptr, 0, false);
                return;
            }
            schedulePoll(ctrl);
            return;
        }
        ctrl.pollFailures = 0;
        NSString* state = [json[@"state"] isKindOfClass:NSString.class] ? json[@"state"] : nil;
        if ([state isEqualToString:@"editing"]) {
            // A server ignoring waitMs must not turn this into a busy loop.
            if (!ctrl.legacyPoll && NSProcessInfo.processInfo.systemUptime - started >= PollInterval)
                pollSession(ctrl);
            else schedulePoll(ctrl);
        } else if ([state isEqualToString:@"complete"]) {
            handleComplete(ctrl, json);
        } else {
            const auto sid = ctrl.sessionId;
            const bool isInsert = ctrl.isInsert;
            clearActiveSession(ctrl);
            if (!isInsert) completeEdit(sid, nullptr, 0, false);
        }
    }];
}

void schedulePoll(ELPptSessionController* ctrl) {
    if (!ctrl || ctrl.terminal || activeSession != ctrl) return;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, static_cast<int64_t>(PollInterval * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
        pollSession(ctrl);
    });
}

NSString* activePresentationName() {
    if (!NSThread.isMainThread || !NSApp) return nil;
    auto normalize = ^NSString*(NSString* raw) {
        if (!raw.length) return nil;
        NSString* trimmed = [raw stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet];
        if (!trimmed.length) return nil;
        for (NSString* suffix in @[@" — Microsoft PowerPoint", @" - Microsoft PowerPoint",
                                   @" — PowerPoint", @" - PowerPoint"]) {
            if ([trimmed hasSuffix:suffix]) {
                trimmed = [[trimmed substringToIndex:trimmed.length - suffix.length]
                           stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet];
            }
        }
        if (!trimmed.length) return nil;
        if ([trimmed isEqualToString:@"PowerPoint"] ||
            [trimmed isEqualToString:@"Microsoft PowerPoint"] ||
            [trimmed isEqualToString:@"Equation Lab"]) {
            return nil;
        }
        if (trimmed.length > 256) {
            trimmed = [trimmed substringToIndex:256];
        }
        return trimmed;
    };
    NSString* candidate = normalize(NSApp.mainWindow.title);
    if (candidate.length) return candidate;
    candidate = normalize(NSApp.keyWindow.title);
    if (candidate.length) return candidate;
    for (NSWindow* window in NSApp.orderedWindows) {
        if (!window.isVisible || window.isMiniaturized) continue;
        candidate = normalize(window.title);
        if (candidate.length) return candidate;
    }
    return nil;
}

void openSessionRequest(ELPptSessionController* ctrl) {
    if (!ctrl || ctrl.terminal || activeSession != ctrl) return;
    NSString* path = ctrl.isInsert ? @"/api/native-insert-open" : @"/api/native-open";
    NSMutableDictionary* body = [@{
        @"session": [NSString stringWithFormat:@"%llu", ctrl.sessionId],
        @"acknowledgement": @YES,
        @"host": @"powerpoint"
    } mutableCopy];
    if (!ctrl.isInsert && ctrl.initialNative) {
        body[@"native"] = [ctrl.initialNative base64EncodedStringWithOptions:0];
    }
    NSMutableDictionary* docMeta = [NSMutableDictionary dictionary];
    NSString* presentationName = ctrl.documentName.length ? ctrl.documentName : activePresentationName();
    if (presentationName.length) docMeta[@"name"] = presentationName;
    if (ctrl.documentIdentity.length && [ctrl.documentIdentity hasPrefix:@"ppt:"]) docMeta[@"identity"] = ctrl.documentIdentity;
    if (ctrl.activationRequestId.length == 64) docMeta[@"requestId"] = ctrl.activationRequestId;
    if (ctrl.activationMatch.length) docMeta[@"activationMatch"] = ctrl.activationMatch;
    if (ctrl.slideId > 0 && ctrl.slideId <= INT32_MAX) docMeta[@"slideId"] = @(ctrl.slideId);
    if (ctrl.slideIndex > 0 && ctrl.slideIndex <= 100000) docMeta[@"slideIndex"] = @(ctrl.slideIndex);
    if (ctrl.shapeId > 0 && ctrl.shapeId <= INT32_MAX) docMeta[@"shapeId"] = @(ctrl.shapeId);
    if (ctrl.slideWidthPt100 >= 100 && ctrl.slideWidthPt100 <= 10000000) docMeta[@"slideWidthPt100"] = @(ctrl.slideWidthPt100);
    if (ctrl.slideHeightPt100 >= 100 && ctrl.slideHeightPt100 <= 10000000) docMeta[@"slideHeightPt100"] = @(ctrl.slideHeightPt100);
    if (docMeta.count) {
        body[@"document"] = docMeta;
    }
    ctrl.activeRequest = [[ELPptJsonRequest alloc] initWithPath:path body:body completion:^(NSDictionary* json, NSError* error) {
        ctrl.activeRequest = nil;
        if (ctrl.terminal || activeSession != ctrl) return;
        if (error) {
            if (connectionRefused(error) && ctrl.wakeRetries < MaxWakeRetries) {
                ++ctrl.wakeRetries;
                if (!ctrl.wokeApp) {
                    ctrl.wokeApp = YES;
                    launchEquationLabURL([NSURL URLWithString:@"equationlab://wake"], nil);
                }
                dispatch_after(dispatch_time(DISPATCH_TIME_NOW, static_cast<int64_t>(WakeRetryDelay * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
                    openSessionRequest(ctrl);
                });
                return;
            }
            const auto sid = ctrl.sessionId;
            const bool isInsert = ctrl.isInsert;
            clearActiveSession(ctrl);
            if (!isInsert) completeEdit(sid, nullptr, 0, false);
            return;
        }
        NSString* ticket = [json[@"ticket"] isKindOfClass:NSString.class] ? json[@"ticket"] : nil;
        NSString* editorUrl = [json[@"editorUrl"] isKindOfClass:NSString.class] ? json[@"editorUrl"] : nil;
        if (!ticket.length || !editorUrl.length) {
            const auto sid = ctrl.sessionId;
            const bool isInsert = ctrl.isInsert;
            clearActiveSession(ctrl);
            if (!isInsert) completeEdit(sid, nullptr, 0, false);
            return;
        }
        ctrl.ticket = ticket;
        ctrl.launchURL = editorUrl;
        launchEquationLabURL([NSURL URLWithString:editorUrl], ^(NSError* launchError) {
            if (launchError) {
                os_log_error(pptLogger(), "ppt_launch editor failed");
            }
        });
        schedulePoll(ctrl);
    }];
}

} // namespace

namespace ppt_bridge {

HResult consumePendingInsert(Bytes& native, Bytes& pdf, SizeL& extent) {
    if (!NSThread.isMainThread) return static_cast<HResult>(0x8001010eu);
    if (!stagedInsert.active || stagedInsert.consumed) return NotImplemented;
    stagedInsert.consumed = true;
    native = stagedInsert.payload.native;
    pdf = stagedInsert.payload.pdf;
    extent = stagedInsert.payload.extent;
    return Ok;
}

HResult openLiveEditSession(std::uint64_t session, const std::uint8_t* bytes, std::size_t size, void*) {
    if (!NSThread.isMainThread) return static_cast<HResult>(0x8001010eu);
    if (!bytes || size < 29 || size > MaxBlob) return StorageHeaderError;
    if (stagedInsert.active) return Conflict;
    if (activeSession && !activeSession.terminal) {
        if (!activeSession.isInsert && activeSession.sessionId == session) {
            if (inFlightActivation.active) inFlightActivation = {};
            if (activeSession.launchURL.length) {
                launchEquationLabURL([NSURL URLWithString:activeSession.launchURL], nil);
            }
            return Ok;
        }
        // Cancel superseded session cleanly before opening the newly activated formula.
        ELPptSessionController* previous = activeSession;
        const auto prevSid = previous.sessionId;
        const bool prevInsert = previous.isInsert;
        NSString* prevTicket = previous.ticket;
        clearActiveSession(previous);
        if (!prevInsert) completeEdit(prevSid, nullptr, 0, false);
        if (prevTicket.length) {
            (void)[[ELPptJsonRequest alloc] initWithPath:@"/api/native-cancel" body:@{@"ticket": prevTicket} completion:^(NSDictionary*, NSError*){}];
        }
    }
    ELPptSessionController* ctrl = [ELPptSessionController new];
    ctrl.isInsert = NO;
    ctrl.sessionId = session;
    ctrl.initialNative = [NSData dataWithBytes:bytes length:size];
    ctrl.expiresAt = [NSDate dateWithTimeIntervalSinceNow:SessionTTL];
    const auto nowAbs = CFAbsoluteTimeGetCurrent();
    // Only consume an activation scope explicitly opened by VBA right around
    // shp.OLEFormat.Activate (ELPptBeginActivation -> DoVerb -> ELPptEndActivation).
    // Manual double-clicks arriving before or after that call never inherit
    // command metadata or a false "verified" stamp.
    if (inFlightActivation.active && nowAbs < inFlightActivation.expiresAt) {
        const auto scope = inFlightActivation;
        inFlightActivation = {};
        const std::string actualSha = sha256Bytes(bytes, size);
        const bool hasExpectedSha = scope.expectedNativeSha256.size() == 64;
        const bool shaMatch = hasExpectedSha && actualSha == scope.expectedNativeSha256;
        const bool identityMatch = !scope.actualIdentity.empty() && scope.actualIdentity == scope.expectedIdentity;
        const bool slideMatch = scope.expectedSlideId > 0 && scope.actualSlideId == scope.expectedSlideId;
        const bool shapeMatch = scope.expectedShapeId > 0 && scope.actualShapeId == scope.expectedShapeId;
        if (!scope.actualIdentity.empty()) {
            ctrl.documentIdentity = [NSString stringWithUTF8String:scope.actualIdentity.c_str()];
        }
        if (!scope.actualName.empty()) {
            ctrl.documentName = [NSString stringWithUTF8String:scope.actualName.c_str()];
        }
        if (scope.requestId.size() == 64) {
            ctrl.activationRequestId = [NSString stringWithUTF8String:scope.requestId.c_str()];
        }
        ctrl.slideId = scope.actualSlideId;
        ctrl.slideIndex = scope.actualSlideIndex;
        ctrl.shapeId = scope.actualShapeId;
        if (hasExpectedSha && !shaMatch) ctrl.activationMatch = @"sha-mismatch";
        else if (scope.fuzzyMatch || !identityMatch || !slideMatch || !shapeMatch) ctrl.activationMatch = @"fuzzy";
        else if (hasExpectedSha) ctrl.activationMatch = @"verified";
        else ctrl.activationMatch = @"unverified";
    } else {
        if (inFlightActivation.active) inFlightActivation = {};
        NSDictionary* activeDoc = activeWorkspaceDocument();
        NSString* windowName = activePresentationName();
        if (activeDoc && (!windowName.length || [activeDoc[@"name"] isEqualToString:windowName])) {
            ctrl.documentIdentity = activeDoc[@"identity"];
            ctrl.documentName = activeDoc[@"name"];
        } else if (windowName.length) {
            ctrl.documentName = windowName;
        }
    }
    activeSession = ctrl;
    openSessionRequest(ctrl);
    return Ok;
}

void cancelLiveEditSession(std::uint64_t session, void*) {
    if (activeSession && !activeSession.isInsert && activeSession.sessionId == session) {
        NSString* ticket = activeSession.ticket;
        clearActiveSession(activeSession);
        if (ticket.length) {
            (void)[[ELPptJsonRequest alloc] initWithPath:@"/api/native-cancel" body:@{@"ticket": ticket} completion:^(NSDictionary*, NSError*){}];
        }
    }
}

HResult installPowerPointTransport(const char* bundlePath, const char* helperVersion) {
    if (bundlePath && bundlePath[0]) ownBinaryPath = bundlePath;
    if (helperVersion && helperVersion[0]) ownHelperVersion = helperVersion;
    setEditorHooks(&openLiveEditSession, nullptr);
    setEditorCancelHook(&cancelLiveEditSession);
    return Ok;
}

void setPowerPointTransportBaseURL(const char* url) {
    if (url && url[0]) baseURL = url;
}

void setPowerPointReceiptDirectory(const char* directory) {
    receiptDirectoryOverride = (directory && directory[0]) ? directory : "";
}

void setPowerPointTestHooks(void (*launchHook)(const char*), void (*pumpHook)(const char*)) {
    testLaunchHook = launchHook;
    testPumpHook = pumpHook;
}

std::int32_t transportActive() {
    return (activeSession && !activeSession.terminal) || stagedInsert.active ? 1 : 0;
}

HResult startInsertSession() {
    if (!NSThread.isMainThread) return static_cast<HResult>(0x8001010eu);
    if ((activeSession && !activeSession.terminal) || stagedInsert.active) return Conflict;
    const auto target = consumeInsertTargetFile();
    // Strictly require a bound Presentation identity, live runtime instance
    // token, and stable SlideID from the add-in before opening an insert ticket.
    // Older add-ins without target binding are refused instead of risking
    // cross-presentation mis-insertion.
    if (target.identity.empty() || target.instanceToken.empty() || target.slideId <= 0) {
        return InvalidArgument;
    }
    ELPptSessionController* ctrl = [ELPptSessionController new];
    ctrl.isInsert = YES;
    ctrl.sessionId = nextInsertSessionId();
    ctrl.expiresAt = [NSDate dateWithTimeIntervalSinceNow:SessionTTL];
    ctrl.documentIdentity = [NSString stringWithUTF8String:target.identity.c_str()];
    ctrl.instanceToken = [NSString stringWithUTF8String:target.instanceToken.c_str()];
    if (!target.name.empty()) {
        ctrl.documentName = [NSString stringWithUTF8String:target.name.c_str()];
    }
    ctrl.slideId = target.slideId;
    ctrl.slideIndex = target.slideIndex;
    ctrl.slideWidthPt100 = target.slideWidthPt100;
    ctrl.slideHeightPt100 = target.slideHeightPt100;
    activeSession = ctrl;
    openSessionRequest(ctrl);
    return Ok;
}

std::int32_t hasPendingInsert() {
    return (stagedInsert.active && !stagedInsert.consumed) ? 1 : 0;
}

std::int32_t pendingInsertWidthPt100() {
    if (!stagedInsert.active) return 0;
    const double pts = static_cast<double>(stagedInsert.payload.extent.width) * 72.0 / 2540.0;
    return static_cast<std::int32_t>(std::llround(std::max(1.0, pts) * 100.0));
}

std::int32_t pendingInsertHeightPt100() {
    if (!stagedInsert.active) return 0;
    const double pts = static_cast<double>(stagedInsert.payload.extent.height) * 72.0 / 2540.0;
    return static_cast<std::int32_t>(std::llround(std::max(1.0, pts) * 100.0));
}

std::int32_t acknowledgeMacroPump() {
    if (!stagedInsert.active) return 0;
    stagedInsert.pumpPending = false;
    return 1;
}

HResult finishPendingInsert(std::int32_t status) {
    if (!NSThread.isMainThread) return static_cast<HResult>(0x8001010eu);
    if (!stagedInsert.active) return NoConnection;
    const bool ok = status > 0;
    const bool delivered = ok && stagedInsert.consumed;
    const bool uncertain = !ok && stagedInsert.consumed;
    NSString* reason = nil;
    if (!delivered && !uncertain) {
        if (status == -1) reason = @"target-presentation-closed";
        else if (status == -2) reason = @"target-slide-missing";
        else if (status == -3) reason = @"target-readonly";
    }
    NSString* ticket = [NSString stringWithUTF8String:stagedInsert.ticket.c_str()];
    const auto sid = stagedInsert.sessionId;
    stagedInsert = {};
    removePendingInsertTargetFile();
    sendAck(ticket, sid, delivered, uncertain, reason);
    return delivered ? Ok : Unexpected;
}

HResult openEquationLabWindow() {
    launchEquationLabURL([NSURL URLWithString:@"equationlab://word-tool/editor"], nil);
    return Ok;
}

HResult writePowerPointReceipt(bool startup, std::int32_t registrationState, bool progIdResolved, HResult registrationResult) {
    const auto dir = groupContainerDirectory();
    if (dir.empty()) return Unexpected;
    if (mkdir(dir.c_str(), 0700) != 0 && errno != EEXIST) return Unexpected;
    struct stat st{};
    if (lstat(dir.c_str(), &st) != 0 || !S_ISDIR(st.st_mode) || S_ISLNK(st.st_mode) || st.st_uid != geteuid()) return Unexpected;

    NSISO8601DateFormatter* iso = [NSISO8601DateFormatter new];
    iso.formatOptions = NSISO8601DateFormatWithInternetDateTime | NSISO8601DateFormatWithFractionalSeconds;
    NSString* timestamp = [iso stringFromDate:NSDate.date];
    const auto digest = sha256File(ownBinaryPath);
    NSDictionary* receipt = @{
        @"schema": @"equationlab.ppt-native-startup-receipt.v1",
        @"entryPoint": startup ? @"Auto_Open" : @"Manual",
        @"pptPID": @(getpid()),
        @"helperVersion": [NSString stringWithUTF8String:ownHelperVersion.c_str()],
        @"helperSha256": [NSString stringWithUTF8String:digest.c_str()],
        @"registrationState": @(registrationState),
        @"progIdResolved": @(progIdResolved),
        @"registrationResult": @(registrationResult),
        @"registeredCLSIDs": @[@"0002CE03-0000-0000-C000-000000000046"],
        @"timestamp": timestamp ?: @""
    };
    NSError* error = nil;
    NSData* json = [NSJSONSerialization dataWithJSONObject:receipt options:NSJSONWritingPrettyPrinted | NSJSONWritingSortedKeys error:&error];
    if (!json || error) return Unexpected;

    NSMutableData* payload = [json mutableCopy];
    const char nl = '\n';
    [payload appendBytes:&nl length:1];

    const std::string target = dir + (startup ? "/startup-receipt.json" : "/connection-receipt.json");
    const std::string uuid = NSUUID.UUID.UUIDString.UTF8String;
    const std::string tmp = target + "." + std::to_string(getpid()) + "." + uuid + ".tmp";
    int fd = open(tmp.c_str(), O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC | O_NOFOLLOW, 0600);
    if (fd < 0) return Unexpected;
    const auto* bytes = static_cast<const std::uint8_t*>(payload.bytes);
    std::size_t remaining = payload.length;
    std::size_t offset = 0;
    while (remaining > 0) {
        ssize_t written = write(fd, bytes + offset, remaining);
        if (written < 0) {
            if (errno == EINTR) continue;
            close(fd);
            unlink(tmp.c_str());
            return Unexpected;
        }
        offset += static_cast<std::size_t>(written);
        remaining -= static_cast<std::size_t>(written);
    }
    if (fsync(fd) != 0) {
        close(fd);
        unlink(tmp.c_str());
        return Unexpected;
    }
    close(fd);
    if (rename(tmp.c_str(), target.c_str()) != 0) {
        unlink(tmp.c_str());
        return Unexpected;
    }
    return Ok;
}

} // namespace ppt_bridge

namespace {

bool workspacePollingActive = false;
bool workspaceAllowOutsidePowerPoint = false;
std::string workspaceHostId;
ELPptJsonRequest* workspacePollRequest = nil;
NSDictionary* lastPublishedWorkspace = nil;
std::string lastPublishedWindowSignature;
unsigned workspaceEmptyWindowRefreshes = 0;
NSTimeInterval workspaceLastKeepaliveAt = 0;
NSTimer* workspaceKeepaliveTimer = nil;
NSMutableArray<id>* workspaceObservers = nil;
std::uint64_t workspacePollGeneration = 0;
std::uint64_t workspacePublishDebounceGen = 0;
NSTimeInterval workspaceBackoffSeconds = 2.0;

std::string currentPresentationWindowSignature() {
    if (workspaceAllowOutsidePowerPoint || !NSThread.isMainThread || !NSApp) return {};
    NSMutableArray<NSString*>* entries = [NSMutableArray array];
    for (NSWindow* win in NSApp.windows) {
        if (!win.isVisible) continue;
        if ([win isKindOfClass:NSPanel.class]) continue;
        if ((win.styleMask & NSWindowStyleMaskTitled) == 0) continue;
        NSString* rawTitle = win.title;
        if (!rawTitle.length) continue;
        NSString* trimmed = [rawTitle stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet];
        if (!trimmed.length) continue;
        if ([trimmed isEqualToString:@"PowerPoint"] ||
            [trimmed isEqualToString:@"Microsoft PowerPoint"] ||
            [trimmed isEqualToString:@"Equation Lab"]) {
            continue;
        }
        [entries addObject:[NSString stringWithFormat:@"%ld:%@", (long)win.windowNumber, trimmed]];
    }
    if (!entries.count) return {};
    [entries sortUsingSelector:@selector(compare:)];
    NSString* joined = [entries componentsJoinedByString:@"\n"];
    const char* utf8 = joined.UTF8String;
    return utf8 ? std::string(utf8) : std::string();
}

bool lastPublishedHasPresentations() {
    if (!lastPublishedWorkspace) return false;
    id list = lastPublishedWorkspace[@"presentations"];
    return [list isKindOfClass:NSArray.class] && ((NSArray*)list).count > 0;
}

NSDictionary* activeWorkspaceDocument() {
    if (!lastPublishedWorkspace) return nil;
    id active = lastPublishedWorkspace[@"active"];
    if (![active isKindOfClass:NSDictionary.class]) return nil;
    id ident = active[@"identity"], name = active[@"name"];
    if ([ident isKindOfClass:NSString.class] && [ident hasPrefix:@"ppt:"] && [name isKindOfClass:NSString.class] && [name length] > 0) {
        return active;
    }
    return nil;
}

struct ActiveWorkspaceCommand {
    bool active = false;
    bool pumpPending = false;
    std::uint64_t generation = 0;
    unsigned pumpAttempts = 0;
    std::string requestId;
    std::string kind;
    std::string snapshotPath;
};
ActiveWorkspaceCommand activeWorkspaceCmd;

std::string ensureWorkspaceHostId() {
    if (workspaceHostId.size() == 64) return workspaceHostId;
    unsigned char raw[32];
    arc4random_buf(raw, sizeof(raw));
    static constexpr char hex[] = "0123456789abcdef";
    workspaceHostId.clear();
    workspaceHostId.reserve(64);
    for (unsigned char b : raw) {
        workspaceHostId.push_back(hex[b >> 4]);
        workspaceHostId.push_back(hex[b & 0xf]);
    }
    return workspaceHostId;
}

bool ensureSecureDir(const std::string& dir) {
    if (dir.empty()) return false;
    if (mkdir(dir.c_str(), 0700) != 0 && errno != EEXIST) return false;
    struct stat st{};
    return lstat(dir.c_str(), &st) == 0 && S_ISDIR(st.st_mode) && !S_ISLNK(st.st_mode) && st.st_uid == geteuid();
}

bool writeAtomicFile(const std::string& target, const std::string& content) {
    const std::string uuid = NSUUID.UUID.UUIDString.UTF8String;
    const std::string tmp = target + "." + std::to_string(getpid()) + "." + uuid + ".tmp";
    int fd = open(tmp.c_str(), O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC | O_NOFOLLOW, 0600);
    if (fd < 0) return false;
    const char* ptr = content.data();
    std::size_t remaining = content.size();
    while (remaining > 0) {
        ssize_t n = write(fd, ptr, remaining);
        if (n < 0) {
            if (errno == EINTR) continue;
            close(fd);
            unlink(tmp.c_str());
            return false;
        }
        ptr += n;
        remaining -= static_cast<std::size_t>(n);
    }
    close(fd);
    if (rename(tmp.c_str(), target.c_str()) != 0) {
        unlink(tmp.c_str());
        return false;
    }
    return true;
}

std::string encodeAsciiEscaped(NSString* value) {
    if (!value.length) return {};
    std::string out;
    out.reserve(value.length * 2);
    const NSUInteger len = value.length;
    for (NSUInteger i = 0; i < len; ++i) {
        unichar c = [value characterAtIndex:i];
        if (c >= 0x20 && c <= 0x7e && c != '\\' && c != '|') {
            out.push_back(static_cast<char>(c));
        } else {
            char buf[8];
            std::snprintf(buf, sizeof(buf), "\\u%04x", static_cast<unsigned>(c));
            out.append(buf);
        }
    }
    return out;
}

NSString* decodeAsciiEscaped(NSString* raw) {
    if (!raw.length) return @"";
    NSMutableString* out = [NSMutableString stringWithCapacity:raw.length];
    const NSUInteger len = raw.length;
    NSUInteger i = 0;
    while (i < len) {
        unichar c = [raw characterAtIndex:i];
        if (c == '\\' && i + 5 < len && [raw characterAtIndex:i + 1] == 'u') {
            NSString* hexStr = [raw substringWithRange:NSMakeRange(i + 2, 4)];
            unsigned code = 0;
            NSScanner* scanner = [NSScanner scannerWithString:hexStr];
            if ([scanner scanHexInt:&code] && scanner.atEnd) {
                unichar decoded = static_cast<unichar>(code & 0xffffu);
                [out appendString:[NSString stringWithCharacters:&decoded length:1]];
                i += 6;
                continue;
            }
        }
        [out appendFormat:@"%C", c];
        ++i;
    }
    return out;
}

void postWorkspaceUpdateBody(NSDictionary* payload) {
    if (!payload) return;
    NSMutableDictionary* body = [payload mutableCopy];
    body[@"hostId"] = [NSString stringWithUTF8String:ensureWorkspaceHostId().c_str()];
    lastPublishedWorkspace = [body copy];
    workspaceLastKeepaliveAt = NSProcessInfo.processInfo.systemUptime;
    (void)[[ELPptJsonRequest alloc] initWithPath:@"/api/ppt-workspace-update" body:body completion:^(NSDictionary* json, NSError* error) {
        (void)json;
        if (error && !connectionRefused(error)) {
            os_log_error(pptLogger(), "ppt_workspace_update failed domain=%{public}@ code=%ld", error.domain, (long)error.code);
        }
    }];
}

void scheduleDebouncedWorkspacePublish(NSTimeInterval delaySec = 0.35) {
    if (!workspacePollingActive) return;
    const auto gen = ++workspacePublishDebounceGen;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, static_cast<int64_t>(delaySec * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
        if (!workspacePollingActive || gen != workspacePublishDebounceGen) return;
        if (hostHasMarkedText() || ppt_bridge::transportActive() != 0) {
            scheduleDebouncedWorkspacePublish(0.5);
            return;
        }
        (void)sendPowerPointMacro(@"EquationLabPowerPoint.ppam!EquationLabPptRibbon.ELPptPublishWorkspace");
    });
}

void scheduleWorkspacePoll(std::uint64_t generation, NSTimeInterval delaySec);

std::atomic<std::uint32_t> snapshotBgReads{0};

dispatch_queue_t snapshotWorkQueue() {
    static dispatch_queue_t queue = nil;
    static dispatch_once_t onceToken;
    dispatch_once(&onceToken, ^{
        queue = dispatch_queue_create("app.equationlab.mac.ppt.snapshot", DISPATCH_QUEUE_SERIAL);
    });
    return queue;
}

void postWorkspaceResultJson(NSData* jsonBody) {
    if (!jsonBody.length) return;
    (void)[[ELPptJsonRequest alloc] initWithPath:@"/api/ppt-workspace-result" jsonBody:jsonBody longPoll:YES completion:^(NSDictionary* json, NSError* error) {
        (void)json;
        if (error) {
            os_log_error(pptLogger(), "ppt_workspace_result failed domain=%{public}@ code=%ld", error.domain, (long)error.code);
        }
    }];
}

void postWorkspaceResult(const std::string& requestId, bool ok, NSString* errorMsg, NSString* pptxBase64) {
    NSMutableDictionary* body = [@{
        @"hostId": [NSString stringWithUTF8String:ensureWorkspaceHostId().c_str()],
        @"requestId": [NSString stringWithUTF8String:requestId.c_str()],
        @"ok": @(ok)
    } mutableCopy];
    if (errorMsg.length) body[@"error"] = errorMsg;
    if (pptxBase64.length) body[@"pptxBase64"] = pptxBase64;
    (void)[[ELPptJsonRequest alloc] initWithPath:@"/api/ppt-workspace-result" body:body longPoll:YES completion:^(NSDictionary* json, NSError* error) {
        (void)json;
        if (error) {
            os_log_error(pptLogger(), "ppt_workspace_result failed domain=%{public}@ code=%ld", error.domain, (long)error.code);
        }
    }];
}

void dispatchWorkspaceCommandPump(std::uint64_t generation) {
    if (!activeWorkspaceCmd.active || !activeWorkspaceCmd.pumpPending || activeWorkspaceCmd.generation != generation) return;
    if (hostHasMarkedText()) {
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 250 * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{
            dispatchWorkspaceCommandPump(generation);
        });
        return;
    }
    ++activeWorkspaceCmd.pumpAttempts;
    OSStatus status = sendPowerPointMacro(@"EquationLabPowerPoint.ppam!EquationLabPptRibbon.ELPptRunWorkspaceCommand");
    os_log_info(pptLogger(), "ppt_workspace_cmd_pump attempt=%u status=%d", activeWorkspaceCmd.pumpAttempts, (int)status);
    if (!activeWorkspaceCmd.active || !activeWorkspaceCmd.pumpPending || activeWorkspaceCmd.generation != generation) return;
    if (activeWorkspaceCmd.pumpAttempts >= 3) {
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, static_cast<int64_t>(2.0 * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
            if (!activeWorkspaceCmd.active || !activeWorkspaceCmd.pumpPending || activeWorkspaceCmd.generation != generation) return;
            const std::string reqId = activeWorkspaceCmd.requestId;
            const std::string kind = activeWorkspaceCmd.kind;
            const std::string snap = activeWorkspaceCmd.snapshotPath;
            activeWorkspaceCmd = {};
            if (kind == "activate-equation") {
                inFlightActivation = {};
                if (expectedActivationCmd.active && expectedActivationCmd.requestId == reqId) {
                    expectedActivationCmd = {};
                }
            }
            if (!snap.empty()) unlink(snap.c_str());
            postWorkspaceResult(reqId, false, @"PowerPoint did not respond to workspace command", nil);
        });
        return;
    }
    const NSTimeInterval delay = activeWorkspaceCmd.pumpAttempts == 1 ? 0.35 : 1.0;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, static_cast<int64_t>(delay * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
        dispatchWorkspaceCommandPump(generation);
    });
}

void handleWorkspaceCommand(NSDictionary* json) {
    NSString* requestId = [json[@"requestId"] isKindOfClass:NSString.class] ? json[@"requestId"] : nil;
    NSString* kind = [json[@"kind"] isKindOfClass:NSString.class] ? json[@"kind"] : nil;
    NSString* identity = [json[@"identity"] isKindOfClass:NSString.class] ? json[@"identity"] : nil;
    if (!requestId.length || !kind.length || !identity.length) return;

    const std::string dir = groupContainerDirectory();
    if (!ensureSecureDir(dir)) {
        postWorkspaceResult(requestId.UTF8String, false, @"Group container directory unavailable", nil);
        return;
    }

    std::string snapshotPath;
    if ([kind isEqualToString:@"capture-presentation"]) {
        const std::string snapDir = dir + "/snapshots";
        if (!ensureSecureDir(snapDir)) {
            postWorkspaceResult(requestId.UTF8String, false, @"Snapshot directory unavailable", nil);
            return;
        }
        snapshotPath = snapDir + "/snap-" + std::string(requestId.UTF8String) + ".pptx";
        unlink(snapshotPath.c_str());
    }

    std::string cmdContent;
    cmdContent += "requestId=" + std::string(requestId.UTF8String) + "\n";
    cmdContent += "kind=" + std::string(kind.UTF8String) + "\n";
    cmdContent += "identity=" + encodeAsciiEscaped(identity) + "\n";
    if (!snapshotPath.empty()) {
        cmdContent += "snapshotPath=" + encodeAsciiEscaped([NSString stringWithUTF8String:snapshotPath.c_str()]) + "\n";
    }
    ExpectedActivationCommand nextExpected{};
    if ([kind isEqualToString:@"activate-equation"]) {
        NSNumber* slideId = [json[@"slideId"] isKindOfClass:NSNumber.class] ? json[@"slideId"] : @0;
        NSNumber* slideIndex = [json[@"slideIndex"] isKindOfClass:NSNumber.class] ? json[@"slideIndex"] : @0;
        NSNumber* shapeId = [json[@"shapeId"] isKindOfClass:NSNumber.class] ? json[@"shapeId"] : @0;
        NSString* shapeName = [json[@"shapeName"] isKindOfClass:NSString.class] ? json[@"shapeName"] : @"";
        NSString* expectedSha = [json[@"expectedNativeSha256"] isKindOfClass:NSString.class] && ((NSString*)json[@"expectedNativeSha256"]).length
            ? json[@"expectedNativeSha256"]
            : ([json[@"nativeSha256"] isKindOfClass:NSString.class] ? json[@"nativeSha256"] : @"");
        cmdContent += "slideId=" + std::to_string(slideId.longLongValue) + "\n";
        cmdContent += "slideIndex=" + std::to_string(slideIndex.longLongValue) + "\n";
        cmdContent += "shapeId=" + std::to_string(shapeId.longLongValue) + "\n";
        cmdContent += "shapeName=" + encodeAsciiEscaped(shapeName) + "\n";
        cmdContent += "nativeSha256=" + encodeAsciiEscaped(expectedSha) + "\n";
        cmdContent += "expectedNativeSha256=" + encodeAsciiEscaped(expectedSha) + "\n";
        nextExpected.active = true;
        nextExpected.requestId = requestId.UTF8String ? requestId.UTF8String : "";
        nextExpected.identity = identity.UTF8String ? identity.UTF8String : "";
        nextExpected.slideId = slideId.longLongValue > 0 ? slideId.longLongValue : 0;
        nextExpected.slideIndex = slideIndex.longLongValue > 0 ? slideIndex.longLongValue : 0;
        nextExpected.shapeId = shapeId.longLongValue > 0 ? shapeId.longLongValue : 0;
        if (expectedSha.length == 64 && expectedSha.UTF8String) {
            nextExpected.expectedNativeSha256 = expectedSha.UTF8String;
        }
        nextExpected.expiresAt = CFAbsoluteTimeGetCurrent() + 20.0;
    }

    const std::string cmdFile = dir + "/workspace-cmd.txt";
    if (!writeAtomicFile(cmdFile, cmdContent)) {
        postWorkspaceResult(requestId.UTF8String, false, @"Failed to stage workspace command", nil);
        return;
    }

    if (activeWorkspaceCmd.active && !activeWorkspaceCmd.snapshotPath.empty()) {
        unlink(activeWorkspaceCmd.snapshotPath.c_str());
    }
    activeWorkspaceCmd = {};
    // Store expected command parameters only; never arm inFlightActivation
    // until VBA resolves the exact target and enters ELPptBeginActivation.
    inFlightActivation = {};
    expectedActivationCmd = nextExpected;
    activeWorkspaceCmd.active = true;
    activeWorkspaceCmd.pumpPending = true;
    activeWorkspaceCmd.generation = ++nextPumpGeneration;
    activeWorkspaceCmd.requestId = requestId.UTF8String;
    activeWorkspaceCmd.kind = kind.UTF8String;
    activeWorkspaceCmd.snapshotPath = snapshotPath;
    const auto gen = activeWorkspaceCmd.generation;
    dispatch_async(dispatch_get_main_queue(), ^{
        dispatchWorkspaceCommandPump(gen);
    });
}

void runWorkspacePoll(std::uint64_t generation) {
    if (!workspacePollingActive || generation != workspacePollGeneration || workspacePollRequest != nil) return;
    NSDictionary* body = @{
        @"hostId": [NSString stringWithUTF8String:ensureWorkspaceHostId().c_str()],
        @"waitMs": @20000
    };
    workspacePollRequest = [[ELPptJsonRequest alloc] initWithPath:@"/api/ppt-workspace-poll" body:body longPoll:YES completion:^(NSDictionary* json, NSError* error) {
        workspacePollRequest = nil;
        if (!workspacePollingActive || generation != workspacePollGeneration) return;
        if (error) {
            const NSTimeInterval wait = workspaceBackoffSeconds;
            workspaceBackoffSeconds = std::min<NSTimeInterval>(10.0, workspaceBackoffSeconds * 2.0);
            scheduleWorkspacePoll(generation, wait);
            return;
        }
        workspaceBackoffSeconds = 2.0;
        NSString* state = [json[@"state"] isKindOfClass:NSString.class] ? json[@"state"] : nil;
        if ([state isEqualToString:@"command"]) {
            handleWorkspaceCommand(json);
        }
        scheduleWorkspacePoll(generation, 0.05);
    }];
}

void scheduleWorkspacePoll(std::uint64_t generation, NSTimeInterval delaySec) {
    if (!workspacePollingActive || generation != workspacePollGeneration) return;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, static_cast<int64_t>(delaySec * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
        runWorkspacePoll(generation);
    });
}

} // namespace

namespace ppt_bridge {

HResult startWorkspacePolling(bool allowOutsidePowerPoint) {
    if (!NSThread.isMainThread) return static_cast<HResult>(0x8001010eu);
    if (workspacePollingActive) return Ok;
    (void)ensureSecureDir(groupContainerDirectory());
    (void)ensureWorkspaceHostId();
    workspacePollingActive = true;
    workspaceAllowOutsidePowerPoint = allowOutsidePowerPoint;
    workspaceBackoffSeconds = 2.0;
    lastPublishedWindowSignature.clear();
    workspaceEmptyWindowRefreshes = 0;
    workspaceLastKeepaliveAt = 0;
    const auto gen = ++workspacePollGeneration;

    if (!allowOutsidePowerPoint && !workspaceObservers) {
        workspaceObservers = [NSMutableArray array];
        NSNotificationCenter* center = NSNotificationCenter.defaultCenter;
        NSArray<NSNotificationName>* names = @[
            NSWindowDidBecomeKeyNotification,
            NSWindowDidBecomeMainNotification,
            NSWindowWillCloseNotification,
            NSApplicationDidBecomeActiveNotification,
            NSApplicationDidResignActiveNotification
        ];
        for (NSNotificationName name in names) {
            id token = [center addObserverForName:name object:nil queue:NSOperationQueue.mainQueue usingBlock:^(NSNotification*) {
                scheduleDebouncedWorkspacePublish(0.35);
            }];
            if (token) [workspaceObservers addObject:token];
        }
    }

    if (!allowOutsidePowerPoint) {
        for (NSTimeInterval delay : {1.2, 3.5}) {
            dispatch_after(dispatch_time(DISPATCH_TIME_NOW, static_cast<int64_t>(delay * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
                if (!workspacePollingActive || gen != workspacePollGeneration) return;
                const std::string sig = currentPresentationWindowSignature();
                const bool needsDiscovery = !lastPublishedWorkspace ||
                                            !lastPublishedHasPresentations() ||
                                            sig != lastPublishedWindowSignature;
                if (needsDiscovery) {
                    scheduleDebouncedWorkspacePublish(0.1);
                }
            });
        }
    }

    if (!workspaceKeepaliveTimer) {
        workspaceKeepaliveTimer = [NSTimer scheduledTimerWithTimeInterval:5.0 repeats:YES block:^(NSTimer*) {
            if (!workspacePollingActive) return;
            const NSTimeInterval now = NSProcessInfo.processInfo.systemUptime;
            if (!lastPublishedWorkspace) {
                scheduleDebouncedWorkspacePublish(0.25);
                return;
            }
            if (!workspaceAllowOutsidePowerPoint) {
                const std::string sig = currentPresentationWindowSignature();
                const bool sigChanged = (sig != lastPublishedWindowSignature);
                const bool emptyWithVisibleWindow = !lastPublishedHasPresentations() && !sig.empty();
                if (sigChanged) {
                    workspaceEmptyWindowRefreshes = 0;
                    scheduleDebouncedWorkspacePublish(0.25);
                    return;
                }
                if (emptyWithVisibleWindow && workspaceEmptyWindowRefreshes < 2) {
                    ++workspaceEmptyWindowRefreshes;
                    scheduleDebouncedWorkspacePublish(0.25);
                    return;
                }
            }
            if (workspaceLastKeepaliveAt == 0 || (now - workspaceLastKeepaliveAt) >= 15.0) {
                postWorkspaceUpdateBody(lastPublishedWorkspace);
            }
        }];
        workspaceKeepaliveTimer.tolerance = 1.0;
    }

    scheduleWorkspacePoll(gen, 0.05);
    return Ok;
}

void stopWorkspacePolling() {
    workspacePollingActive = false;
    workspaceAllowOutsidePowerPoint = false;
    ++workspacePollGeneration;
    ++workspacePublishDebounceGen;
    [workspacePollRequest cancel];
    workspacePollRequest = nil;
    [workspaceKeepaliveTimer invalidate];
    workspaceKeepaliveTimer = nil;
    if (workspaceObservers) {
        for (id token in workspaceObservers) {
            [NSNotificationCenter.defaultCenter removeObserver:token];
        }
        workspaceObservers = nil;
    }
    if (activeWorkspaceCmd.active && !activeWorkspaceCmd.snapshotPath.empty()) {
        unlink(activeWorkspaceCmd.snapshotPath.c_str());
    }
    activeWorkspaceCmd = {};
    expectedActivationCmd = {};
    inFlightActivation = {};
    lastPublishedWorkspace = nil;
    lastPublishedWindowSignature.clear();
    workspaceEmptyWindowRefreshes = 0;
    workspaceLastKeepaliveAt = 0;
}

HResult reportWorkspaceJson(const char* jsonUtf8) {
    if (!NSThread.isMainThread) return static_cast<HResult>(0x8001010eu);
    if (!jsonUtf8 || !jsonUtf8[0]) return InvalidArgument;
    NSData* data = [NSData dataWithBytes:jsonUtf8 length:std::strlen(jsonUtf8)];
    NSError* error = nil;
    id parsed = [NSJSONSerialization JSONObjectWithData:data options:0 error:&error];
    if (error || ![parsed isKindOfClass:NSDictionary.class]) return InvalidArgument;
    postWorkspaceUpdateBody((NSDictionary*)parsed);
    return Ok;
}

HResult notifyWorkspacePublished() {
    if (!NSThread.isMainThread) return static_cast<HResult>(0x8001010eu);
    const std::string dir = groupContainerDirectory();
    if (dir.empty()) return Unexpected;
    const std::string statePath = dir + "/workspace-state.txt";
    NSString* text = [NSString stringWithContentsOfFile:[NSString stringWithUTF8String:statePath.c_str()]
                                               encoding:NSUTF8StringEncoding
                                                  error:nil];
    if (!text) return Unexpected;

    id activeObj = NSNull.null;
    NSMutableArray<NSDictionary*>* presentations = [NSMutableArray array];
    NSArray<NSString*>* lines = [text componentsSeparatedByCharactersInSet:NSCharacterSet.newlineCharacterSet];
    for (NSString* rawLine in lines) {
        if (!rawLine.length) continue;
        if ([rawLine hasPrefix:@"active="]) {
            NSString* rest = [rawLine substringFromIndex:7];
            if (rest.length) {
                NSArray<NSString*>* parts = [rest componentsSeparatedByString:@"|"];
                if (parts.count >= 2) {
                    NSString* ident = decodeAsciiEscaped(parts[0]);
                    NSString* name = decodeAsciiEscaped(parts[1]);
                    if (ident.length && name.length) {
                        activeObj = @{@"identity": ident, @"name": name};
                    }
                }
            }
        } else if ([rawLine hasPrefix:@"pres="]) {
            NSString* rest = [rawLine substringFromIndex:5];
            NSArray<NSString*>* parts = [rest componentsSeparatedByString:@"|"];
            if (parts.count >= 4) {
                NSString* ident = decodeAsciiEscaped(parts[0]);
                NSString* name = decodeAsciiEscaped(parts[1]);
                BOOL readOnly = [parts[2] integerValue] != 0;
                NSInteger slideCount = MAX(0, [parts[3] integerValue]);
                if (ident.length && name.length) {
                    [presentations addObject:@{
                        @"identity": ident,
                        @"name": name,
                        @"readOnly": @(readOnly),
                        @"slideCount": @(slideCount)
                    }];
                }
            }
        }
    }

    const std::string currentSig = currentPresentationWindowSignature();
    if (currentSig != lastPublishedWindowSignature) {
        workspaceEmptyWindowRefreshes = 0;
    }
    lastPublishedWindowSignature = currentSig;
    if (presentations.count > 0) {
        workspaceEmptyWindowRefreshes = 0;
    }

    postWorkspaceUpdateBody(@{
        @"active": activeObj,
        @"presentations": presentations
    });
    return Ok;
}

std::int32_t acknowledgeWorkspaceCommand() {
    if (!activeWorkspaceCmd.active) return 0;
    activeWorkspaceCmd.pumpPending = false;
    return 1;
}

std::int32_t markActivationMatch(std::int32_t matchFlags) {
    (void)matchFlags;
    // Retained only for binary compatibility with older PPAMs; verified
    // activation requires ELPptBeginActivation / ELPptEndActivation with an
    // explicit per-call activation-context.txt from the active macro.
    return 0;
}

std::int32_t beginActivation() {
    if (!NSThread.isMainThread) return 0;
    inFlightActivation = {};
    const std::string dir = groupContainerDirectory();
    if (dir.empty()) return 0;
    const std::string ctxPath = dir + "/activation-context.txt";
    NSString* text = [NSString stringWithContentsOfFile:[NSString stringWithUTF8String:ctxPath.c_str()]
                                               encoding:NSUTF8StringEncoding
                                                  error:nil];
    unlink(ctxPath.c_str());
    const auto nowAbs = CFAbsoluteTimeGetCurrent();
    if (!expectedActivationCmd.active || nowAbs >= expectedActivationCmd.expiresAt ||
        !activeWorkspaceCmd.active || activeWorkspaceCmd.kind != "activate-equation" ||
        activeWorkspaceCmd.requestId != expectedActivationCmd.requestId) {
        return 0;
    }
    if (!text.length) return 0;

    std::string reqId;
    std::string actualIdentity;
    std::string actualInstanceToken;
    std::string actualName;
    std::int64_t actualSlideId = 0;
    std::int64_t actualSlideIndex = 0;
    std::int64_t actualShapeId = 0;
    bool fuzzy = false;

    for (NSString* rawLine in [text componentsSeparatedByCharactersInSet:NSCharacterSet.newlineCharacterSet]) {
        if (!rawLine.length) continue;
        NSRange eq = [rawLine rangeOfString:@"="];
        if (eq.location == NSNotFound || eq.location == 0) continue;
        NSString* key = [rawLine substringToIndex:eq.location];
        NSString* valText = [rawLine substringFromIndex:eq.location + 1];
        if ([key isEqualToString:@"requestId"]) {
            NSString* decoded = decodeAsciiEscaped(valText);
            if (decoded.length == 64 && decoded.UTF8String) reqId = decoded.UTF8String;
        } else if ([key isEqualToString:@"identity"]) {
            NSString* decoded = decodeAsciiEscaped(valText);
            if ([decoded hasPrefix:@"ppt:"] && decoded.UTF8String) actualIdentity = decoded.UTF8String;
        } else if ([key isEqualToString:@"instanceToken"]) {
            NSString* decoded = decodeAsciiEscaped(valText);
            if (decoded.length && decoded.UTF8String) {
                std::string tok = decoded.UTF8String;
                if (validInstanceToken(tok)) actualInstanceToken = std::move(tok);
            }
        } else if ([key isEqualToString:@"name"]) {
            NSString* decoded = decodeAsciiEscaped(valText);
            if (decoded.length && decoded.UTF8String) actualName = decoded.UTF8String;
        } else if ([key isEqualToString:@"slideId"]) {
            const auto parsed = valText.longLongValue;
            if (parsed > 0 && parsed <= INT32_MAX) actualSlideId = parsed;
        } else if ([key isEqualToString:@"slideIndex"]) {
            const auto parsed = valText.longLongValue;
            if (parsed > 0 && parsed <= 100000) actualSlideIndex = parsed;
        } else if ([key isEqualToString:@"shapeId"]) {
            const auto parsed = valText.longLongValue;
            if (parsed > 0 && parsed <= INT32_MAX) actualShapeId = parsed;
        } else if ([key isEqualToString:@"fuzzy"]) {
            fuzzy = ([valText integerValue] != 0);
        }
    }

    if (reqId.size() != 64 || reqId != expectedActivationCmd.requestId ||
        actualIdentity.empty() || actualInstanceToken.empty() ||
        actualSlideId <= 0 || actualShapeId <= 0) {
        return 0;
    }

    inFlightActivation.active = true;
    inFlightActivation.requestId = reqId;
    inFlightActivation.actualIdentity = std::move(actualIdentity);
    inFlightActivation.actualInstanceToken = std::move(actualInstanceToken);
    inFlightActivation.actualName = std::move(actualName);
    inFlightActivation.actualSlideId = actualSlideId;
    inFlightActivation.actualSlideIndex = actualSlideIndex;
    inFlightActivation.actualShapeId = actualShapeId;
    inFlightActivation.fuzzyMatch = fuzzy;
    inFlightActivation.expectedIdentity = expectedActivationCmd.identity;
    inFlightActivation.expectedSlideId = expectedActivationCmd.slideId;
    inFlightActivation.expectedShapeId = expectedActivationCmd.shapeId;
    inFlightActivation.expectedNativeSha256 = expectedActivationCmd.expectedNativeSha256;
    inFlightActivation.expiresAt = nowAbs + 5.0;
    return 1;
}

std::int32_t endActivation() {
    if (!NSThread.isMainThread) return 0;
    inFlightActivation = {};
    const std::string dir = groupContainerDirectory();
    if (!dir.empty()) unlink((dir + "/activation-context.txt").c_str());
    return 1;
}

HResult finishWorkspaceCommand(std::int32_t status) {
    if (!NSThread.isMainThread) return static_cast<HResult>(0x8001010eu);
    if (!activeWorkspaceCmd.active) return NoConnection;
    const std::string requestId = activeWorkspaceCmd.requestId;
    const std::string kind = activeWorkspaceCmd.kind;
    const std::string snapshotPath = activeWorkspaceCmd.snapshotPath;
    activeWorkspaceCmd = {};

    const std::string dir = groupContainerDirectory();
    if (!dir.empty()) {
        unlink((dir + "/workspace-cmd.txt").c_str());
    }

    if (kind == "capture-presentation") {
        if (status == 0 || snapshotPath.empty()) {
            if (!snapshotPath.empty()) unlink(snapshotPath.c_str());
            postWorkspaceResult(requestId, false, @"PowerPoint failed to save presentation snapshot", nil);
            return Unexpected;
        }
        int fd = open(snapshotPath.c_str(), O_RDONLY | O_CLOEXEC | O_NOFOLLOW);
        // Unlink the temporary path immediately so no file leaks even if
        // PowerPoint exits while the background queue finishes reading fd.
        unlink(snapshotPath.c_str());
        if (fd < 0) {
            postWorkspaceResult(requestId, false, @"PowerPoint failed to save presentation snapshot", nil);
            return Unexpected;
        }
        struct stat st{};
        if (fstat(fd, &st) != 0 || !S_ISREG(st.st_mode) || st.st_size <= 0) {
            close(fd);
            postWorkspaceResult(requestId, false, @"PowerPoint failed to save presentation snapshot", nil);
            return Unexpected;
        }
        const auto fileSize = static_cast<std::uint64_t>(st.st_size);
        if (fileSize > MaxSnapshotBytes) {
            close(fd);
            postWorkspaceResult(requestId, false, @"PowerPoint presentation snapshot exceeds 64 MiB limit", nil);
            return InvalidArgument;
        }
        const std::size_t expectedBytes = static_cast<std::size_t>(fileSize);
        const std::string hostId = ensureWorkspaceHostId();
        const std::uint64_t pollGen = workspacePollGeneration;
        dispatch_async(snapshotWorkQueue(), ^{
            @autoreleasepool {
                const bool onBackground = !NSThread.isMainThread;
                NSMutableData* snapshotBytes = [NSMutableData dataWithLength:expectedBytes];
                bool readOk = (snapshotBytes != nil);
                std::size_t totalRead = 0;
                auto* dst = static_cast<std::uint8_t*>(snapshotBytes.mutableBytes);
                while (readOk && totalRead < expectedBytes) {
                    ssize_t n = read(fd, dst + totalRead, expectedBytes - totalRead);
                    if (n < 0) {
                        if (errno == EINTR) continue;
                        readOk = false;
                        break;
                    }
                    if (n == 0) break;
                    totalRead += static_cast<std::size_t>(n);
                }
                if (readOk && totalRead == expectedBytes) {
                    std::uint8_t extra = 0;
                    if (read(fd, &extra, 1) > 0) readOk = false;
                }
                close(fd);
                if (!readOk || totalRead == 0 || totalRead != expectedBytes || totalRead > MaxSnapshotBytes) {
                    if (snapshotBytes.length) std::memset(snapshotBytes.mutableBytes, 0, snapshotBytes.length);
                    dispatch_async(dispatch_get_main_queue(), ^{
                        if (!workspacePollingActive || pollGen != workspacePollGeneration) return;
                        postWorkspaceResult(requestId, false, @"PowerPoint failed to read presentation snapshot", nil);
                    });
                    return;
                }
                if (onBackground) snapshotBgReads.fetch_add(1);
                NSString* b64 = [snapshotBytes base64EncodedStringWithOptions:0];
                std::memset(snapshotBytes.mutableBytes, 0, snapshotBytes.length);
                snapshotBytes = nil;
                NSData* jsonBody = nil;
                if (b64.length) {
                    NSDictionary* payload = @{
                        @"hostId": [NSString stringWithUTF8String:hostId.c_str()],
                        @"requestId": [NSString stringWithUTF8String:requestId.c_str()],
                        @"ok": @YES,
                        @"pptxBase64": b64
                    };
                    jsonBody = [NSJSONSerialization dataWithJSONObject:payload options:0 error:nil];
                }
                dispatch_async(dispatch_get_main_queue(), ^{
                    if (!workspacePollingActive || pollGen != workspacePollGeneration) return;
                    if (jsonBody.length) {
                        postWorkspaceResultJson(jsonBody);
                    } else {
                        postWorkspaceResult(requestId, false, @"PowerPoint failed to encode presentation snapshot", nil);
                    }
                });
            }
        });
        return Ok;
    }

    if (kind == "activate-equation") {
        inFlightActivation = {};
        if (expectedActivationCmd.active && expectedActivationCmd.requestId == requestId) {
            expectedActivationCmd = {};
        }
        if (!dir.empty()) unlink((dir + "/activation-context.txt").c_str());
    }
    postWorkspaceResult(requestId, status != 0, status != 0 ? nil : @"PowerPoint could not activate equation", nil);
    return status != 0 ? Ok : Unexpected;
}

std::uint32_t snapshotBackgroundReadCount() {
    return snapshotBgReads.load();
}

} // namespace ppt_bridge
