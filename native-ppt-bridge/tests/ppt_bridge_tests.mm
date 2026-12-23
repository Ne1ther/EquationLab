#include "ppt_bridge.hpp"
#include "ole_object_abi.hpp"
#include "interop_runtime.hpp"
#import <Foundation/Foundation.h>
#import <CoreFoundation/CoreFoundation.h>
#import <CoreGraphics/CoreGraphics.h>
#include <CommonCrypto/CommonDigest.h>
#include <atomic>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <dlfcn.h>
#include <fstream>
#include <fcntl.h>
#include <iterator>
#include <string>
#include <string_view>
#include <unistd.h>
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
    HResult forcedSaveResult = Ok;
    bool skipPersistOnFailure = false;
    bool handsOffAfterSave = false;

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
        if (forcedSaveResult < 0 && skipPersistOnFailure) return forcedSaveResult;
        auto hr = persist->Save(storage, 1);
        if (hr != Ok) {
            if (handsOffAfterSave) persist->HandsOffStorage();
            return hr;
        }
        if (forcedSaveResult < 0) {
            if (handsOffAfterSave) persist->HandsOffStorage();
            return forcedSaveResult;
        }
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

struct TestViewSink final : AdviseSink {
    ULong refs = 1;
    int viewChanges = 0;
    HResult QueryInterface(const Guid& iid, void** out) override {
        if (!out) return PointerError;
        *out = nullptr;
        if (!equal(iid, UnknownId) && !equal(iid, oleIid(0x10f))) return NoInterface;
        *out = this;
        AddRef();
        return Ok;
    }
    ULong AddRef() override { return ++refs; }
    ULong Release() override { return --refs; }
    void OnDataChange(FormatEtc*, StgMedium*) override {}
    void OnViewChange(std::uint32_t, std::int32_t) override { ++viewChanges; }
    void OnRename(Unknown*) override {}
    void OnSave() override {}
    void OnClose() override {}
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
        auto testMarkAct = symbol<std::int32_t (*)(std::int32_t)>(bridge, "ELPptTestMarkActivationMatch");
        auto testBeginAct = symbol<std::int32_t (*)()>(bridge, "ELPptTestBeginActivation");
        auto testEndAct = symbol<std::int32_t (*)()>(bridge, "ELPptTestEndActivation");
        auto testLiveObjects = symbol<std::uint32_t (*)()>(bridge, "ELPptTestLiveObjectCount");
        auto testSnapBgReads = symbol<std::uint32_t (*)()>(bridge, "ELPptTestSnapshotBackgroundReads");
        require(initShipping && testRegister && testWriteReg && testConfig && testStartInsert &&
                testFinishInsert && testWriteReceipt && testRevoke && regState && transportActive && hasPending &&
                widthPt100 && heightPt100 && ackPump && testStartWs && testStopWs && testNotifyWs && ackWsCmd &&
                testFinishWsCmd && testMarkAct && testBeginAct && testEndAct && testLiveObjects && testSnapBgReads,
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

            // 4. Fix #4: Legacy PPAM without bound insert-target.txt (or missing instanceToken) is strictly refused before opening any ticket.
            lastLaunchedUrl.clear();
            lastPumpedMacro.clear();
            require(testStartInsert() == InvalidArgument && transportActive() == 0 && lastLaunchedUrl.empty(),
                    "Fix #4 refuse insert request without bound insert-target.txt");
            {
                const std::string targetFile = receiptDir + "/insert-target.txt";
                std::ofstream tOut(targetFile, std::ios::binary);
                tOut << "identity=ppt:/tmp/legacy.pptx\n";
                tOut << "name=legacy.pptx\n";
                tOut << "slideId=256\n";
                tOut.close();
                require(testStartInsert() == InvalidArgument && transportActive() == 0 && lastLaunchedUrl.empty(),
                        "Fix #4 refuse insert request without runtime instanceToken");
            }

            // 4b. Live Insert round-trip against real local Node server with bound target + runtime instanceToken.
            {
                const std::string targetFile = receiptDir + "/insert-target.txt";
                std::ofstream tOut(targetFile, std::ios::binary);
                tOut << "identity=ppt:/tmp/initial-deck.pptx\n";
                tOut << "instanceToken=inst-1-100\n";
                tOut << "name=initial-deck.pptx\n";
                tOut << "slideId=256\n";
                tOut << "slideIndex=1\n";
                tOut << "slideWidthPt100=96000\n";
                tOut << "slideHeightPt100=54000\n";
                tOut.close();
            }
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
            NSDictionary* polls = postJsonSync(baseUrl + "/test-poll", @{});
            require([polls[@"legacyRetried"] boolValue], "Retry rejected waitMs with a legacy short poll");
            require([polls[@"modernWait"] boolValue], "Use bounded waitMs again on the next edit");

            loaded->Close(1);
            site.persist->Release();
            loaded->Release();
            require(testLiveObjects() == 0, "Zero live equation objects after normal edit");

            // 5c. P0-5: SaveObject failure without host notifications rolls back state, sends failed ack, and cleans up session/refs.
            {
                ClientSite failSite;
                failSite.storage = storage;
                failSite.forcedSaveResult = Unexpected;
                failSite.skipPersistOnFailure = true;
                OleObject* failObj = nullptr;
                require(oleLoad(storage, OleObjectId, &failSite, reinterpret_cast<void**>(&failObj)) == Ok && failObj, "OleLoad for P0-5 clean failure");
                require(failObj->QueryInterface(PersistStorageId, reinterpret_cast<void**>(&failSite.persist)) == Ok, "QI persist for P0-5 clean failure");
                SizeL extBefore{};
                require(failObj->GetExtent(1, &extBefore) == Ok, "GetExtent before failed save");
                lastLaunchedUrl.clear();
                require(failObj->DoVerb(0, nullptr, &failSite, 0, nullptr, nullptr) == Ok, "DoVerb for P0-5 clean failure");
                require(pumpRunLoopUntil([]() { return !lastLaunchedUrl.empty(); }), "Receive ticket for P0-5 clean failure");
                const std::string failTicket = extractTicket(lastLaunchedUrl);
                NSDictionary* failComplete = postJsonSync(baseUrl + "/test-complete-edit", @{@"ticket": [NSString stringWithUTF8String:failTicket.c_str()]});
                require([failComplete[@"ok"] boolValue], "Complete edit on server for P0-5 clean failure");
                static ClientSite* watchedFailSite = nullptr;
                watchedFailSite = &failSite;
                require(pumpRunLoopUntil([]() { return watchedFailSite->saves == 1 && watchedActive() == 0; }, 5.0),
                        "SaveObject failure ran once and retired transport");
                watchedTicket = failTicket;
                require(pumpRunLoopUntil([]() {
                    NSDictionary* st = postJsonSync(watchedBaseUrl + "/test-status", @{@"ticket": [NSString stringWithUTF8String:watchedTicket.c_str()]});
                    return [st[@"state"] isEqualToString:@"failed"];
                }, 5.0), "P0-5 clean rollback failure acked as failed");
                SizeL extAfter{};
                require(failObj->GetExtent(1, &extAfter) == Ok && extAfter.width == extBefore.width && extAfter.height == extBefore.height,
                        "P0-5 clean failure rolled back extent");
                require(failSite.persist->IsDirty() == 1 && readStream(storage) == updatedNative,
                        "P0-5 clean failure restored clean dirty state and preserved storage");
                require(failObj->Close(0) == Ok && failSite.saves == 1, "P0-5 Close(0) succeeds cleanly without re-saving");
                failSite.persist->Release();
                failObj->Release();
                require(failSite.refs == 1 && testLiveObjects() == 0, "P0-5 clean failure leaked zero sessions or EquationObject refs");
            }

            // 5d. P0-5: SaveObject failure AFTER notifying view sink rolls back memory, sends uncertain->unconfirmed, and leaks zero refs.
            {
                ClientSite notifySite;
                notifySite.storage = storage;
                notifySite.forcedSaveResult = Unexpected;
                notifySite.skipPersistOnFailure = true;
                OleObject* notifyObj = nullptr;
                require(oleLoad(storage, OleObjectId, &notifySite, reinterpret_cast<void**>(&notifyObj)) == Ok && notifyObj, "OleLoad for P0-5 uncertain failure");
                require(notifyObj->QueryInterface(PersistStorageId, reinterpret_cast<void**>(&notifySite.persist)) == Ok, "QI persist for P0-5 uncertain failure");
                ViewObject2* notifyView = nullptr;
                require(notifyObj->QueryInterface(ViewObject2Id, reinterpret_cast<void**>(&notifyView)) == Ok && notifyView, "QI IViewObject2 for P0-5 uncertain");
                TestViewSink viewSink;
                require(notifyView->SetAdvise(1, 0, &viewSink) == Ok, "Attach view advise sink for P0-5 uncertain");
                lastLaunchedUrl.clear();
                require(notifyObj->DoVerb(0, nullptr, &notifySite, 0, nullptr, nullptr) == Ok, "DoVerb for P0-5 uncertain failure");
                require(pumpRunLoopUntil([]() { return !lastLaunchedUrl.empty(); }), "Receive ticket for P0-5 uncertain failure");
                const std::string uncTicket = extractTicket(lastLaunchedUrl);
                NSDictionary* uncComplete = postJsonSync(baseUrl + "/test-complete-edit", @{@"ticket": [NSString stringWithUTF8String:uncTicket.c_str()]});
                require([uncComplete[@"ok"] boolValue], "Complete edit on server for P0-5 uncertain failure");
                static ClientSite* watchedUncSite = nullptr;
                watchedUncSite = &notifySite;
                require(pumpRunLoopUntil([]() { return watchedUncSite->saves == 1 && watchedActive() == 0; }, 5.0),
                        "SaveObject uncertain failure ran once and retired transport");
                watchedTicket = uncTicket;
                require(pumpRunLoopUntil([]() {
                    NSDictionary* st = postJsonSync(watchedBaseUrl + "/test-status", @{@"ticket": [NSString stringWithUTF8String:watchedTicket.c_str()]});
                    return [st[@"state"] isEqualToString:@"unconfirmed"];
                }, 5.0), "P0-5 host-notified SaveObject failure acked as uncertain -> unconfirmed");
                require(viewSink.viewChanges == 1 && notifySite.persist->IsDirty() == 1 && readStream(storage) == updatedNative,
                        "P0-5 uncertain failure notified sink yet rolled back in-memory dirty/native state");
                require(notifyObj->Close(0) == Ok && notifySite.saves == 1, "P0-5 Close(0) after uncertain failure succeeds cleanly");
                notifyView->Release();
                notifySite.persist->Release();
                notifyObj->Release();
                require(viewSink.refs == 1 && notifySite.refs == 1 && testLiveObjects() == 0,
                        "P0-5 uncertain failure leaked zero sessions, sinks, or EquationObject refs");
            }

            // 5d2. Fix #6: Touching source storage (metadata stream / SetClass) then failing Save + HandsOffStorage with ZERO advise sinks must report uncertain -> unconfirmed.
            {
                struct PartialTouchStorage final : Storage {
                    ULong refs = 1;
                    Storage* inner = nullptr;
                    bool failNativeCreate = false;
                    HResult QueryInterface(const Guid& iid, void** out) override {
                        if (!out) return PointerError;
                        *out = nullptr;
                        if (equal(iid, UnknownId) || equal(iid, oleIid(0x0b))) { *out = this; AddRef(); return Ok; }
                        return inner ? inner->QueryInterface(iid, out) : NoInterface;
                    }
                    ULong AddRef() override { return ++refs; }
                    ULong Release() override { return --refs; }
                    HResult CreateStream(const OleChar* name, std::uint32_t m, std::uint32_t r1, std::uint32_t r2, Stream** out) override {
                        if (failNativeCreate && name && std::u16string_view(name) == u"Equation Native") return Unexpected;
                        return inner->CreateStream(name, m, r1, r2, out);
                    }
                    HResult OpenStream(const OleChar* name, void* r1, std::uint32_t m, std::uint32_t r2, Stream** out) override { return inner->OpenStream(name, r1, m, r2, out); }
                    HResult CreateStorage(const OleChar* n, std::uint32_t m, std::uint32_t r1, std::uint32_t r2, Storage** out) override { return inner->CreateStorage(n, m, r1, r2, out); }
                    HResult OpenStorage(const OleChar* n, Storage* p, std::uint32_t m, OleChar** s, std::uint32_t r, Storage** out) override { return inner->OpenStorage(n, p, m, s, r, out); }
                    HResult CopyTo(std::uint32_t c, const Guid* g, OleChar** s, Storage* d) override { return inner->CopyTo(c, g, s, d); }
                    HResult MoveElementTo(const OleChar* n, Storage* d, const OleChar* nn, std::uint32_t f) override { return inner->MoveElementTo(n, d, nn, f); }
                    HResult Commit(std::uint32_t f) override { return inner->Commit(f); }
                    HResult Revert() override { return inner->Revert(); }
                    HResult EnumElements(std::uint32_t r1, void* r2, std::uint32_t r3, EnumStatStg** out) override { return inner->EnumElements(r1, r2, r3, out); }
                    HResult DestroyElement(const OleChar* n) override { return inner->DestroyElement(n); }
                    HResult RenameElement(const OleChar* o, const OleChar* n) override { return inner->RenameElement(o, n); }
                    HResult SetElementTimes(const OleChar* n, const FileTime* c, const FileTime* a, const FileTime* m) override { return inner->SetElementTimes(n, c, a, m); }
                    HResult SetClass(const Guid& id) override { return inner->SetClass(id); }
                    HResult SetStateBits(std::uint32_t b, std::uint32_t m) override { return inner->SetStateBits(b, m); }
                    HResult Stat(StatStg* st, std::uint32_t f) override { return inner->Stat(st, f); }
                };
                PartialTouchStorage wrapped;
                wrapped.inner = storage;
                ClientSite handsOffSite;
                handsOffSite.storage = &wrapped;
                handsOffSite.forcedSaveResult = Unexpected;
                handsOffSite.handsOffAfterSave = true;
                OleObject* hoObj = nullptr;
                require(oleLoad(&wrapped, OleObjectId, &handsOffSite, reinterpret_cast<void**>(&hoObj)) == Ok && hoObj, "OleLoad for Fix #6 hands-off uncertain");
                require(hoObj->QueryInterface(PersistStorageId, reinterpret_cast<void**>(&handsOffSite.persist)) == Ok, "QI persist for Fix #6");
                wrapped.failNativeCreate = true; // SetClass + ensureMetadataStream touch source_ before CreateStream("Equation Native") fails!
                lastLaunchedUrl.clear();
                require(hoObj->DoVerb(0, nullptr, &handsOffSite, 0, nullptr, nullptr) == Ok, "DoVerb for Fix #6");
                require(pumpRunLoopUntil([]() { return !lastLaunchedUrl.empty(); }), "Receive ticket for Fix #6");
                const std::string hoTicket = extractTicket(lastLaunchedUrl);
                NSDictionary* hoComplete = postJsonSync(baseUrl + "/test-complete-edit", @{@"ticket": [NSString stringWithUTF8String:hoTicket.c_str()]});
                require([hoComplete[@"ok"] boolValue], "Complete edit for Fix #6");
                static ClientSite* watchedHoSite = nullptr;
                watchedHoSite = &handsOffSite;
                require(pumpRunLoopUntil([]() { return watchedHoSite->saves == 1 && watchedActive() == 0; }, 5.0),
                        "Fix #6 SaveObject ran once and retired transport");
                watchedTicket = hoTicket;
                require(pumpRunLoopUntil([]() {
                    NSDictionary* st = postJsonSync(watchedBaseUrl + "/test-status", @{@"ticket": [NSString stringWithUTF8String:watchedTicket.c_str()]});
                    return [st[@"state"] isEqualToString:@"unconfirmed"];
                }, 5.0), "Fix #6 touched source storage + HandsOffStorage with zero advise sinks acked as unconfirmed");
                require(hoObj->Close(0) == Ok, "Fix #6 Close(0) clean");
                handsOffSite.persist->Release();
                hoObj->Release();
                require(handsOffSite.refs == 1 && wrapped.refs == 1 && testLiveObjects() == 0,
                        "Fix #6 leaked zero sessions or EquationObject refs");
            }

            // 5d3. Fix #7: SaveObject returning NoConnection or WrongThread must still erase session map entry and release DoVerb COM ref (zero leak).
            const HResult kWrongThread = static_cast<HResult>(0x8001010eu);
            for (const HResult edgeHr : {NoConnection, kWrongThread}) {
                ClientSite edgeSite;
                edgeSite.storage = storage;
                edgeSite.forcedSaveResult = edgeHr;
                edgeSite.skipPersistOnFailure = true;
                OleObject* edgeObj = nullptr;
                require(oleLoad(storage, OleObjectId, &edgeSite, reinterpret_cast<void**>(&edgeObj)) == Ok && edgeObj, "OleLoad for Fix #7 edge HRESULT");
                require(edgeObj->QueryInterface(PersistStorageId, reinterpret_cast<void**>(&edgeSite.persist)) == Ok, "QI persist for Fix #7");
                lastLaunchedUrl.clear();
                require(edgeObj->DoVerb(0, nullptr, &edgeSite, 0, nullptr, nullptr) == Ok, "DoVerb for Fix #7");
                require(pumpRunLoopUntil([]() { return !lastLaunchedUrl.empty(); }), "Receive ticket for Fix #7");
                const std::string edgeTicket = extractTicket(lastLaunchedUrl);
                NSDictionary* edgeComplete = postJsonSync(baseUrl + "/test-complete-edit", @{@"ticket": [NSString stringWithUTF8String:edgeTicket.c_str()]});
                require([edgeComplete[@"ok"] boolValue], "Complete edit for Fix #7");
                static ClientSite* watchedEdgeSite = nullptr;
                watchedEdgeSite = &edgeSite;
                require(pumpRunLoopUntil([]() { return watchedEdgeSite->saves == 1 && watchedActive() == 0; }, 5.0),
                        "Fix #7 edge SaveObject ran once and retired transport");
                watchedTicket = edgeTicket;
                require(pumpRunLoopUntil([]() {
                    NSDictionary* st = postJsonSync(watchedBaseUrl + "/test-status", @{@"ticket": [NSString stringWithUTF8String:watchedTicket.c_str()]});
                    return [st[@"state"] isEqualToString:@"failed"];
                }, 5.0), "Fix #7 edge SaveObject failure acked as failed");
                require(edgeObj->Close(0) == Ok, "Fix #7 Close(0) clean");
                edgeSite.persist->Release();
                edgeObj->Release();
                require(edgeSite.refs == 1 && testLiveObjects() == 0,
                        "Fix #7 NoConnection/WrongThread SaveObject leaked zero sessions or EquationObject refs");
            }

            // 5e. P0-3 + Fix #4: Bound insert target (Presentation identity + runtime instanceToken + SlideID + size) survives switch and rejects closed/reopened presentation cleanly.
            {
                const std::string targetFile = receiptDir + "/insert-target.txt";
                std::ofstream tOut(targetFile, std::ios::binary);
                tOut << "identity=ppt:/tmp/deck-A.pptx\n";
                tOut << "instanceToken=inst-2-200\n";
                tOut << "name=deck-A.pptx\n";
                tOut << "slideId=257\n";
                tOut << "slideIndex=1\n";
                tOut << "slideWidthPt100=96000\n";
                tOut << "slideHeightPt100=54000\n";
                tOut.close();
                lastLaunchedUrl.clear();
                lastPumpedMacro.clear();
                require(testStartInsert() == Ok, "P0-3 start insert with bound target file");
                require(![NSFileManager.defaultManager fileExistsAtPath:[NSString stringWithUTF8String:targetFile.c_str()]],
                        "P0-3 insert-target.txt consumed immediately");
                require(pumpRunLoopUntil([]() { return !lastLaunchedUrl.empty(); }), "P0-3 receive insert ticket");
                const std::string boundTicket = extractTicket(lastLaunchedUrl);
                NSDictionary* readMeta = postJsonSync(baseUrl + "/api/native-read", @{@"ticket": [NSString stringWithUTF8String:boundTicket.c_str()]});
                NSDictionary* docMeta = readMeta[@"document"];
                require([docMeta[@"identity"] isEqualToString:@"ppt:/tmp/deck-A.pptx"] &&
                        [docMeta[@"name"] isEqualToString:@"deck-A.pptx"] &&
                        [docMeta[@"slideId"] intValue] == 257 &&
                        [docMeta[@"slideIndex"] intValue] == 1 &&
                        [docMeta[@"slideWidthPt100"] intValue] == 96000 &&
                        [docMeta[@"slideHeightPt100"] intValue] == 54000,
                        "P0-3 insert session carries bound Presentation identity, SlideID, and slide size");
                NSDictionary* compReply = postJsonSync(baseUrl + "/test-complete-insert", @{@"ticket": [NSString stringWithUTF8String:boundTicket.c_str()]});
                require([compReply[@"ok"] boolValue], "P0-3 complete bound insert on server");
                require(pumpRunLoopUntil([]() { return !lastPumpedMacro.empty(); }), "P0-3 pump ELPptCompletePendingInsert");
                require(ackPump() == 1 && hasPending() == 1, "P0-3 pending insert staged");
                NSString* pendingPath = [NSString stringWithFormat:@"%s/pending-insert.txt", receiptDir.c_str()];
                NSString* pendingText = [NSString stringWithContentsOfFile:pendingPath encoding:NSUTF8StringEncoding error:nil];
                require([pendingText containsString:@"identity=ppt:/tmp/deck-A.pptx"] &&
                        [pendingText containsString:@"instanceToken=inst-2-200"] &&
                        [pendingText containsString:@"slideId=257"] &&
                        [pendingText containsString:@"slideWidthPt100=96000"] &&
                        [pendingText containsString:@"slideHeightPt100=54000"],
                        "P0-3/Fix #4 pending-insert.txt preserves exact bound target and runtime instanceToken");
                // Simulate target Presentation A closed -> VBA reports -1 without calling AddOLEObject.
                require(testFinishInsert(-1) == Unexpected, "P0-3 finish insert with closed target fails safely");
                require(![NSFileManager.defaultManager fileExistsAtPath:pendingPath], "P0-3 pending-insert.txt cleaned on rejection");
                watchedTicket = boundTicket;
                require(pumpRunLoopUntil([]() {
                    NSDictionary* st = postJsonSync(watchedBaseUrl + "/test-status", @{@"ticket": [NSString stringWithUTF8String:watchedTicket.c_str()]});
                    return [st[@"state"] isEqualToString:@"failed"] &&
                           [st[@"reason"] isEqualToString:@"target-presentation-closed"];
                }, 5.0), "P0-3 closed presentation reports target-presentation-closed so Editor keeps draft");
            }

            // 6. PowerPoint Workspace Discovery, Snapshot Capture (P1-6) & Equation Activation (P0-4) round-trip.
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
            const auto bgReadsBefore = testSnapBgReads();
            require(testFinishWsCmd(1) == Ok, "Finish workspace capture command");
            require(![NSFileManager.defaultManager fileExistsAtPath:snapPath], "Bridge immediately deletes temp snapshot file");
            require(pumpRunLoopUntil([]() { return false; }, 0.05) || true, "Pump runloop");
            {
                NSDate* deadline = [NSDate dateWithTimeIntervalSinceNow:5.0];
                while (!openDone && [NSDate.date compare:deadline] == NSOrderedAscending) {
                    [NSRunLoop.currentRunLoop runMode:NSDefaultRunLoopMode beforeDate:[NSDate dateWithTimeIntervalSinceNow:0.02]];
                }
            }
            require(testSnapBgReads() == bgReadsBefore + 1, "P1-6 snapshot file read/encode executed on background serial queue");
            require(openDone && [openResult[@"ok"] boolValue] && ((NSArray*)openResult[@"objects"]).count == 1 &&
                    [openResult[@"objects"][0][@"slideId"] intValue] == 256 &&
                    [openResult[@"objects"][0][@"shapeId"] intValue] == 42 &&
                    [openResult[@"objects"][0][@"latex"] isEqualToString:@"a^{2}+b^{2}=c^{2}"],
                    "ppt-document-open returns parsed slide equation with stable slideId from live bridge snapshot");
            NSString* sampleNativeSha = openResult[@"objects"][0][@"nativeSha256"];
            NSNumber* openGeneration = openResult[@"openGeneration"];
            require(openGeneration.integerValue > 0, "ppt-document-open returned an opening generation");
            require(sampleNativeSha.length == 64, "ppt-document-open returned 64-hex nativeSha256");

            // 6a2. P1-6: >64 MiB snapshot rejected in O(1) before reading, temp file deleted immediately, zero bg reads.
            {
                const auto bgBeforeOversize = testSnapBgReads();
                lastPumpedMacro.clear();
                __block NSDictionary* oversizeResult = nil;
                __block bool oversizeDone = false;
                NSMutableURLRequest* req = [NSMutableURLRequest requestWithURL:[NSURL URLWithString:[NSString stringWithFormat:@"%s/api/ppt-document-open", baseUrl.c_str()]]];
                req.HTTPMethod = @"POST";
                [req setValue:@"application/json" forHTTPHeaderField:@"Content-Type"];
                req.HTTPBody = [NSJSONSerialization dataWithJSONObject:@{@"identity": @"ppt:/tmp/测试.pptx"} options:0 error:nil];
                [[NSURLSession.sharedSession dataTaskWithRequest:req completionHandler:^(NSData* data, NSURLResponse*, NSError*) {
                    if (data) oversizeResult = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
                    oversizeDone = true;
                }] resume];
                require(pumpRunLoopUntil([]() { return lastPumpedMacro == "EquationLabPowerPoint.ppam!EquationLabPptRibbon.ELPptRunWorkspaceCommand"; }, 5.0),
                        "P1-6 receive capture command for oversized snapshot");
                require(ackWsCmd() == 1, "P1-6 acknowledge oversized capture command");
                NSString* bigCmdText = [NSString stringWithContentsOfFile:[NSString stringWithFormat:@"%s/workspace-cmd.txt", receiptDir.c_str()]
                                                                 encoding:NSUTF8StringEncoding error:nil];
                NSString* bigSnapPath = nil;
                for (NSString* line in [bigCmdText componentsSeparatedByCharactersInSet:NSCharacterSet.newlineCharacterSet]) {
                    if ([line hasPrefix:@"snapshotPath="]) bigSnapPath = [line substringFromIndex:13];
                }
                require(bigSnapPath.length > 0, "P1-6 extract oversized snapshotPath");
                int bigFd = open(bigSnapPath.UTF8String, O_WRONLY | O_CREAT | O_TRUNC, 0600);
                require(bigFd >= 0 && ftruncate(bigFd, static_cast<off_t>(65ULL * 1024ULL * 1024ULL)) == 0, "P1-6 create 65 MiB sparse file");
                close(bigFd);
                const CFAbsoluteTime t0 = CFAbsoluteTimeGetCurrent();
                require(testFinishWsCmd(1) == InvalidArgument, "P1-6 reject >64 MiB snapshot immediately before reading");
                const double elapsedMs = (CFAbsoluteTimeGetCurrent() - t0) * 1000.0;
                require(elapsedMs < 200.0, "P1-6 >64 MiB rejection completed in O(1) time");
                require(![NSFileManager.defaultManager fileExistsAtPath:bigSnapPath], "P1-6 oversized temp snapshot immediately deleted");
                require(testSnapBgReads() == bgBeforeOversize, "P1-6 oversized snapshot did not queue background read");
                NSDate* deadline = [NSDate dateWithTimeIntervalSinceNow:5.0];
                while (!oversizeDone && [NSDate.date compare:deadline] == NSOrderedAscending) {
                    [NSRunLoop.currentRunLoop runMode:NSDefaultRunLoopMode beforeDate:[NSDate dateWithTimeIntervalSinceNow:0.02]];
                }
                require(oversizeDone && ![oversizeResult[@"ok"] boolValue] &&
                        [((NSString*)oversizeResult[@"error"]) containsString:@"64 MiB"],
                        "P1-6 server received 64 MiB size-limit rejection");
            }

            // 6b. P0-4 + Fix #5: Trigger /api/ppt-equation-activate with slideId + shapeId + expectedNativeSha256 and verify in-call-only activation scope.
            {
                ClientSite actSite;
                actSite.storage = storage;
                OleObject* actObj = nullptr;
                require(oleLoad(storage, OleObjectId, &actSite, reinterpret_cast<void**>(&actObj)) == Ok && actObj, "P0-4 OleLoad for activation");
                require(actObj->QueryInterface(PersistStorageId, reinterpret_cast<void**>(&actSite.persist)) == Ok, "P0-4 QI persist");

                auto extractField = [](NSString* text, NSString* prefix) -> NSString* {
                    for (NSString* line in [text componentsSeparatedByCharactersInSet:NSCharacterSet.newlineCharacterSet]) {
                        if ([line hasPrefix:prefix]) return [line substringFromIndex:prefix.length];
                    }
                    return @"";
                };
                auto writeActCtx = [&](NSString* reqId, NSString* actualIdentityEsc, NSString* actualNameEsc, std::int64_t actualSlideId, std::int64_t actualShapeId, int fuzzy) {
                    const std::string ctxPath = receiptDir + "/activation-context.txt";
                    std::ofstream cOut(ctxPath, std::ios::binary);
                    cOut << "requestId=" << reqId.UTF8String << "\n";
                    cOut << "identity=" << actualIdentityEsc.UTF8String << "\n";
                    cOut << "instanceToken=inst-ws-1\n";
                    cOut << "name=" << actualNameEsc.UTF8String << "\n";
                    cOut << "slideId=" << actualSlideId << "\n";
                    cOut << "slideIndex=1\n";
                    cOut << "shapeId=" << actualShapeId << "\n";
                    cOut << "fuzzy=" << fuzzy << "\n";
                    cOut.close();
                };

                auto runActivationCase = [&](NSString* expectedSha, NSString* actualIdentityEsc, NSString* actualNameEsc, std::int64_t actualSlideId, std::int64_t actualShapeId, int fuzzy, NSString* expectedStatus, bool testPreRaceDoVerb = false) {
                    lastPumpedMacro.clear();
                    lastLaunchedUrl.clear();
                    __block NSDictionary* activateResult = nil;
                    __block bool activateDone = false;
                    NSMutableURLRequest* req = [NSMutableURLRequest requestWithURL:[NSURL URLWithString:[NSString stringWithFormat:@"%s/api/ppt-equation-activate", baseUrl.c_str()]]];
                    req.HTTPMethod = @"POST";
                    [req setValue:@"application/json" forHTTPHeaderField:@"Content-Type"];
                    req.HTTPBody = [NSJSONSerialization dataWithJSONObject:@{
                        @"identity": @"ppt:/tmp/测试.pptx",
                        @"openGeneration": openGeneration,
                        @"slideId": @256,
                        @"slideIndex": @1,
                        @"shapeId": @42,
                        @"shapeName": @"Equation 1",
                        @"expectedNativeSha256": expectedSha
                    } options:0 error:nil];
                    [[NSURLSession.sharedSession dataTaskWithRequest:req completionHandler:^(NSData* data, NSURLResponse*, NSError*) {
                        if (data) activateResult = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
                        activateDone = true;
                    }] resume];
                    require(pumpRunLoopUntil([]() { return lastPumpedMacro == "EquationLabPowerPoint.ppam!EquationLabPptRibbon.ELPptRunWorkspaceCommand"; }, 5.0),
                            "P0-4 receive activate-equation macro pump");
                    require(ackWsCmd() == 1, "P0-4 acknowledge workspace activate command");
                    NSString* actCmdText = [NSString stringWithContentsOfFile:[NSString stringWithFormat:@"%s/workspace-cmd.txt", receiptDir.c_str()]
                                                                     encoding:NSUTF8StringEncoding error:nil];
                    require([actCmdText containsString:@"kind=activate-equation"] &&
                            [actCmdText containsString:@"slideId=256"] &&
                            [actCmdText containsString:@"slideIndex=1"] &&
                            [actCmdText containsString:@"shapeId=42"] &&
                            [actCmdText containsString:@"shapeName=Equation 1"] &&
                            [actCmdText containsString:[@"expectedNativeSha256=" stringByAppendingString:expectedSha]],
                            "P0-4 workspace-cmd.txt carries slideId, shapeId, and expectedNativeSha256");
                    NSString* cmdReqIdFromFile = extractField(actCmdText, @"requestId=");
                    require(cmdReqIdFromFile.length == 64, "Fix #5 workspace-cmd.txt carries 64-hex requestId");

                    if (testPreRaceDoVerb) {
                        // Fix #5: A manual double-click arriving BEFORE ELPptBeginActivation must NOT consume the pending command or receive verified/requestId!
                        require(actObj->DoVerb(0, nullptr, &actSite, 0, nullptr, nullptr) == Ok, "Fix #5 premature DoVerb opens manual edit");
                        require(pumpRunLoopUntil([]() { return !lastLaunchedUrl.empty(); }, 5.0), "Fix #5 premature DoVerb received ticket");
                        const std::string raceTicket = extractTicket(lastLaunchedUrl);
                        NSDictionary* raceRead = postJsonSync(baseUrl + "/api/native-read", @{@"ticket": [NSString stringWithUTF8String:raceTicket.c_str()]});
                        NSDictionary* raceDoc = raceRead[@"document"];
                        require(raceDoc[@"requestId"] == nil && raceDoc[@"activationMatch"] == nil && raceDoc[@"slideId"] == nil && raceDoc[@"shapeId"] == nil,
                                "Fix #5 premature DoVerb before BeginActivation never inherits command requestId or verified status");
                        postJsonSync(baseUrl + "/api/native-cancel", @{@"ticket": [NSString stringWithUTF8String:raceTicket.c_str()]});
                        require(pumpRunLoopUntil([]() { return watchedActive() == 0; }, 5.0), "Fix #5 cancel premature manual edit");
                        lastLaunchedUrl.clear();
                    }

                    writeActCtx(cmdReqIdFromFile, actualIdentityEsc, actualNameEsc, actualSlideId, actualShapeId, fuzzy);
                    require(testBeginAct() == 1, "Fix #5 BeginActivation arms in-call-only scope");
                    require(actObj->DoVerb(0, nullptr, &actSite, 0, nullptr, nullptr) == Ok, "P0-4 DoVerb activates OLE object");
                    require(testEndAct() == 1, "Fix #5 EndActivation immediately revokes activation scope");
                    require(testFinishWsCmd(1) == Ok, "P0-4 finish workspace activate command");
                    NSDate* deadline = [NSDate dateWithTimeIntervalSinceNow:5.0];
                    while ((!activateDone || lastLaunchedUrl.empty()) && [NSDate.date compare:deadline] == NSOrderedAscending) {
                        [NSRunLoop.currentRunLoop runMode:NSDefaultRunLoopMode beforeDate:[NSDate dateWithTimeIntervalSinceNow:0.02]];
                    }
                    require(activateDone && [activateResult[@"ok"] boolValue] && !lastLaunchedUrl.empty(), "P0-4 activate resolved ok and launched editor");
                    NSString* cmdReqId = activateResult[@"requestId"];
                    const std::string openTicket = extractTicket(lastLaunchedUrl);
                    NSDictionary* readRes = postJsonSync(baseUrl + "/api/native-read", @{@"ticket": [NSString stringWithUTF8String:openTicket.c_str()]});
                    NSDictionary* doc = readRes[@"document"];
                    require([doc[@"requestId"] isEqualToString:cmdReqId] &&
                            [doc[@"slideId"] intValue] == actualSlideId &&
                            [doc[@"shapeId"] intValue] == actualShapeId &&
                            [doc[@"activationMatch"] isEqualToString:expectedStatus],
                            "P0-4/Fix #5 native-open propagated actual resolved slideId/shapeId, requestId, and expected activationMatch");
                    postJsonSync(baseUrl + "/api/native-cancel", @{@"ticket": [NSString stringWithUTF8String:openTicket.c_str()]});
                    require(pumpRunLoopUntil([]() { return watchedActive() == 0; }, 5.0), "P0-4 cancel activation edit");
                    return readRes[@"native"];
                };

                NSString* deckIdentityEsc = @"ppt:/tmp/\\u6d4b\\u8bd5.pptx";
                NSString* deckNameEsc = @"\\u6d4b\\u8bd5.pptx";
                // 1) Mismatched expected SHA -> activationMatch == "sha-mismatch"
                NSString* wrongSha = [@"0" stringByPaddingToLength:64 withString:@"0" startingAtIndex:0];
                NSString* liveNativeB64 = runActivationCase(wrongSha, deckIdentityEsc, deckNameEsc, 256, 42, 0, @"sha-mismatch", false);
                NSData* liveNativeBytes = [[NSData alloc] initWithBase64EncodedString:liveNativeB64 options:0];
                require(liveNativeBytes.length > 28, "P0-4 decoded live native bytes");
                unsigned char dig[CC_SHA256_DIGEST_LENGTH];
                CC_SHA256(liveNativeBytes.bytes, static_cast<CC_LONG>(liveNativeBytes.length), dig);
                NSMutableString* actualSha = [NSMutableString stringWithCapacity:64];
                for (unsigned char b : dig) [actualSha appendFormat:@"%02x", b];
                // 2) Premature DoVerb race + exact SlideID + shapeId + matching SHA -> premature stays unverified, real call gets "verified"
                (void)runActivationCase(actualSha, deckIdentityEsc, deckNameEsc, 256, 42, 0, @"verified", true);
                // 3) Fuzzy VBA match (e.g. shapeName/slideIndex fallback) -> activationMatch == "fuzzy"
                (void)runActivationCase(actualSha, deckIdentityEsc, deckNameEsc, 256, 42, 1, @"fuzzy", false);
                // 4) Fix #5: Foreign presentation identity with identical equation SHA -> downgraded to "fuzzy" (never "verified")
                (void)runActivationCase(actualSha, @"ppt:/tmp/other-deck.pptx", @"other-deck.pptx", 256, 42, 0, @"fuzzy", false);
                // 5) Fix #5: DoVerb arriving AFTER EndActivation gets NO verified stamp or requestId.
                lastLaunchedUrl.clear();
                require(actObj->DoVerb(0, nullptr, &actSite, 0, nullptr, nullptr) == Ok, "Fix #5 post-EndActivation manual DoVerb");
                require(pumpRunLoopUntil([]() { return !lastLaunchedUrl.empty(); }, 5.0), "Fix #5 post-EndActivation ticket received");
                const std::string postTicket = extractTicket(lastLaunchedUrl);
                NSDictionary* postRead = postJsonSync(baseUrl + "/api/native-read", @{@"ticket": [NSString stringWithUTF8String:postTicket.c_str()]});
                NSDictionary* postDoc = postRead[@"document"];
                require(postDoc[@"requestId"] == nil && postDoc[@"activationMatch"] == nil,
                        "Fix #5 post-EndActivation DoVerb stays unverified");
                postJsonSync(baseUrl + "/api/native-cancel", @{@"ticket": [NSString stringWithUTF8String:postTicket.c_str()]});
                require(pumpRunLoopUntil([]() { return watchedActive() == 0; }, 5.0), "Fix #5 cancel post-EndActivation edit");

                actObj->Close(1);
                actSite.persist->Release();
                actObj->Release();
                require(actSite.refs == 1 && testLiveObjects() == 0, "P0-4/Fix #5 activation tests leaked zero objects");
            }
            storage->Release();
            testStopWs();

            require(testRevoke() == Ok, "Revoke factory cleanly");
            coUninit();
            std::printf("PASS all PowerPoint native bridge lifecycle tests\n");
            return 0;
        }
        return 2;
    }
}
