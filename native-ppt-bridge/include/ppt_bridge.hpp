#pragma once
#include "ole_object_abi.hpp"
#include "interop_runtime.hpp"
#include "diagnostics.hpp"
#include <cstddef>
#include <cstdint>
#include <vector>

namespace ppt_bridge {

using Bytes = std::vector<std::uint8_t>;

struct PendingInsertPayload {
    Bytes native;
    Bytes pdf;
    bridge_probe::SizeL extent{2540, 1270};
};

// Provided by ppt_transport.mm and called by ppt_equation_object.cpp.
bridge_probe::HResult consumePendingInsert(Bytes& native, Bytes& pdf, bridge_probe::SizeL& extent);
bridge_probe::HResult openLiveEditSession(std::uint64_t session, const std::uint8_t* bytes, std::size_t size, void* context);
void cancelLiveEditSession(std::uint64_t session, void* context);

// Transport lifecycle and VBA entrypoints implemented in ppt_transport.mm.
bridge_probe::HResult installPowerPointTransport(const char* bundlePath, const char* helperVersion);
void setPowerPointTransportBaseURL(const char* url);
void setPowerPointReceiptDirectory(const char* directory);
void setPowerPointTestHooks(void (*launchHook)(const char* url), void (*pumpHook)(const char* macro));
std::int32_t transportActive();
bridge_probe::HResult startInsertSession();
std::int32_t hasPendingInsert();
std::int32_t pendingInsertWidthPt100();
std::int32_t pendingInsertHeightPt100();
std::int32_t acknowledgeMacroPump();
bridge_probe::HResult finishPendingInsert(std::int32_t status);
bridge_probe::HResult openEquationLabWindow();
bridge_probe::HResult writePowerPointReceipt(bool startup, std::int32_t registrationState, bool progIdResolved, bridge_probe::HResult registrationResult);

// PowerPoint workspace discovery and command polling.
bridge_probe::HResult startWorkspacePolling(bool allowOutsidePowerPoint = false);
void stopWorkspacePolling();
bridge_probe::HResult reportWorkspaceJson(const char* jsonUtf8);
bridge_probe::HResult notifyWorkspacePublished();
std::int32_t acknowledgeWorkspaceCommand();
std::int32_t markActivationMatch(std::int32_t matchFlags);
std::int32_t beginActivation();
std::int32_t endActivation();
bridge_probe::HResult finishWorkspaceCommand(std::int32_t status);
std::uint32_t snapshotBackgroundReadCount();

} // namespace ppt_bridge
