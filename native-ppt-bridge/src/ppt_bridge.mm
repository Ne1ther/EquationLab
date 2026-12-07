#include "ppt_bridge.hpp"
#include "ole_object_abi.hpp"
#include "interop_runtime.hpp"
#include "diagnostics.hpp"
#import <CoreFoundation/CoreFoundation.h>
#import <CoreGraphics/CoreGraphics.h>
#import <Foundation/Foundation.h>
#include <atomic>
#include <cstring>
#include <dlfcn.h>
#include <limits>
#include <pthread.h>
#include <string>
#include <string_view>

using namespace bridge_probe;

namespace {
constexpr HResult NotRegistered = static_cast<HResult>(0x80040154u);
constexpr HResult InvalidClassString = static_cast<HResult>(0x800401f3u);
constexpr HResult Conflict = static_cast<HResult>(0x800401fbu);
constexpr HResult AccessDenied = static_cast<HResult>(0x80070005u);
constexpr char16_t EquationProgId[] = u"Equation.DSMT4";
constexpr char16_t EquationClassString[] = u"{0002CE03-0000-0000-C000-000000000046}";

template <class T>
T symbol(void* handle, const char* name) {
    return handle ? reinterpret_cast<T>(dlsym(handle, name)) : nullptr;
}

bool insidePowerPoint() {
    auto bundle = CFBundleGetMainBundle();
    auto id = bundle ? CFBundleGetIdentifier(bundle) : nullptr;
    return id && CFStringCompare(id, CFSTR("com.microsoft.Powerpoint"), kCFCompareCaseInsensitive) == kCFCompareEqualTo;
}

std::string frameworksDirectory() {
    if (insidePowerPoint()) {
        NSString* frameworks = NSBundle.mainBundle.privateFrameworksPath;
        if (frameworks.length) return std::string(frameworks.UTF8String);
    }
    return "/Applications/Microsoft PowerPoint.app/Contents/Frameworks";
}

void* loadOfficeFramework(const char* name) {
    const auto path = frameworksDirectory() + "/" + name + ".framework/Versions/A/" + name;
    return dlopen(path.c_str(), RTLD_NOW | RTLD_LOCAL);
}

std::string ownImagePath() {
    Dl_info info{};
    if (!dladdr(reinterpret_cast<void*>(&ownImagePath), &info) || !info.dli_fname) return {};
    return std::string(info.dli_fname);
}

bool retainOwnImage() {
    static void* retained = nullptr;
    if (retained) return true;
    const auto path = ownImagePath();
    if (path.empty()) return false;
    retained = dlopen(path.c_str(), RTLD_NOW | RTLD_LOCAL);
    return retained != nullptr;
}

HResult (*createLockBytes)(void*, std::int32_t, LockBytes**) = nullptr;
HResult (*createDocfile)(LockBytes*, std::uint32_t, std::uint32_t, Storage**) = nullptr;
void* (*createPict)(CFDataRef, CFTypeRef) = nullptr;
std::int32_t (*deletePict)(void*) = nullptr;
CGContextRef (*getCGContext)(void*) = nullptr;
HResult (*classFromProgId)(const char16_t*, Guid*) = nullptr;
HResult (*progIdFromClass)(const Guid&, char16_t**) = nullptr;
void (*freeTaskMemory)(void*) = nullptr;
HResult (*getClassObject)(const Guid&, std::uint32_t, void*, const Guid&, void**) = nullptr;
HResult (*registerClass)(const Guid&, Unknown*, std::uint32_t, std::uint32_t, std::uint32_t*) = nullptr;
HResult (*revokeClass)(std::uint32_t) = nullptr;

std::uint32_t classCookie = 0;
std::atomic<bool> factoryRegistered{false};
std::atomic<bool> progIdReady{false};
std::atomic<HResult> lastRegistrationResult{NotRegistered};

HResult createMemoryStorage(Storage** out) {
    LockBytes* bytes = nullptr;
    auto hr = createLockBytes(nullptr, 1, &bytes);
    if (hr < 0 || !bytes) return hr < 0 ? hr : Unexpected;
    hr = createDocfile(bytes, StorageCreateReadWriteExclusive, 0, out);
    bytes->Release();
    return hr;
}

void* makePicture(const std::uint8_t* bytes, std::size_t size) {
    auto pdf = CFDataCreate(kCFAllocatorDefault, bytes, static_cast<CFIndex>(size));
    if (!pdf) return nullptr;
    auto result = createPict(pdf, nullptr);
    CFRelease(pdf);
    return result;
}

void discardPicture(void* picture) { deletePict(picture); }

HResult drawPicture(const std::uint8_t* bytes, std::size_t size, void* dc, const RectL* bounds) {
    if (!bytes || !size || !dc || !bounds) return InvalidArgument;
    auto context = getCGContext(dc);
    if (!context) return InvalidArgument;
    auto data = CFDataCreate(kCFAllocatorDefault, bytes, static_cast<CFIndex>(size));
    if (!data) return Unexpected;
    auto provider = CGDataProviderCreateWithCFData(data);
    CFRelease(data);
    if (!provider) return Unexpected;
    auto doc = CGPDFDocumentCreateWithProvider(provider);
    CGDataProviderRelease(provider);
    if (!doc) return FormatError;
    auto page = CGPDFDocumentGetPage(doc, 1);
    const auto width = static_cast<CGFloat>(bounds->right) - bounds->left;
    const auto height = static_cast<CGFloat>(bounds->bottom) - bounds->top;
    if (!page || width <= 0 || height <= 0) { CGPDFDocumentRelease(doc); return InvalidArgument; }
    const auto destination = CGRectMake(bounds->left, bounds->top, width, height);
    CGContextSaveGState(context);
    CGContextClipToRect(context, destination);
    auto ctm = CGContextGetCTM(context);
    if (ctm.a * ctm.d - ctm.b * ctm.c < 0) {
        CGContextTranslateCTM(context, 0, destination.origin.y * 2 + destination.size.height);
        CGContextScaleCTM(context, 1, -1);
    }
    CGContextConcatCTM(context, CGPDFPageGetDrawingTransform(page, kCGPDFMediaBox, destination, 0, true));
    CGContextDrawPDFPage(context, page);
    CGContextRestoreGState(context);
    CGPDFDocumentRelease(doc);
    return Ok;
}

class PptEquationFactory final : public ClassFactory {
    std::atomic<ULong> references_{1};
public:
    HResult QueryInterface(const Guid& iid, void** out) override {
        if (!out) return PointerError;
        *out = nullptr;
        if (!equal(iid, UnknownId) && !equal(iid, ClassFactoryId)) return NoInterface;
        *out = static_cast<ClassFactory*>(this);
        AddRef();
        return Ok;
    }
    ULong AddRef() override { return ++references_; }
    ULong Release() override {
        ULong old = references_.load();
        while (old > 1 && !references_.compare_exchange_weak(old, old - 1)) {}
        return old > 1 ? old - 1 : 1;
    }
    HResult CreateInstance(Unknown* outer, const Guid& iid, void** out) override {
        if (!out) return PointerError;
        *out = nullptr;
        if (outer) return NoAggregation;
        return makeEquationObject(MathTypeWindowsClassId, iid, out);
    }
    HResult LockServer(std::int32_t) override { return Ok; }
} factory;

HResult loadOfficeApi() {
    auto com = loadOfficeFramework("COMBase");
    auto ole = loadOfficeFramework("OLE");
    auto graphics = loadOfficeFramework("WLMGraphicsDevice");
    auto kernel = loadOfficeFramework("WLMKernel");
    InteropHooks hooks{};
    hooks.allocate = symbol<decltype(hooks.allocate)>(com, "CoTaskMemAlloc");
    hooks.free = symbol<decltype(hooks.free)>(com, "CoTaskMemFree");
    freeTaskMemory = hooks.free;
    createLockBytes = symbol<decltype(createLockBytes)>(ole, "CreateILockBytesOnHGlobal");
    createDocfile = symbol<decltype(createDocfile)>(ole, "StgCreateDocfileOnILockBytes");
    createPict = symbol<decltype(createPict)>(graphics, "WlmCreateMetafilePictWithPDFData");
    deletePict = symbol<decltype(deletePict)>(graphics, "WlmDeleteMetafilePict");
    getCGContext = symbol<decltype(getCGContext)>(graphics, "GetCGClientContextHdc");
    classFromProgId = symbol<decltype(classFromProgId)>(com, "CLSIDFromProgID");
    progIdFromClass = symbol<decltype(progIdFromClass)>(com, "ProgIDFromCLSID");
    getClassObject = symbol<decltype(getClassObject)>(com, "CoGetClassObject");
    registerClass = symbol<decltype(registerClass)>(com, "CoRegisterClassObject");
    revokeClass = symbol<decltype(revokeClass)>(com, "CoRevokeClassObject");
    auto clipboard = symbol<std::uint32_t (*)(const char16_t*)>(kernel, "RegisterClipboardFormatW");
    if (!hooks.allocate || !hooks.free || !createLockBytes || !createDocfile ||
        !createPict || !deletePict || !getCGContext || !classFromProgId || !progIdFromClass ||
        !getClassObject || !registerClass || !revokeClass || !clipboard) return NotImplemented;
    auto format = clipboard(u"Embed Source");
    if (!format || format > std::numeric_limits<std::uint16_t>::max()) return FormatError;
    hooks.embedSourceFormat = static_cast<std::uint16_t>(format);
    hooks.createStorage = createMemoryStorage;
    hooks.createPict = makePicture;
    hooks.deletePict = discardPicture;
    hooks.drawPict = drawPicture;
    setInteropHooks(hooks);
    return Ok;
}

HResult checkEquationMapping() {
    Guid mapped{};
    const auto forward = classFromProgId(EquationProgId, &mapped);
    if (forward != Ok) return forward;
    if (!equal(mapped, MathTypeWindowsClassId)) return Conflict;
    char16_t* progId = nullptr;
    const auto reverse = progIdFromClass(MathTypeWindowsClassId, &progId);
    const bool matches = progId && std::u16string_view(progId) == EquationProgId;
    if (progId) freeTaskMemory(progId);
    return reverse != Ok ? reverse : matches ? Ok : Conflict;
}

HResult writeEquationMapping(void* kernel) {
    using Key = void*;
    using DWord = std::uint32_t;
    using Status = std::int32_t;
    const auto create = symbol<Status (*)(Key, const char16_t*, DWord, char16_t*, DWord, DWord, void*, Key*, DWord*)>(kernel, "RegCreateKeyExW");
    const auto query = symbol<Status (*)(Key, const char16_t*, DWord*, DWord*, void*, DWord*)>(kernel, "RegQueryValueExW");
    const auto set = symbol<Status (*)(Key, const char16_t*, DWord, DWord, const void*, DWord)>(kernel, "RegSetValueExW");
    const auto closeKey = symbol<Status (*)(Key)>(kernel, "RegCloseKey");
    if (!create || !query || !set || !closeKey) return NotImplemented;

    constexpr std::intptr_t ClassesRootHandle = -0x80000000LL;
    const auto classesRoot = reinterpret_cast<Key>(ClassesRootHandle);
    constexpr DWord QueryAndSetValue = 0x0003;
    constexpr DWord RegSz = 1;
    constexpr Status FileNotFound = 2;
    const auto addDefault = [&](const char16_t* path, const char16_t* value, DWord bytes) -> HResult {
        Key key = nullptr;
        auto status = create(classesRoot, path, 0, nullptr, 0, QueryAndSetValue, nullptr, &key, nullptr);
        if (status == 0) {
            DWord existingBytes = 0;
            status = query(key, nullptr, nullptr, nullptr, nullptr, &existingBytes);
            if (status == FileNotFound) status = set(key, nullptr, 0, RegSz, value, bytes);
            const auto closeStatus = closeKey(key);
            if (status == 0) status = closeStatus;
        }
        return status == 0 ? Ok : static_cast<HResult>(0x80070000u | (static_cast<DWord>(status) & 0xffffu));
    };
    constexpr char16_t UserType[] = u"MathType 6.0 Equation";
    constexpr char16_t EmptyValue[] = u"";
    constexpr char16_t VerbOpen[] = u"Open,0,2";
    constexpr char16_t VerbEdit[] = u"Edit,0,2";
    constexpr char16_t MiscZero[] = u"0";
    constexpr char16_t MiscCantLink[] = u"16";
    constexpr char16_t FormatPict[] = u"PICT, 1,32,1";
    constexpr char16_t FormatText[] = u"TEXT, 1,1,3";
    constexpr char16_t FormatEmbs[] = u"EMBS, 1,8,1";

    struct RegEntry { const char16_t* path; const char16_t* value; DWord bytes; };
    const RegEntry entries[] = {
        {u"Equation.DSMT4", UserType, sizeof(UserType)},
        {u"Equation.DSMT4\\CLSID", EquationClassString, sizeof(EquationClassString)},
        {u"Equation.DSMT4\\Insertable", EmptyValue, sizeof(EmptyValue)},
        {u"CLSID\\{0002CE03-0000-0000-C000-000000000046}", UserType, sizeof(UserType)},
        {u"CLSID\\{0002CE03-0000-0000-C000-000000000046}\\ProgID", EquationProgId, sizeof(EquationProgId)},
        {u"CLSID\\{0002CE03-0000-0000-C000-000000000046}\\Insertable", EmptyValue, sizeof(EmptyValue)},
        {u"CLSID\\{0002CE03-0000-0000-C000-000000000046}\\Verb\\0", VerbOpen, sizeof(VerbOpen)},
        {u"CLSID\\{0002CE03-0000-0000-C000-000000000046}\\Verb\\1", VerbEdit, sizeof(VerbEdit)},
        {u"CLSID\\{0002CE03-0000-0000-C000-000000000046}\\MiscStatus", MiscZero, sizeof(MiscZero)},
        {u"CLSID\\{0002CE03-0000-0000-C000-000000000046}\\MiscStatus\\1", MiscCantLink, sizeof(MiscCantLink)},
        {u"CLSID\\{0002CE03-0000-0000-C000-000000000046}\\DataFormats\\GetSet\\0", FormatPict, sizeof(FormatPict)},
        {u"CLSID\\{0002CE03-0000-0000-C000-000000000046}\\DataFormats\\GetSet\\1", FormatText, sizeof(FormatText)},
        {u"CLSID\\{0002CE03-0000-0000-C000-000000000046}\\DataFormats\\GetSet\\2", FormatEmbs, sizeof(FormatEmbs)},
    };
    for (const auto& entry : entries) {
        auto hr = addDefault(entry.path, entry.value, entry.bytes);
        if (hr != Ok) return hr;
    }
    return Ok;
}

HResult registerFactoryInternal(bool allowOutsidePowerPoint) {
    if (factoryRegistered.load()) return Ok;
    if (!allowOutsidePowerPoint && (!insidePowerPoint() || !pthread_main_np())) return AccessDenied;
    auto hr = loadOfficeApi();
    if (hr != Ok) { lastRegistrationResult = hr; return hr; }
    const auto image = ownImagePath();
    hr = ppt_bridge::installPowerPointTransport(image.c_str(), "0.1.0");
    if (hr != Ok) { lastRegistrationResult = hr; return hr; }

    ClassFactory* existing = nullptr;
    auto lookup = getClassObject(MathTypeWindowsClassId, 0x15, nullptr, ClassFactoryId, reinterpret_cast<void**>(&existing));
    if (existing) {
        existing->Release();
        lastRegistrationResult = Conflict;
        return Conflict;
    }
    if (lookup != NotRegistered && lookup != ClassNotAvailable) {
        lastRegistrationResult = lookup < 0 ? lookup : Unexpected;
        return lastRegistrationResult.load();
    }

    auto mapping = checkEquationMapping();
    if (mapping == InvalidClassString || mapping == NotRegistered) {
        // Attempt in-process write (works in registry-generation/isolated mode;
        // normal PowerPoint processes rely on the preloaded EquationLab.reg).
        if (writeEquationMapping(loadOfficeFramework("WLMKernel")) == Ok) {
            mapping = checkEquationMapping();
        }
    }
    progIdReady = (mapping == Ok);

    if (!allowOutsidePowerPoint && !retainOwnImage()) {
        lastRegistrationResult = Unexpected;
        return Unexpected;
    }

    hr = registerClass(MathTypeWindowsClassId, static_cast<ClassFactory*>(&factory), 0x15, 1, &classCookie);
    if (hr < 0) { lastRegistrationResult = hr; return hr; }

    ClassFactory* active = nullptr;
    hr = getClassObject(MathTypeWindowsClassId, 1, nullptr, ClassFactoryId, reinterpret_cast<void**>(&active));
    const bool ownsLookup = (hr == Ok && active == static_cast<ClassFactory*>(&factory));
    if (active) active->Release();
    if (!ownsLookup) {
        (void)revokeClass(classCookie);
        lastRegistrationResult = hr < 0 ? hr : Conflict;
        return lastRegistrationResult.load();
    }

    factoryRegistered = true;
    lastRegistrationResult = Ok;
    return Ok;
}

std::int32_t currentRegistrationState() {
    if (!factoryRegistered.load()) return 0;
    return progIdReady.load() ? 1 : 2;
}

} // namespace

