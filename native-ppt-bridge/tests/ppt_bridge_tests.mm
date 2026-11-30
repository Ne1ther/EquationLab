#include "ppt_bridge.hpp"
#include "ole_object_abi.hpp"
#include "interop_runtime.hpp"
#import <Foundation/Foundation.h>
#import <CoreFoundation/CoreFoundation.h>
#import <CoreGraphics/CoreGraphics.h>
#include <atomic>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <dlfcn.h>
#include <fstream>
#include <iterator>
#include <string>
#include <string_view>
#include <vector>

using namespace bridge_probe;

namespace {

void require(bool condition, const char* step) {
    std::printf("%s %s\n", condition ? "PASS" : "FAIL", step);
    std::fflush(stdout);
    if (!condition) std::exit(1);
}

template <class T>
T symbol(void* handle, const char* name) {
    return handle ? reinterpret_cast<T>(dlsym(handle, name)) : nullptr;
}

void* loadPptFramework(const char* name) {
    const std::string path = std::string("/Applications/Microsoft PowerPoint.app/Contents/Frameworks/") +
                             name + ".framework/Versions/A/" + name;
    return dlopen(path.c_str(), RTLD_NOW | RTLD_LOCAL);
}

struct ClientSite final : OleClientSite {
    ULong refs = 1;
    Storage* storage = nullptr;
    PersistStorage* persist = nullptr;
    int saves = 0;

