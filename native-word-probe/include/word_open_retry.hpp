#pragma once
#import <Foundation/Foundation.h>
#include <cerrno>

namespace bridge_probe::word_open {
enum class Kind { Edit, Insertion };
enum class Recovery { Fail, Retry, Wake, Reconnect };

// Only an insertion open can replay an ambiguous POST with the same random
// session and capture. Keep OLE activation restricted to connection refusals.
inline Recovery recovery(NSError* error,Kind kind){
    const bool insertion=kind==Kind::Insertion;
    auto posix=[insertion](NSInteger code){
        if(code==ECONNREFUSED)return Recovery::Wake;
        if(insertion&&(code==ECONNRESET||code==EPIPE||code==ECONNABORTED||
                       code==ENOTCONN||code==ETIMEDOUT))return Recovery::Reconnect;
        return Recovery::Fail;
    };
    for(unsigned depth=0;error&&depth<=4;++depth){
        if([error.domain isEqual:@"NativeEquationHTTP"])
            return insertion&&error.code==503?Recovery::Retry:Recovery::Fail;
        if([error.domain isEqual:NSURLErrorDomain]||[error.domain isEqual:@"kCFErrorDomainCFNetwork"]){
            if(error.code==NSURLErrorCancelled)return Recovery::Fail;
            if(insertion&&error.code==NSURLErrorCannotConnectToHost)return Recovery::Wake;
            if(insertion&&(error.code==NSURLErrorNetworkConnectionLost||error.code==NSURLErrorTimedOut))
                return Recovery::Reconnect;
        }
        if([error.domain isEqual:NSPOSIXErrorDomain]){
            if(auto action=posix(error.code);action!=Recovery::Fail)return action;
        }
        NSNumber* code=error.userInfo[@"_kCFStreamErrorCodeKey"],*domain=error.userInfo[@"_kCFStreamErrorDomainKey"];
        if([code isKindOfClass:NSNumber.class]&&[domain isKindOfClass:NSNumber.class]&&
           domain.integerValue==1){
            if(auto action=posix(code.integerValue);action!=Recovery::Fail)return action;
        }
        id underlying=error.userInfo[NSUnderlyingErrorKey];
        error=[underlying isKindOfClass:NSError.class]?underlying:nil;
    }
    return Recovery::Fail;
}
}