#define EXPORT extern "C" __attribute__((visibility("default")))

EXPORT HResult ELPptInitialize() {
    return registerFactoryInternal(false);
}

EXPORT std::int32_t ELPptRegistrationState() {
    return currentRegistrationState();
}

EXPORT std::int32_t ELPptTransportActive() {
    return ppt_bridge::transportActive();
}

EXPORT HResult ELPptStartInsert() {
    if (!insidePowerPoint() || !pthread_main_np()) return AccessDenied;
    if (!factoryRegistered.load()) return NotRegistered;
    if (!progIdReady.load()) return InvalidClassString;
    return ppt_bridge::startInsertSession();
}

EXPORT std::int32_t ELPptHasPendingInsert() {
    return ppt_bridge::hasPendingInsert();
}

EXPORT std::int32_t ELPptPendingInsertWidthPt100() {
    return ppt_bridge::pendingInsertWidthPt100();
}

EXPORT std::int32_t ELPptPendingInsertHeightPt100() {
    return ppt_bridge::pendingInsertHeightPt100();
}

EXPORT std::int32_t ELPptAcknowledgePump() {
    return ppt_bridge::acknowledgeMacroPump();
}

EXPORT HResult ELPptFinishInsert(std::int32_t status) {
    if (!insidePowerPoint() || !pthread_main_np()) return AccessDenied;
    return ppt_bridge::finishPendingInsert(status);
}