    HResult QueryInterface(const Guid& iid, void** out) override {
        if (!out) return PointerError;
        *out = nullptr;
        if (!equal(iid, UnknownId) && !equal(iid, oleIid(0x118))) return NoInterface;
        *out = this;
        AddRef();
        return Ok;
    }
    ULong AddRef() override { return ++refs; }
    ULong Release() override { return --refs; }
    HResult SaveObject() override {
        ++saves;
        auto hr = persist->Save(storage, 1);
        if (hr != Ok) return hr;
        hr = storage->Commit(0);
        return hr == Ok ? persist->SaveCompleted(nullptr) : hr;
    }
    HResult GetMoniker(std::uint32_t, std::uint32_t, Unknown** out) override {
        if (out) *out = nullptr;
        return NotImplemented;
    }
    HResult GetContainer(Unknown** out) override {
        if (out) *out = nullptr;
        return NotImplemented;
    }
    HResult ShowObject() override { return Ok; }
    HResult OnShowWindow(std::int32_t) override { return Ok; }
    HResult RequestNewObjectLayout() override { return NotImplemented; }
};

class ForeignFactory final : public ClassFactory {
    std::atomic<ULong> refs_{1};
public:
    HResult QueryInterface(const Guid& iid, void** out) override {
        if (!out) return PointerError;
        *out = nullptr;
        if (!equal(iid, UnknownId) && !equal(iid, ClassFactoryId)) return NoInterface;
        *out = this;
        AddRef();
        return Ok;
    }
    ULong AddRef() override { return ++refs_; }
    ULong Release() override { return --refs_; }
    HResult CreateInstance(Unknown*, const Guid&, void** out) override {
        if (out) *out = nullptr;
        return NotImplemented;
    }
    HResult LockServer(std::int32_t) override { return Ok; }
};

std::string lastLaunchedUrl;
std::string lastPumpedMacro;

void captureLaunch(const char* url) {
    lastLaunchedUrl = url ? url : "";
}

void capturePump(const char* macro) {
    lastPumpedMacro = macro ? macro : "";
}

bool pumpRunLoopUntil(bool (*predicate)(), double timeoutSeconds = 5.0) {
    NSDate* deadline = [NSDate dateWithTimeIntervalSinceNow:timeoutSeconds];
    while ([NSDate.date compare:deadline] == NSOrderedAscending) {
        if (predicate()) return true;
        [NSRunLoop.currentRunLoop runMode:NSDefaultRunLoopMode beforeDate:[NSDate dateWithTimeIntervalSinceNow:0.02]];
    }
    return predicate();
}

std::vector<std::uint8_t> readStream(Storage* storage) {
    Stream* stream = nullptr;
    require(storage->OpenStream(u"Equation Native", nullptr, StorageReadExclusive, 0, &stream) == Ok && stream,
            "OpenStream Equation Native");
    StatStg stat{};
    require(stream->Stat(&stat, 1) == Ok && stat.size.value >= 29 && stat.size.value < 65536, "Equation Native size");
    std::vector<std::uint8_t> data(stat.size.value);
    ULong got = 0;
    require(stream->Read(data.data(), static_cast<ULong>(data.size()), &got) == Ok && got == data.size(),
            "Read Equation Native");
    stream->Release();
    return data;
}

void verifyPresentation(OleObject* obj, void* ole) {
    ViewObject2* view = nullptr;
    require(obj->QueryInterface(ViewObject2Id, reinterpret_cast<void**>(&view)) == Ok && view, "QI IViewObject2");
    SizeL extent{};
    require(view->GetExtent(1, -1, nullptr, &extent) == Ok && extent.width > 0 && extent.height > 0, "GetExtent");
    auto graphics = loadPptFramework("WLMGraphicsDevice");
    auto createDc = symbol<void* (*)(void*)>(graphics, "CreateCompatibleDC");
    auto deleteDc = symbol<std::int32_t (*)(void*)>(graphics, "DeleteDC");
    require(createDc && deleteDc, "Resolve WLMGraphicsDevice");
    void* dc = createDc(nullptr);
    require(dc != nullptr, "CreateCompatibleDC");
    const RectL bounds{0, 0, 120, 48};
    require(view->Draw(1, -1, nullptr, nullptr, nullptr, dc, &bounds, nullptr, nullptr, 0) == Ok, "IViewObject2.Draw");
    deleteDc(dc);
    view->Release();

    DataObject* data = nullptr;
    require(obj->QueryInterface(DataObjectId, reinterpret_cast<void**>(&data)) == Ok && data, "QI IDataObject");
    FormatEtc pict{3, nullptr, 1, -1, 32};
    StgMedium medium{};
    require(data->GetData(&pict, &medium) == Ok && medium.tymed == 32 && medium.handle, "GetData CF_METAFILEPICT");
    auto releaseMedium = symbol<void (*)(StgMedium*)>(ole, "ReleaseStgMedium");
    require(releaseMedium != nullptr, "ReleaseStgMedium");
    releaseMedium(&medium);
    data->Release();
}

std::string extractTicket(const std::string& url) {
    const std::string prefix = "equationlab://word-edit/";
    auto pos = url.find(prefix);
    if (pos == std::string::npos) return {};
    auto rest = url.substr(pos + prefix.size());
    auto q = rest.find('?');
    return q == std::string::npos ? rest : rest.substr(0, q);
}

NSDictionary* postJsonSync(const std::string& urlString, NSDictionary* body) {
    __block NSDictionary* result = nil;
    __block bool done = false;
    NSMutableURLRequest* req = [NSMutableURLRequest requestWithURL:[NSURL URLWithString:[NSString stringWithUTF8String:urlString.c_str()]]];
    req.HTTPMethod = @"POST";
    [req setValue:@"application/json" forHTTPHeaderField:@"Content-Type"];
    req.HTTPBody = [NSJSONSerialization dataWithJSONObject:body options:0 error:nil];
    [[NSURLSession.sharedSession dataTaskWithRequest:req completionHandler:^(NSData* data, NSURLResponse*, NSError*) {
        if (data) {
            id parsed = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
            if ([parsed isKindOfClass:NSDictionary.class]) result = parsed;
        }
        done = true;
    }] resume];
    NSDate* deadline = [NSDate dateWithTimeIntervalSinceNow:5.0];
    while (!done && [NSDate.date compare:deadline] == NSOrderedAscending) {
        [NSRunLoop.currentRunLoop runMode:NSDefaultRunLoopMode beforeDate:[NSDate dateWithTimeIntervalSinceNow:0.01]];
    }
    return result;
}

} // namespace

