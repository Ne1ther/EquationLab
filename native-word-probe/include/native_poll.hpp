#pragma once

namespace bridge_probe::native_poll {
// Short test intervals also shorten the server wait. A fast, empty reply
// from an older service still uses the original client-side timer.
constexpr int waitMilliseconds(int interval) {
    return interval < 100 ? (interval > 0 ? interval : 1) : 1500;
}
// Old services may ignore waitMs or reject it altogether. Count time already
// spent in the request towards the ordinary client-side polling period.
constexpr int idleDelay(int interval, int waitMs, double elapsedSeconds) {
    const double elapsedMs=elapsedSeconds*1000.0;
    if(elapsedMs>=interval||(waitMs>0&&elapsedMs>=waitMs/2.0))return 0;
    return interval-static_cast<int>(elapsedMs);
}
}