EXPORT HResult ELPptOpenEditor() {
    if (!insidePowerPoint() || !pthread_main_np()) return AccessDenied;
    return ppt_bridge::openEquationLabWindow();
}

EXPORT HResult ELPptWriteStartupReceipt() {
    if (!insidePowerPoint() || !pthread_main_np()) return AccessDenied;
    return ppt_bridge::writePowerPointReceipt(true, currentRegistrationState(), progIdReady.load(), lastRegistrationResult.load());
}

EXPORT HResult ELPptWriteConnectionReceipt() {
    if (!insidePowerPoint() || !pthread_main_np()) return AccessDenied;
    return ppt_bridge::writePowerPointReceipt(false, currentRegistrationState(), progIdReady.load(), lastRegistrationResult.load());
}

EXPORT std::int32_t ELPptDiagnostic(std::uint32_t metric) {
    return diagnosticValue(metric);
}

EXPORT HResult ELPptStartWorkspacePolling() {
    if (!insidePowerPoint() || !pthread_main_np()) return AccessDenied;
    return ppt_bridge::startWorkspacePolling(false);
}

EXPORT HResult ELPptReportWorkspace(const char* jsonUtf8) {
    if (!insidePowerPoint() || !pthread_main_np()) return AccessDenied;
    return ppt_bridge::reportWorkspaceJson(jsonUtf8);
}