int main(int argc, char** argv) {
    @autoreleasepool {
        if (argc < 3) return 2;
        const std::string_view mode = argv[1];
        const char* bundleBinary = argv[2];

        auto kernel = loadPptFramework("WLMKernel");
        auto com = loadPptFramework("COMBase");
        auto ole = loadPptFramework("OLE");
        require(kernel && com && ole, "Load PowerPoint COM/OLE/WLM frameworks");

        auto wlmInit = symbol<void (*)()>(kernel, "WlmKernel_FrameworkInit");
        auto coInit = symbol<HResult (*)(void*, std::uint32_t)>(com, "CoInitializeEx");
        auto coUninit = symbol<void (*)()>(com, "CoUninitialize");
        require(wlmInit && coInit && coUninit, "Resolve WLM/COM init");
        wlmInit();
        require(coInit(nullptr, 2) >= 0, "CoInitializeEx");

        void* bridge = dlopen(bundleBinary, RTLD_NOW | RTLD_LOCAL);
        require(bridge != nullptr, "dlopen EquationLabPptBridge.bundle");

        auto initShipping = symbol<HResult (*)()>(bridge, "ELPptInitialize");
        auto testRegister = symbol<HResult (*)()>(bridge, "ELPptTestRegisterInProcess");
        auto testWriteReg = symbol<HResult (*)()>(bridge, "ELPptTestWriteRegistryEntries");
        auto testConfig = symbol<void (*)(const char*, void (*)(const char*), void (*)(const char*))>(bridge, "ELPptTestConfigureTransport");
        auto testStartInsert = symbol<HResult (*)()>(bridge, "ELPptTestStartInsert");
        auto testFinishInsert = symbol<HResult (*)(std::int32_t)>(bridge, "ELPptTestFinishInsert");
        auto testWriteReceipt = symbol<HResult (*)(const char*)>(bridge, "ELPptTestWriteStartupReceipt");
        auto testRevoke = symbol<HResult (*)()>(bridge, "ELPptTestRevokeFactory");
        auto regState = symbol<std::int32_t (*)()>(bridge, "ELPptRegistrationState");
        auto transportActive = symbol<std::int32_t (*)()>(bridge, "ELPptTransportActive");
        auto hasPending = symbol<std::int32_t (*)()>(bridge, "ELPptHasPendingInsert");
        auto widthPt100 = symbol<std::int32_t (*)()>(bridge, "ELPptPendingInsertWidthPt100");
        auto heightPt100 = symbol<std::int32_t (*)()>(bridge, "ELPptPendingInsertHeightPt100");
        auto ackPump = symbol<std::int32_t (*)()>(bridge, "ELPptAcknowledgePump");
        auto testStartWs = symbol<HResult (*)(const char*)>(bridge, "ELPptTestStartWorkspacePolling");
        auto testStopWs = symbol<void (*)()>(bridge, "ELPptTestStopWorkspacePolling");
        auto testNotifyWs = symbol<HResult (*)()>(bridge, "ELPptTestNotifyWorkspacePublished");
        auto ackWsCmd = symbol<std::int32_t (*)()>(bridge, "ELPptAckWorkspaceCommand");
        auto testFinishWsCmd = symbol<HResult (*)(std::int32_t)>(bridge, "ELPptTestFinishWorkspaceCommand");
        require(initShipping && testRegister && testWriteReg && testConfig && testStartInsert &&
                testFinishInsert && testWriteReceipt && testRevoke && regState && transportActive && hasPending &&
                widthPt100 && heightPt100 && ackPump && testStartWs && testStopWs && testNotifyWs && ackWsCmd && testFinishWsCmd,
                "Resolve exported C symbols");

        if (mode == "--build-registry") {
            require(testWriteReg() == Ok, "Write DSMT4 ProgID/CLSID registry entries");
            auto finalize = symbol<std::int32_t (*)()>(kernel, "RegFinalize");
            require(finalize && finalize() == 0, "WLM RegFinalize");
            coUninit();
            return 0;
        }

        // Verify shipping entrypoint refuses non-PowerPoint process.
        require(initShipping() == static_cast<HResult>(0x80070005u), "ELPptInitialize refuses non-PowerPoint host");

        if (mode == "--stock") {
            // Without EquationLab.reg, HKCR writes are denied, yet factory still registers in edit-only state (2).
            require(testRegister() == Ok, "Register factory in stock registry mode");
            require(regState() == 2, "RegistrationState is 2 (edit-only) when EquationLab.reg is absent");
            require(testRevoke() == Ok, "Revoke factory");
            coUninit();
            return 0;
        }

        if (mode == "--full") {
            require(argc >= 5, "Provide baseUrl and receiptDir for --full");
            const std::string baseUrl = argv[3];
            const std::string receiptDir = argv[4];

            auto registerClass = symbol<HResult (*)(const Guid&, Unknown*, std::uint32_t, std::uint32_t, std::uint32_t*)>(com, "CoRegisterClassObject");
            auto revokeClass = symbol<HResult (*)(std::uint32_t)>(com, "CoRevokeClassObject");
            auto getClass = symbol<HResult (*)(const Guid&, std::uint32_t, void*, const Guid&, void**)>(com, "CoGetClassObject");
            auto createLockBytes = symbol<HResult (*)(void*, std::int32_t, LockBytes**)>(ole, "CreateILockBytesOnHGlobal");
            auto createDocfile = symbol<HResult (*)(LockBytes*, std::uint32_t, std::uint32_t, Storage**)>(ole, "StgCreateDocfileOnILockBytes");
            auto oleCreate = symbol<HResult (*)(const Guid&, const Guid&, std::uint32_t, FormatEtc*, OleClientSite*, Storage*, void**)>(ole, "OleCreate");
            auto oleSave = symbol<HResult (*)(PersistStorage*, Storage*, std::int32_t)>(ole, "OleSave");
            auto oleLoad = symbol<HResult (*)(Storage*, const Guid&, OleClientSite*, void**)>(ole, "OleLoad");
            require(registerClass && revokeClass && getClass && createLockBytes && createDocfile && oleCreate && oleSave && oleLoad,
                    "Resolve COM/OLE runtime functions");

            // 1. Conflict refusal when foreign factory owns CLSID.
            ForeignFactory foreign;
            std::uint32_t foreignCookie = 0;
            require(registerClass(MathTypeWindowsClassId, &foreign, 0x15, 1, &foreignCookie) == Ok, "Register foreign factory");
            require(testRegister() == static_cast<HResult>(0x800401fbu), "Bridge refuses foreign factory conflict");
            ClassFactory* current = nullptr;
            require(getClass(MathTypeWindowsClassId, 1, nullptr, ClassFactoryId, reinterpret_cast<void**>(&current)) == Ok && current == &foreign,
                    "Foreign factory remains untouched");
            current->Release();
            require(revokeClass(foreignCookie) == Ok, "Revoke foreign factory");

            // 2. Register bridge with preloaded EquationLab.reg -> state == 1.
            testConfig(baseUrl.c_str(), &captureLaunch, &capturePump);
            require(testRegister() == Ok, "Register EquationLabPptBridge factory");
            require(regState() == 1, "RegistrationState is 1 (full insert+edit with preloaded .reg)");

            // 3. Receipt writing into temp directory.
            require(testWriteReceipt(receiptDir.c_str()) == Ok, "Write startup receipt JSON");
            NSData* receiptBytes = [NSData dataWithContentsOfFile:[NSString stringWithFormat:@"%s/startup-receipt.json", receiptDir.c_str()]];
            NSDictionary* receiptJson = receiptBytes ? [NSJSONSerialization JSONObjectWithData:receiptBytes options:0 error:nil] : nil;
            require([receiptJson[@"schema"] isEqualToString:@"equationlab.ppt-native-startup-receipt.v1"] &&
                    [receiptJson[@"registrationState"] intValue] == 1 &&
                    [receiptJson[@"progIdResolved"] boolValue] &&
                    ((NSString*)receiptJson[@"helperSha256"]).length == 64,
                    "Validate startup receipt contents");

            // 4. Live Insert round-trip against real local Node server.
            lastLaunchedUrl.clear();
            lastPumpedMacro.clear();
            require(testStartInsert() == Ok, "Start PowerPoint live insert session");
            require(pumpRunLoopUntil([]() { return !lastLaunchedUrl.empty(); }), "Receive editor launch URL for insert");
            const std::string insertTicket = extractTicket(lastLaunchedUrl);
            require(insertTicket.size() == 64, "Extract 64-hex insert ticket");

            NSDictionary* completeReply = postJsonSync(baseUrl + "/test-complete-insert", @{@"ticket": [NSString stringWithUTF8String:insertTicket.c_str()]});
            require([completeReply[@"ok"] boolValue], "Complete insert session on local server");

            require(pumpRunLoopUntil([]() { return !lastPumpedMacro.empty(); }), "Receive PowerPoint macro pump callback");
            require(lastPumpedMacro == "EquationLabPowerPoint.ppam!EquationLabPptRibbon.ELPptCompletePendingInsert",
                    "Macro pump targets EquationLabPowerPoint.ppam!EquationLabPptRibbon.ELPptCompletePendingInsert");
            require(ackPump() == 1 && hasPending() == 1, "Pending insert is staged and pump acknowledged");
            require(widthPt100() > 100 && heightPt100() > 100, "Staged insert reports positive dimensions");

            LockBytes* lock = nullptr;
            Storage* storage = nullptr;
            require(createLockBytes(nullptr, 1, &lock) == Ok && createDocfile(lock, StorageCreateReadWriteExclusive, 0, &storage) == Ok,
                    "Create in-memory IStorage for inserted OLE");

            OleObject* inserted = nullptr;
            require(oleCreate(MathTypeWindowsClassId, OleObjectId, 1, nullptr, nullptr, storage, reinterpret_cast<void**>(&inserted)) == Ok && inserted,
                    "OleCreate consumes staged PowerPoint insert");
            require(hasPending() == 0, "Staged insert consumed once");
            auto freeTaskMem = symbol<void (*)(void*)>(com, "CoTaskMemFree");
            require(freeTaskMem != nullptr, "Resolve CoTaskMemFree");
            OleChar* fullType = nullptr;
            OleChar* shortType = nullptr;
            OleChar* appType = nullptr;
            require(inserted->GetUserType(1, &fullType) == Ok && fullType && std::u16string_view(fullType) == u"MathType 6.0 Equation",
                    "GetUserType(FULL) returns MathType 6.0 Equation");
            require(inserted->GetUserType(2, &shortType) == Ok && shortType && std::u16string_view(shortType) == u"Equation",
                    "GetUserType(SHORT) returns Equation");
            require(inserted->GetUserType(3, &appType) == Ok && appType && std::u16string_view(appType) == u"MathType",
                    "GetUserType(APPNAME) returns MathType");
            freeTaskMem(fullType);
            freeTaskMem(shortType);
            freeTaskMem(appType);
            verifyPresentation(inserted, ole);

            PersistStorage* persist = nullptr;
            require(inserted->QueryInterface(PersistStorageId, reinterpret_cast<void**>(&persist)) == Ok && persist, "QI IPersistStorage");
            require(oleSave(persist, storage, 1) == Ok && persist->SaveCompleted(nullptr) == Ok, "OleSave inserted equation");
            require(storage->Commit(0) == Ok, "Commit inserted storage");
            // Dump full OLE CFB bytes for byte-exact MathType compatibility check.
            {
                StatStg lockStat{};
                require(lock->Stat(&lockStat, 1) == Ok && lockStat.size.value >= 1536, "Read inserted OLE CFB size");
                std::vector<std::uint8_t> cfbBytes(static_cast<std::size_t>(lockStat.size.value));
                ULong cfbRead = 0;
                require(lock->ReadAt(ULargeInteger{0}, cfbBytes.data(), static_cast<ULong>(cfbBytes.size()), &cfbRead) == Ok &&
                        cfbRead == cfbBytes.size(), "Read inserted OLE CFB bytes");
                std::ofstream out(receiptDir + "/inserted-ole.bin", std::ios::binary);
                out.write(reinterpret_cast<const char*>(cfbBytes.data()), static_cast<std::streamsize>(cfbBytes.size()));
                require(out.good(), "Write inserted-ole.bin for compatibility check");
            }
            lock->Release();
            const auto initialNative = readStream(storage);
            require(testFinishInsert(1) == Ok, "Finish insert and send native-ack");
            static std::string watchedBaseUrl;
            static std::string watchedTicket;
            watchedBaseUrl = baseUrl;
            watchedTicket = insertTicket;
            require(pumpRunLoopUntil([]() {
                NSDictionary* st = postJsonSync(watchedBaseUrl + "/test-status", @{@"ticket": [NSString stringWithUTF8String:watchedTicket.c_str()]});
                return [st[@"state"] isEqualToString:@"committed"];
            }, 5.0), "Server observed insert native-ack committed");

            inserted->Close(1);
            persist->Release();
            inserted->Release();

            // 5. Live Edit + Cancel round-trip on the SAME OLE storage.
            ClientSite site;
            site.storage = storage;
            OleObject* loaded = nullptr;
            require(oleLoad(storage, OleObjectId, &site, reinterpret_cast<void**>(&loaded)) == Ok && loaded, "OleLoad saved equation");
            require(loaded->QueryInterface(PersistStorageId, reinterpret_cast<void**>(&site.persist)) == Ok, "QI loaded IPersistStorage");

            // 5a. Cancel leaves object clean and unmodified.
            lastLaunchedUrl.clear();
            require(loaded->DoVerb(0, nullptr, &site, 0, nullptr, nullptr) == Ok, "DoVerb(0) opens edit session for cancel");
            require(pumpRunLoopUntil([]() { return !lastLaunchedUrl.empty(); }), "Receive editor launch URL for cancel");
            const std::string cancelTicket = extractTicket(lastLaunchedUrl);
            NSDictionary* cancelReply = postJsonSync(baseUrl + "/api/native-cancel", @{@"ticket": [NSString stringWithUTF8String:cancelTicket.c_str()]});
            require([cancelReply[@"state"] isEqualToString:@"cancelled"], "Cancel edit session on server");
            static std::int32_t (*watchedActive)() = nullptr;
            watchedActive = transportActive;
            require(pumpRunLoopUntil([]() { return watchedActive() == 0; }, 5.0), "Wait for cancel poll completion");
            require(site.saves == 0 && site.persist->IsDirty() == 1 && readStream(storage) == initialNative,
                    "Cancel triggers zero SaveObject and preserves exact Equation Native");

            // 5b. Edit updates in place via SaveObject and acknowledges.
            lastLaunchedUrl.clear();
            require(loaded->DoVerb(0, nullptr, &site, 0, nullptr, nullptr) == Ok, "DoVerb(0) opens edit session for update");
            require(pumpRunLoopUntil([]() { return !lastLaunchedUrl.empty(); }), "Receive editor launch URL for edit");
            const std::string editTicket = extractTicket(lastLaunchedUrl);
            require(editTicket != cancelTicket, "New edit session received fresh ticket");
            NSDictionary* editComplete = postJsonSync(baseUrl + "/test-complete-edit", @{@"ticket": [NSString stringWithUTF8String:editTicket.c_str()]});
            require([editComplete[@"ok"] boolValue], "Complete edit session on local server");

            static ClientSite* watchedSite = nullptr;
            watchedSite = &site;
            require(pumpRunLoopUntil([]() { return watchedSite->saves == 1; }), "In-place SaveObject triggered exactly once");
            require(site.persist->IsDirty() == 1, "Object clean after SaveCompleted");
            const auto updatedNative = readStream(storage);
            require(updatedNative != initialNative, "Equation Native updated in place");
            verifyPresentation(loaded, ole);
            watchedTicket = editTicket;
            require(pumpRunLoopUntil([]() {
                NSDictionary* st = postJsonSync(watchedBaseUrl + "/test-status", @{@"ticket": [NSString stringWithUTF8String:watchedTicket.c_str()]});
                return [st[@"state"] isEqualToString:@"committed"];
            }, 5.0), "Server observed edit native-ack committed");

            loaded->Close(1);
            site.persist->Release();
            loaded->Release();
            storage->Release();

            // 6. PowerPoint Workspace Discovery, Snapshot Capture & Equation Activation round-trip.
            require(testStartWs(receiptDir.c_str()) == Ok, "Start PowerPoint workspace polling");
            {
                // Write ASCII-escaped workspace-state.txt with Chinese filename.
                const std::string statePath = receiptDir + "/workspace-state.txt";
                std::ofstream wsOut(statePath, std::ios::binary);
                wsOut << "active=ppt:/tmp/\\u6d4b\\u8bd5.pptx|\\u6d4b\\u8bd5.pptx\n";
                wsOut << "pres=ppt:/tmp/\\u6d4b\\u8bd5.pptx|\\u6d4b\\u8bd5.pptx|0|3\n";
                wsOut.close();
                require(testNotifyWs() == Ok, "Notify workspace state published");
            }
            require(pumpRunLoopUntil([]() {
                NSDictionary* st = postJsonSync(watchedBaseUrl + "/api/ppt-workspace-status", @{});
                NSArray* list = st[@"presentations"];
                return [st[@"connected"] boolValue] && list.count == 1 &&
                       [list[0][@"name"] isEqualToString:@"测试.pptx"] &&
                       [list[0][@"slideCount"] intValue] == 3;
            }, 5.0), "Server observed PowerPoint workspace status with Unicode filename");

            // 6a. Trigger /api/ppt-document-open asynchronously, simulate VBA SaveCopyAs, verify snapshot cleanup & inspectPptx result.
            NSDictionary* sampleReply = postJsonSync(baseUrl + "/test-sample-pptx", @{});
            NSData* samplePptx = [[NSData alloc] initWithBase64EncodedString:sampleReply[@"pptxBase64"] options:0];
            require(samplePptx.length > 100, "Fetch sample PPTX fixture");
            lastPumpedMacro.clear();
            __block NSDictionary* openResult = nil;
            __block bool openDone = false;
            {
                NSMutableURLRequest* req = [NSMutableURLRequest requestWithURL:[NSURL URLWithString:[NSString stringWithFormat:@"%s/api/ppt-document-open", baseUrl.c_str()]]];
                req.HTTPMethod = @"POST";
                [req setValue:@"application/json" forHTTPHeaderField:@"Content-Type"];
                req.HTTPBody = [NSJSONSerialization dataWithJSONObject:@{@"identity": @"ppt:/tmp/测试.pptx"} options:0 error:nil];
                [[NSURLSession.sharedSession dataTaskWithRequest:req completionHandler:^(NSData* data, NSURLResponse*, NSError*) {
                    if (data) openResult = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
                    openDone = true;
                }] resume];
            }
            require(pumpRunLoopUntil([]() { return lastPumpedMacro == "EquationLabPowerPoint.ppam!EquationLabPptRibbon.ELPptRunWorkspaceCommand"; }, 5.0),
                    "Receive ELPptRunWorkspaceCommand macro pump for capture-presentation");
            require(ackWsCmd() == 1, "Acknowledge workspace capture command");
            NSString* cmdText = [NSString stringWithContentsOfFile:[NSString stringWithFormat:@"%s/workspace-cmd.txt", receiptDir.c_str()]
                                                          encoding:NSUTF8StringEncoding error:nil];
            require([cmdText containsString:@"kind=capture-presentation"], "workspace-cmd.txt specifies capture-presentation");
            NSString* snapPath = nil;
            for (NSString* line in [cmdText componentsSeparatedByCharactersInSet:NSCharacterSet.newlineCharacterSet]) {
                if ([line hasPrefix:@"snapshotPath="]) snapPath = [line substringFromIndex:13];
            }
            require(snapPath.length > 0 && [samplePptx writeToFile:snapPath atomically:YES], "Write simulated SaveCopyAs snapshot");
            require(testFinishWsCmd(1) == Ok, "Finish workspace capture command");
            require(![NSFileManager.defaultManager fileExistsAtPath:snapPath], "Bridge immediately deletes temp snapshot file");
            require(pumpRunLoopUntil([]() { return false; }, 0.05) || true, "Pump runloop");
            {
                NSDate* deadline = [NSDate dateWithTimeIntervalSinceNow:5.0];
                while (!openDone && [NSDate.date compare:deadline] == NSOrderedAscending) {
                    [NSRunLoop.currentRunLoop runMode:NSDefaultRunLoopMode beforeDate:[NSDate dateWithTimeIntervalSinceNow:0.02]];
                }
            }
            require(openDone && [openResult[@"ok"] boolValue] && ((NSArray*)openResult[@"objects"]).count == 1 &&
                    [openResult[@"objects"][0][@"shapeId"] intValue] == 42 &&
                    [openResult[@"objects"][0][@"latex"] isEqualToString:@"a^{2}+b^{2}=c^{2}"],
                    "ppt-document-open returns parsed slide equation from live bridge snapshot");

            // 6b. Trigger /api/ppt-equation-activate asynchronously and verify command file + completion.
            lastPumpedMacro.clear();
            __block NSDictionary* activateResult = nil;
            __block bool activateDone = false;
            {
                NSMutableURLRequest* req = [NSMutableURLRequest requestWithURL:[NSURL URLWithString:[NSString stringWithFormat:@"%s/api/ppt-equation-activate", baseUrl.c_str()]]];
                req.HTTPMethod = @"POST";
                [req setValue:@"application/json" forHTTPHeaderField:@"Content-Type"];
                req.HTTPBody = [NSJSONSerialization dataWithJSONObject:@{
                    @"identity": @"ppt:/tmp/测试.pptx",
                    @"slideIndex": @1,
                    @"shapeId": @42,
                    @"shapeName": @"Equation 1"
                } options:0 error:nil];
                [[NSURLSession.sharedSession dataTaskWithRequest:req completionHandler:^(NSData* data, NSURLResponse*, NSError*) {
                    if (data) activateResult = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
                    activateDone = true;
                }] resume];
            }
            require(pumpRunLoopUntil([]() { return lastPumpedMacro == "EquationLabPowerPoint.ppam!EquationLabPptRibbon.ELPptRunWorkspaceCommand"; }, 5.0),
                    "Receive ELPptRunWorkspaceCommand macro pump for activate-equation");
            require(ackWsCmd() == 1, "Acknowledge workspace activate command");
            NSString* actCmdText = [NSString stringWithContentsOfFile:[NSString stringWithFormat:@"%s/workspace-cmd.txt", receiptDir.c_str()]
                                                             encoding:NSUTF8StringEncoding error:nil];
            require([actCmdText containsString:@"kind=activate-equation"] &&
                    [actCmdText containsString:@"slideIndex=1"] &&
                    [actCmdText containsString:@"shapeId=42"] &&
                    [actCmdText containsString:@"shapeName=Equation 1"],
                    "workspace-cmd.txt carries exact activate-equation parameters");
            require(testFinishWsCmd(1) == Ok, "Finish workspace activate command");
            {
                NSDate* deadline = [NSDate dateWithTimeIntervalSinceNow:5.0];
                while (!activateDone && [NSDate.date compare:deadline] == NSOrderedAscending) {
                    [NSRunLoop.currentRunLoop runMode:NSDefaultRunLoopMode beforeDate:[NSDate dateWithTimeIntervalSinceNow:0.02]];
                }
            }
            require(activateDone && [activateResult[@"ok"] boolValue], "ppt-equation-activate resolves ok");
            testStopWs();

            require(testRevoke() == Ok, "Revoke factory cleanly");
            coUninit();
            std::printf("PASS all PowerPoint native bridge lifecycle tests\n");
            return 0;
        }
        return 2;
    }
}