EXPORT HResult ELPptNotifyWorkspacePublished() {
    if (!insidePowerPoint() || !pthread_main_np()) return AccessDenied;
    return ppt_bridge::notifyWorkspacePublished();
}

EXPORT std::int32_t ELPptAckWorkspaceCommand() {
    return ppt_bridge::acknowledgeWorkspaceCommand();
}

EXPORT std::int32_t ELPptMarkActivationMatch(std::int32_t matchFlags) {
    if (!insidePowerPoint() || !pthread_main_np()) return 0;
    return ppt_bridge::markActivationMatch(matchFlags);
}

EXPORT std::int32_t ELPptBeginActivation() {
    if (!insidePowerPoint() || !pthread_main_np()) return 0;
    return ppt_bridge::beginActivation();
}

EXPORT std::int32_t ELPptEndActivation() {
    if (!insidePowerPoint() || !pthread_main_np()) return 0;
    return ppt_bridge::endActivation();
}

EXPORT HResult ELPptFinishWorkspaceCommand(std::int32_t status) {
    if (!insidePowerPoint() || !pthread_main_np()) return AccessDenied;
    return ppt_bridge::finishWorkspaceCommand(status);
}

// Standalone test-only entrypoints; disabled inside Microsoft PowerPoint.
EXPORT HResult ELPptTestRegisterInProcess() {
    if (insidePowerPoint()) return InvalidArgument;
    return registerFactoryInternal(true);
}

EXPORT HResult ELPptTestWriteRegistryEntries() {
    if (insidePowerPoint()) return InvalidArgument;
    auto hr = loadOfficeApi();
    if (hr != Ok) return hr;
    hr = writeEquationMapping(loadOfficeFramework("WLMKernel"));
    if (hr != Ok) return hr;
    return checkEquationMapping();
}

EXPORT void ELPptTestConfigureTransport(const char* baseUrl, void (*launchHook)(const char*), void (*pumpHook)(const char*)) {
    if (insidePowerPoint()) return;
    ppt_bridge::setPowerPointTransportBaseURL(baseUrl);
    ppt_bridge::setPowerPointTestHooks(launchHook, pumpHook);
}

EXPORT HResult ELPptTestStartInsert() {
    if (insidePowerPoint()) return InvalidArgument;
    if (!factoryRegistered.load()) return NotRegistered;
    return ppt_bridge::startInsertSession();
}

EXPORT HResult ELPptTestFinishInsert(std::int32_t status) {
    if (insidePowerPoint()) return InvalidArgument;
    return ppt_bridge::finishPendingInsert(status);
}

EXPORT HResult ELPptTestWriteStartupReceipt(const char* directory) {
    if (insidePowerPoint()) return InvalidArgument;
    ppt_bridge::setPowerPointReceiptDirectory(directory);
    return ppt_bridge::writePowerPointReceipt(true, currentRegistrationState(), progIdReady.load(), lastRegistrationResult.load());
}

EXPORT HResult ELPptTestStartWorkspacePolling(const char* directory) {
    if (insidePowerPoint()) return InvalidArgument;
    if (directory && directory[0]) ppt_bridge::setPowerPointReceiptDirectory(directory);
    return ppt_bridge::startWorkspacePolling(true);
}

EXPORT void ELPptTestStopWorkspacePolling() {
    if (insidePowerPoint()) return;
    ppt_bridge::stopWorkspacePolling();
}

EXPORT HResult ELPptTestReportWorkspace(const char* jsonUtf8) {
    if (insidePowerPoint()) return InvalidArgument;
    return ppt_bridge::reportWorkspaceJson(jsonUtf8);
}

EXPORT HResult ELPptTestNotifyWorkspacePublished() {
    if (insidePowerPoint()) return InvalidArgument;
    return ppt_bridge::notifyWorkspacePublished();
}

EXPORT HResult ELPptTestFinishWorkspaceCommand(std::int32_t status) {
    if (insidePowerPoint()) return InvalidArgument;
    return ppt_bridge::finishWorkspaceCommand(status);
}

EXPORT std::int32_t ELPptTestMarkActivationMatch(std::int32_t matchFlags) {
    if (insidePowerPoint()) return 0;
    return ppt_bridge::markActivationMatch(matchFlags);
}

EXPORT std::int32_t ELPptTestBeginActivation() {
    if (insidePowerPoint()) return 0;
    return ppt_bridge::beginActivation();
}

EXPORT std::int32_t ELPptTestEndActivation() {
    if (insidePowerPoint()) return 0;
    return ppt_bridge::endActivation();
}

EXPORT std::uint32_t ELPptTestLiveObjectCount() {
    if (insidePowerPoint()) return 0;
    return liveEquationObjects();
}

EXPORT std::uint32_t ELPptTestSnapshotBackgroundReads() {
    if (insidePowerPoint()) return 0;
    return ppt_bridge::snapshotBackgroundReadCount();
}

EXPORT HResult ELPptTestRevokeFactory() {
    if (insidePowerPoint()) return InvalidArgument;
    if (!factoryRegistered.load()) return Ok;
    auto hr = revokeClass ? revokeClass(classCookie) : NotImplemented;
    classCookie = 0;
    factoryRegistered = false;
    return hr;
}
