// Exercise the production capture decoder without loading Word or creating UI.
#include "ribbon_commands.mm"
#include <ffi/ffi.h>
#include <iostream>
#include <stdexcept>
namespace {std::int32_t testGeneration=0;}
extern "C" std::int32_t MathTypeBridgeMathTypeRegistrationState(){return 0;}
void EquationLabDocumentContextDidCapture(){}
void EquationLabPublishDocumentCataloguePart(NSDictionary*){}
void EquationLabDocumentContextDidClear(){}
void EquationLabDocumentContextDidClearSelection(){}
void EquationLabDocumentContextWillCapture(){}
extern "C" std::int32_t MathTypeBridgeDocumentCaptureRequestToken(){return 0;}
void EquationLabDocumentContextDidCloseIdentity(std::int32_t){}
std::int32_t EquationLabBeginWordInsertion(NSURL*,NSDictionary*,NSDictionary*,std::int32_t,bool){return -1;}
std::int32_t EquationLabQueueEditorTool(NSString*){return -1;}
bool EquationLabWordInsertionActive(){return false;}
std::int32_t EquationLabWordInsertionInline(){return 0;}
std::int32_t EquationLabWordInsertionNumberingNext(){return 0;}
void EquationLabCancelWordInsertion(){}
NSData* EquationLabClaimWordInsertion(std::int32_t*){return nil;}
std::int32_t EquationLabTakeWordInsertionFile(){return 0;}
std::int32_t EquationLabWordInsertionFileNameNext(){return 0;}
void EquationLabFinishWordInsertion(bool){}
void EquationLabFinishWordInsertionUncertain(){}
std::int32_t EquationLabFinishClaimedWordInsertion(std::int32_t,WordInsertionOutcome){return 1;}
std::int32_t EquationLabWordInsertionError(){return 0;}
std::int32_t EquationLabTakeInsertionTargetCheck(){return 0;}
std::int32_t EquationLabInsertionTargetCheckToken(){return 0;}
std::int32_t EquationLabFinishInsertionTargetCheck(std::int32_t){return 1;}
std::int32_t EquationLabTakeInsertionDocumentRequest(){return 0;}
std::int32_t EquationLabInsertionDocumentRequestToken(){return 0;}
std::int32_t EquationLabFinishInsertionDocumentCapture(NSDictionary*){return -1;}
void EquationLabFailInsertionDocumentCapture(){}
namespace bridge_probe {
void publishWordWorkspace(NSDictionary*,NSArray<NSDictionary*>*,BOOL){}
NSNumber* wordWorkspaceNumberingRevision(NSString*){return nil;}
void closeWordWorkspaceIdentity(NSString*){}
std::int32_t diagnosticValue(std::uint32_t){return testGeneration;}
std::int32_t takeWordDocumentRequest(BOOL){return 0;}
NSDictionary* wordDocumentRequestEnvelope(std::int32_t){return nil;}
BOOL wordDocumentRequestIsCurrent(std::int32_t){return NO;}
BOOL beginWordDocumentRequest(std::int32_t){return NO;}
std::int32_t currentWordDocumentRequestToken(){return 0;}
std::int32_t finishWordDocumentRequest(std::int32_t,NSString*,NSString*){return -1;}
}
namespace {
void check(bool value,const char* message){if(!value)throw std::runtime_error(message);}
// Test-only barrier. Production never waits for encoding in a Word callback.
NSString* resolvedXML(id value){
    dispatch_semaphore_t done=dispatch_semaphore_create(0);
    __block NSString* resolved=nil;
    dispatch_async(wordEncodingQueue(),^{
        if(!NSThread.isMainThread)resolved=wordXML(value);
        dispatch_semaphore_signal(done);
    });
    check(!dispatch_semaphore_wait(done,dispatch_time(DISPATCH_TIME_NOW,3*NSEC_PER_SEC)),"encoding timeout");
    return resolved;
}
double testPictureRangeBudget(){
    @autoreleasepool {
        constexpr NSUInteger MiB=1024*1024;
        NSString* first=[@"<a/>" stringByPaddingToLength:4*MiB withString:@" " startingAtIndex:0];
        NSString* last=[@"<b/>" stringByPaddingToLength:5*MiB withString:@" " startingAtIndex:0];
        NSString* header=@"ELPART1\n93\n2\n9\n0\n2\n1\n1\nLarge.docx\n";
        NSString* prefix=[header stringByAppendingString:last];
        NSString* picture=@"<pkg:part pkg:name=\"/word/media/image.PNG\"><pkg:binaryData>";
        NSString* tail=@"</pkg:binaryData></pkg:part>";
        NSMutableString* packet=[prefix mutableCopy];
        [packet appendString:[picture stringByPaddingToLength:120*MiB-tail.length withString:@"A" startingAtIndex:0]];
        [packet appendString:tail];
        NSString* start=[@"ELPART1\n93\n2\n9\n0\n2\n0\n0\nLarge.docx\n" stringByAppendingString:first];
        check(packet.length-header.length==125*MiB,"picture budget fixture length");
        dispatch_semaphore_t gate=dispatch_semaphore_create(0);
        dispatch_async(wordEncodingQueue(),^{dispatch_semaphore_wait(gate,dispatch_time(DISPATCH_TIME_NOW,5*NSEC_PER_SEC));});
        check([decodeDocumentContext(start)[@"partPending"] boolValue],"first 4 MiB part failed");
        const auto began=CFAbsoluteTimeGetCurrent();
        NSDictionary* merged=decodeDocumentContext(packet);
        const auto ms=(CFAbsoluteTimeGetCurrent()-began)*1000;
        dispatch_semaphore_signal(gate);
        check(merged&&!documentParts,"strippable picture counted against document or shared queue limit");
        NSData* packed=[[NSData alloc] initWithBase64EncodedString:resolvedXML(merged[@"ooxml"]) options:0];
        NSData* json=[packed decompressedDataUsingAlgorithm:NSDataCompressionAlgorithmZlib error:nil];
        check(json&&[[NSJSONSerialization JSONObjectWithData:json options:0 error:nil] isEqual:@[first,last]],"4+125 MiB merge lost XML or retained the 120 MiB picture");
        [packet replaceCharactersInRange:NSMakeRange(prefix.length,picture.length) withString:@"<not-an-image>"];
        check([decodeDocumentContext(start)[@"partPending"] boolValue]&&!decodeDocumentContext(packet)&&!documentParts,"net XML over 128 MiB bypassed the hard limit");
        return ms;
    }
}
NSString* captureViaMemory(NSString* text){
    NSMutableData* bytes=nil;
    if(text.length>4096){
        bytes=[NSMutableData dataWithBytes:"\xff\xfe" length:2];
        [bytes appendData:[text dataUsingEncoding:NSUTF16LittleEndianStringEncoding]];
    }else{
        bytes=[[text dataUsingEncoding:NSUTF8StringEncoding] mutableCopy];
    }
    NSData* captured=copyCapturePayload(bytes.bytes,static_cast<std::int32_t>(bytes.length));
    memset(bytes.mutableBytes,0,bytes.length);
    return documentCaptureText(captured);
}
std::int32_t readCaptureThroughFFI(std::int32_t action,const void* bytes,std::int32_t length){
    return action==4&&[documentCaptureText(copyCapturePayload(bytes,length)) isEqual:@"capture"]?73:-1;
}
void testCaptureFFI(){
    ffi_cif cif{};
    ffi_type* types[]={&ffi_type_sint32,&ffi_type_pointer,&ffi_type_sint32};
    std::int32_t action=4,length=7;
    const void* bytes="capture";
    void* arguments[]={&action,&bytes,&length};
    ffi_arg returned=0;
    check(ffi_prep_cif(&cif,FFI_DEFAULT_ABI,3,&ffi_type_sint32,types)==FFI_OK,"Word capture FFI ABI preparation failed");
    ffi_call(&cif,FFI_FN(readCaptureThroughFFI),&returned,arguments);
    check(static_cast<std::int32_t>(returned)==73,"Word capture FFI changed the argument layout");
    check(!copyCapturePayload(nullptr,7)&&!copyCapturePayload(bytes,-1)&&!copyCapturePayload(bytes,MaximumCaptureBytes+1),"memory capture accepted missing or oversized bytes");
    check(MathTypeBridgeSubmitWordCaptureV2(action,bytes,length)==-1,"memory capture bypassed Word host guard");
}
void testLegacyCaptureReplacement(NSURL* parent){
    NSURL* directory=[parent URLByAppendingPathComponent:@".EquationLab" isDirectory:YES];
    check([NSFileManager.defaultManager createDirectoryAtURL:directory withIntermediateDirectories:NO attributes:@{NSFilePosixPermissions:@0700} error:nil],"legacy capture fixture directory failed");
    NSData* old=[@"old capture" dataUsingEncoding:NSUTF8StringEncoding];
    NSData* fresh=[@"replacement capture" dataUsingEncoding:NSUTF8StringEncoding];
    for(const bool insertion:{false,true}){
        NSURL* path=[directory URLByAppendingPathComponent:insertion?@"ribbon-insertion-context.txt":@"document-context.txt"];
        check([old writeToURL:path atomically:NO],"legacy capture fixture write failed");
        // The writer replaces the path after the reader has bound to the old
        // inode. Reading that inode must never affect the replacement.
        const int fd=open(path.fileSystemRepresentation,O_RDONLY|O_NOFOLLOW|O_CLOEXEC);
        check(fd>=0&&[fresh writeToURL:path atomically:YES],"legacy capture replacement failed");
        check(!readInputFile(fd,MaximumCaptureBytes,true),"legacy reader accepted a superseded capture inode");
        check([legacyCaptureFile(directory,insertion) isEqual:fresh],"legacy consumer did not read the replacement capture");
        check([[NSData dataWithContentsOfURL:path] isEqual:fresh],"legacy consumer deleted or rewrote the replacement capture");
    }
}
}
int main(int argc,char** argv){@autoreleasepool{try{
    check(argc==2,"saved snapshot fixture path required");
    NSString* source=[NSString stringWithUTF8String:argv[1]];
    testCaptureFFI();
    testLegacyCaptureReplacement([NSURL fileURLWithPath:source].URLByDeletingLastPathComponent);
    NSData* originalSavedBytes=[NSData dataWithContentsOfFile:source];check(originalSavedBytes.length>0,"saved fixture unavailable");
    NSString* savedIdentityText=[NSString stringWithFormat:@"%@:42",documentProcessIdentity()];
    auto savedPacket=^NSString*(int nonce,int identity,int snapshot,int index){return [NSString stringWithFormat:@"ELREUSE1\n%d\n%d\n%d\n%d",nonce,identity,snapshot,index];};
    auto freshSavedSnapshot=^{
        check([originalSavedBytes writeToFile:source atomically:YES],"cannot restore saved fixture");
        BOOL selected=NO;NSString* recordedPath=nil;struct stat recorded{};
        NSString* input=[NSString stringWithFormat:@"ELFILE1\n0\n42\n71\n0\n2\nfixture.docx\n%@",source];
        NSDictionary* context=decodeDocumentContext(captureViaMemory(input),&selected,&recordedPath,&recorded);
        check(context&&[context[@"encoding"] isEqual:@"docx-base64"]&&[context[@"identity"] isEqual:savedIdentityText]&&[recordedPath isEqual:source],"saved file capture failed");
        check(!context[@"path"]&&!context[@"fileIdentity"],"private source leaked into public context");
        rememberReusableSaved(context,recordedPath,recorded);
        check(reuseSavedDocumentCaptureText(savedPacket(0,42,71,0),NO)==1,"saved file not available for peek");
    };
    freshSavedSnapshot();
    check(reuseSavedDocumentCaptureText(savedPacket(0,43,71,0),NO)==0&&reuseSavedDocumentCaptureText(savedPacket(0,42,72,0),NO)==0,"peek accepted another document or snapshot");
    check(reuseSavedDocumentCaptureText(savedPacket(0,42,71,1),NO)==0&&reuseSavedDocumentCaptureText([savedPacket(0,42,71,0) stringByAppendingString:@"\n"],NO)==0,"malformed peek accepted");
    int oldNonce=EquationLabIssuePreCapturedDocumentActivationNonce(@{@"identity":savedIdentityText,@"index":@1});
    check(oldNonce>0&&reuseSavedDocumentCaptureText(savedPacket(oldNonce,42,71,1),YES)==0,"matching live file did not reuse with a fresh nonce");
    check(EquationLabArmPreCapturedDocumentActivation(@{@"nonce":@(oldNonce),@"identity":savedIdentityText,@"snapshot":@71,@"index":@1}),"reused context could not arm exact target");
    NSDictionary* consumed=EquationLabTakePreCapturedDocumentActivation();
    check([consumed[@"_preCapturedActivation"] boolValue]&&[consumed[@"index"] intValue]==1&&[consumed[@"captureToken"] intValue]==oldNonce&&!consumed[@"path"],"reused candidate lost exact binding or leaked its private path");
    check(reuseSavedDocumentCaptureText(savedPacket(oldNonce,42,71,1),YES)<0,"consumed nonce reused");
    int newNonce=EquationLabIssuePreCapturedDocumentActivationNonce(@{@"identity":savedIdentityText,@"index":@1});
    check(reuseSavedDocumentCaptureText(savedPacket(oldNonce,42,71,1),YES)<0&&reuseSavedDocumentCaptureText(savedPacket(newNonce,42,71,0),YES)<0,"old nonce or mismatched index accepted");
    preCaptureExpiry=[NSDate dateWithTimeIntervalSinceNow:-1];
    check(reuseSavedDocumentCaptureText(savedPacket(newNonce,42,71,1),YES)<0,"expired nonce accepted");
    ++testGeneration;check(reuseSavedDocumentCaptureText(savedPacket(0,42,71,0),NO)==0&&!reusableSavedContext,"generation change retained reusable snapshot");
    freshSavedSnapshot();
    struct stat oldStat{};check(bridge_probe::savedFileIdentity(source,oldStat),"same-size fixture stat failed");
    int fd=open(source.fileSystemRepresentation,O_WRONLY|O_CLOEXEC);check(fd>=0,"same-size fixture open failed");
    char changed=0;check(pwrite(fd,&changed,1,0)==1,"same-size rewrite failed");close(fd);
    struct stat changedStat{};check(bridge_probe::savedFileIdentity(source,changedStat)&&oldStat.st_size==changedStat.st_size&&!bridge_probe::snapshot_zip::sameFile(oldStat,changedStat),"same-size rewrite did not alter identity");
    check(reuseSavedDocumentCaptureText(savedPacket(0,42,71,0),NO)==0&&!reusableSavedContext,"same-size rewrite reused old snapshot");
    freshSavedSnapshot();check([originalSavedBytes writeToFile:source atomically:YES],"atomic replacement failed");
    check(reuseSavedDocumentCaptureText(savedPacket(0,42,71,0),NO)==0&&!reusableSavedContext,"renamed replacement reused old snapshot");
    freshSavedSnapshot();
    int raceNonce=EquationLabIssuePreCapturedDocumentActivationNonce(@{@"identity":savedIdentityText,@"index":@1});
    check(reuseSavedDocumentCaptureText(savedPacket(0,42,71,0),NO)==1&&[originalSavedBytes writeToFile:source atomically:YES],"peek race setup failed");
    check(reuseSavedDocumentCaptureText(savedPacket(raceNonce,42,71,1),YES)<0&&!preCaptureCandidate&&!reusableSavedContext,"replacement between peek and commit produced a reused candidate");
    freshSavedSnapshot();raceNonce=EquationLabIssuePreCapturedDocumentActivationNonce(@{@"identity":savedIdentityText,@"index":@1});
    check(reuseSavedDocumentCaptureText(savedPacket(0,42,71,0),NO)==1,"generation race setup failed");++testGeneration;
    check(reuseSavedDocumentCaptureText(savedPacket(raceNonce,42,71,1),YES)<0&&!preCaptureCandidate&&!reusableSavedContext,"edit between peek and commit produced a reused candidate");
    freshSavedSnapshot();NSString* linkTarget=[source stringByAppendingString:@".target"];
    check([originalSavedBytes writeToFile:linkTarget atomically:YES]&&unlink(source.fileSystemRepresentation)==0&&symlink(linkTarget.fileSystemRepresentation,source.fileSystemRepresentation)==0,"symlink replacement failed");
    check(reuseSavedDocumentCaptureText(savedPacket(0,42,71,0),NO)==0&&!reusableSavedContext,"symlink reused old snapshot");
    unlink(source.fileSystemRepresentation);unlink(linkTarget.fileSystemRepresentation);
    freshSavedSnapshot();check(unlink(source.fileSystemRepresentation)==0&&reuseSavedDocumentCaptureText(savedPacket(0,42,71,0),NO)==0&&!reusableSavedContext,"unlinked source reused old snapshot");
    freshSavedSnapshot();reusableSavedExpiry=[NSDate dateWithTimeIntervalSinceNow:-1];
    check(reuseSavedDocumentCaptureText(savedPacket(0,42,71,0),NO)==0&&!reusableSavedContext,"expired saved snapshot remained reusable");
    freshSavedSnapshot();clearDocumentCaptureState();check(!reusableSavedContext&&!reusableSavedPath,"document clear retained saved snapshot");
    struct stat limitIdentity{};check(bridge_probe::savedFileIdentity(source,limitIdentity),"size limit fixture stat failed");
    NSString* oversized=[@"a" stringByPaddingToLength:MaxReusableSavedBytes/sizeof(unichar)+1 withString:@"a" startingAtIndex:0];
    NSDictionary* oversizedContext=@{@"identity":savedIdentityText,@"snapshot":@71,@"index":@0,@"count":@2,@"encoding":@"docx-base64",@"ooxml":oversized};
    rememberReusableSaved(oversizedContext,source,limitIdentity);
    check(!reusableSavedContext&&reuseSavedDocumentCaptureText(savedPacket(0,42,71,0),NO)==0,"oversized saved snapshot retained");
    using namespace bridge_probe::numbering_prompt;
    check(request(@"ELNUM1\nformat\n(#C1.#E1)\n\n")!=nil,"native numbering format packet rejected");
    check(request(@"ELNUM1\ncontext\n3\n2\n")!=nil,"native chapter/section packet rejected");
    check(!request(@"ELNUM1\ncontext\n0\n2\n"),"zero chapter accepted");
    check(!request(@"ELNUM1\nformat\n(#E1.#E1)\n\n"),"duplicate equation counter accepted");
    check(!request(@"ELNUM1\nformat\n(#C1)\n\n"),"format without equation accepted");
    check(!request(@"ELNUM1\nformat\n(#E1)\nextra\n"),"unexpected numbering prompt field accepted");
    result=@"式(#C1.#E1)";cursor=0;NSMutableString* copy=[NSMutableString string];
    for(std::int32_t unit=nextCharacter();unit;unit=nextCharacter())[copy appendFormat:@"%C",static_cast<unichar>(unit)];
    check([copy isEqual:@"式(#C1.#E1)"]&&!result&&nextCharacter()==0,"numbering response changed Unicode or was replayed");
    NSString* unicodeCapture=@"ELCTX4\n1\n2\n3\n0\n论文.docx\n<pkg>中文</pkg>";
    NSMutableData* unicodeBytes=[NSMutableData dataWithBytes:"\xff\xfe" length:2];[unicodeBytes appendData:[unicodeCapture dataUsingEncoding:NSUTF16LittleEndianStringEncoding]];
    check([documentCaptureText(unicodeBytes) isEqual:unicodeCapture],"bulk VBA UTF-16 capture changed Unicode or retained its BOM");
    check([documentCaptureText([unicodeCapture dataUsingEncoding:NSUTF8StringEncoding]) isEqual:unicodeCapture],"legacy UTF-8 capture failed");
    NSString* largeXML=[@"<package>" stringByPaddingToLength:5*1024*1024 withString:@" " startingAtIndex:0];
    dispatch_semaphore_t gate=dispatch_semaphore_create(0);
    dispatch_async(wordEncodingQueue(),^{dispatch_semaphore_wait(gate,dispatch_time(DISPATCH_TIME_NOW,3*NSEC_PER_SEC));});
    NSDictionary* largeContext=decodeDocumentContext(captureViaMemory([@"ELCTX4\n1\n2\n3\n0\nLarge.docx\n" stringByAppendingString:largeXML]));
    check([largeContext[@"encoding"] isEqual:@"deflate-base64"]&&!wordXML(largeContext[@"ooxml"]),"VBA waited for deflate");
    dispatch_semaphore_signal(gate);
    NSData* packed=[[NSData alloc] initWithBase64EncodedString:resolvedXML(largeContext[@"ooxml"]) options:0];
    NSData* expanded=[packed decompressedDataUsingAlgorithm:NSDataCompressionAlgorithmZlib error:nil];
    check([[[NSString alloc] initWithData:expanded encoding:NSUTF8StringEncoding] isEqual:largeXML],"compressed capture changed its UTF-8 XML");
    check([largeContext[@"captureToken"] intValue]==1&&[largeContext[@"snapshot"] intValue]==3,"compression changed activation binding");
    NSString* withPictures=@"<pkg:package><pkg:part pkg:name=\"/word/document.xml\"><pkg:xmlData><x>keep</x></pkg:xmlData></pkg:part><pkg:part pkg:name=\"/word/media/image.PNG\"><pkg:binaryData>AAAA</pkg:binaryData></pkg:part><pkg:part pkg:name=\"/word/embeddings/formula.bin\"><pkg:binaryData>BBBB</pkg:binaryData></pkg:part></pkg:package>";
    NSString* noPictures=withoutSnapshotPictures(withPictures);
    check([noPictures containsString:@"<x>keep</x>"]&&[noPictures containsString:@"BBBB"]&&![noPictures containsString:@"AAAA"],"picture stripping changed XML/OLE or retained cached image bytes");
    check(!withoutSnapshotPictures(@"<pkg:package><pkg:part pkg:name=\"bad.png\">"),"truncated Word part accepted");
    NSString* partA=@"ELPART1\n91\n2\n7\n0\n2\n0\n0\nParts.docx\n<a>first</a>";
    NSString* partB=@"ELPART1\n91\n2\n7\n0\n2\n1\n1\nParts.docx\n<b>second</b>";
    check([decodeDocumentContext(captureViaMemory(partA))[@"partPending"] boolValue],"first range exposed an incomplete document");
    BOOL partsSelected=NO;NSDictionary* parts=decodeDocumentContext(captureViaMemory(partB),&partsSelected);
    check(partsSelected&&[parts[@"encoding"] isEqual:@"parts-deflate-base64"]&&[parts[@"captureToken"] intValue]==91&&[parts[@"count"] intValue]==2,"range document lost its token/count");
    NSData* partJSON=[[[NSData alloc] initWithBase64EncodedString:resolvedXML(parts[@"ooxml"]) options:0] decompressedDataUsingAlgorithm:NSDataCompressionAlgorithmZlib error:nil];
    NSArray* partValues=[NSJSONSerialization JSONObjectWithData:partJSON options:0 error:nil];
    check(partValues.count==2&&[partValues[0] isEqual:@"<a>first</a>"]&&[partValues[1] isEqual:@"<b>second</b>"],"range assembly changed order or bytes");
    NSString* pictured=[@"ELPART1\n92\n2\n8\n0\n2\n0\n1\nParts.docx\n" stringByAppendingString:withPictures];
    NSDictionary* filtered=decodeDocumentContext(pictured);clearDocumentParts();
    NSData* cleaned=[[[NSData alloc] initWithBase64EncodedString:resolvedXML(filtered[@"ooxml"]) options:0] decompressedDataUsingAlgorithm:NSDataCompressionAlgorithmZlib error:nil];
    check([[NSJSONSerialization JSONObjectWithData:cleaned options:0 error:nil] isEqual:@[noPictures]],"range encoding retained pictures or changed OLE");
    const auto pictureMs=testPictureRangeBudget();
    NSDictionary* truncated=decodeDocumentContext([pictured substringToIndex:[pictured rangeOfString:@"</pkg:part>"].location]);
    check(truncated&&!resolvedXML(truncated[@"ooxml"]),"malformed deferred XML reached the wire");
    check(!decodeDocumentContext(partB),"orphan final range was accepted");
    check([decodeDocumentContext(partA)[@"partPending"] boolValue],"range restart failed");
    check(!decodeDocumentContext(partA),"duplicate range accepted");
    check([decodeDocumentContext(partA)[@"partPending"] boolValue],"range restart after duplicate failed");
    check(!decodeDocumentContext([partB stringByReplacingOccurrencesOfString:@"\n2\n7\n" withString:@"\n3\n7\n"]),"different document was mixed into range capture");
    check([decodeDocumentContext(partA)[@"partPending"] boolValue],"new range failed");clearDocumentParts();
    check(!decodeDocumentContext(partB),"cleared capture accepted a late range");
    NSDictionary* insertionContext=decodeDocumentContext(captureViaMemory(@"ELINS1\n2\n93\n30\n25\nPartial.docx\n<anchor/>"));
    check([insertionContext[@"scope"] isEqual:@"insertion"]&&[insertionContext[@"index"] intValue]==-1&&[insertionContext[@"anchorIndex"] intValue]==25&&[insertionContext[@"count"] intValue]==30,"partial insertion lost its exact anchor or count");
    check(decodeDocumentContext(@"ELINS1\n2\n94\n0\n-1\nEmpty.docx\n<empty/>")!=nil,"empty cursor fragment was rejected");
    check(!decodeDocumentContext(@"ELINS1\n2\n94\n0\n0\nEmpty.docx\n<empty/>"),"out-of-range insertion anchor accepted");
    check(!decodeDocumentContext(@"ELINS1\n2\n94\n30\n30\nBad.docx\n<anchor/>"),"insertion anchor past document count accepted");
    check([decodeDocumentContext(captureViaMemory(@"ELIPART1\n94\n2\n95\n0\n0\n0\n1\nEmpty.docx\n<empty/>"))[@"index"] intValue]==-1,"empty-document insertion enrichment was not decoded");
    NSString* insertionPartA=[partA stringByReplacingOccurrencesOfString:@"ELPART1" withString:@"ELIPART1"];
    check([decodeDocumentContext(insertionPartA)[@"partPending"] boolValue],"insertion range start failed");
    check(!decodeDocumentContext(partB),"edit range was mixed into insertion enrichment");
    NSString* requestId=[@"a" stringByPaddingToLength:64 withString:@"a" startingAtIndex:0];
    NSDictionary* request=@{@"requestId":requestId};
    NSArray* requestFields=[[@"ELDREQ2\n1\n" stringByAppendingFormat:@"%@\n0\n\n0\n0\n\n",requestId] componentsSeparatedByString:@"\n"];
    check(wordRequestFieldsMatch(requestFields,request),"current-document request rejected writer's zero snapshot/index fields");
    NSMutableArray* badRequest=[requestFields mutableCopy];badRequest[5]=@"";
    check(!wordRequestFieldsMatch(badRequest,request),"malformed empty snapshot accepted for current-document request");
    NSDictionary* targetRequest=@{@"requestId":requestId,@"target":@{@"identity":@"process:1",@"snapshot":@5,@"index":@2,@"nativeSha256":requestId}};
    NSArray* targetFields=[[@"ELDREQ2\n1\n" stringByAppendingFormat:@"%@\n1\nprocess:1\n5\n2\n%@\n",requestId,requestId] componentsSeparatedByString:@"\n"];
    check(wordRequestFieldsMatch(targetFields,targetRequest),"exact document request lost target fields");
    NSDictionary* revealRequest=@{@"requestId":requestId,@"target":targetRequest[@"target"],@"reveal":@YES};
    NSMutableArray* revealFields=[targetFields mutableCopy];revealFields[0]=@"ELDREQ4";
    check(wordRequestFieldsMatch(revealFields,revealRequest),"reveal sidecar lost its exact target");
    check(!wordRequestFieldsMatch(targetFields,revealRequest)&&!wordRequestFieldsMatch(revealFields,targetRequest),"reveal silently downgraded to an OLE activation");
    revealFields[6]=@"3";
    check(!wordRequestFieldsMatch(revealFields,revealRequest),"reveal sidecar accepted a changed ordinal");
    NSDictionary* explicitRequest=@{@"requestId":requestId,@"documentIdentity":@"process:inactive-42"};
    NSArray* explicitFields=[[@"ELDREQ2\n1\n" stringByAppendingFormat:@"%@\n2\nprocess:inactive-42\n0\n0\n\n",requestId] componentsSeparatedByString:@"\n"];
    check(wordRequestFieldsMatch(explicitFields,explicitRequest),"explicit document identity did not survive the native sidecar");
    for(NSString* mode in @[@"inline",@"display",@"numbered-left",@"numbered-right"]){
        NSMutableDictionary* insert=[explicitRequest mutableCopy];insert[@"insertionMode"]=mode;
        NSArray* fields=[[@"ELDREQ3\n1\n" stringByAppendingFormat:@"%@\n2\nprocess:inactive-42\n0\n0\n\n%@\n",requestId,mode] componentsSeparatedByString:@"\n"];
        check(wordRequestFieldsMatch(fields,insert),"App insertion lost its identity or mode in the sidecar");
        check(!wordRequestFieldsMatch(explicitFields,insert),"insertion silently downgraded to ordinary open");
        check(!wordRequestFieldsMatch(fields,explicitRequest),"unrequested insertion sidecar accepted");
        NSMutableArray* wrong=[fields mutableCopy];wrong[8]=@"replace";
        check(!wordRequestFieldsMatch(wrong,insert),"changed insertion mode accepted");
    }
    NSArray* conflictFields=[[@"ELDREQ2\n1\n" stringByAppendingFormat:@"%@\n2\nprocess:inactive-42\n5\n0\n%@\n",requestId,requestId] componentsSeparatedByString:@"\n"];
    check(!wordRequestFieldsMatch(conflictFields,explicitRequest),"conflicting explicit document request fields were accepted");
    badRequest=[targetFields mutableCopy];badRequest[5]=@"5x";
    check(!wordRequestFieldsMatch(badRequest,targetRequest),"malformed exact snapshot accepted by integer prefix");
    NSString* xml=@"<pkg:package>\n<xml>原始公式</xml>\n</pkg:package>";
    NSDictionary* legacy=decodeDocumentContext([@"0\n测试.docx\n" stringByAppendingString:xml]);
    check([legacy[@"index"] intValue]==0&&[legacy[@"name"] isEqual:@"测试.docx"]&&[legacy[@"ooxml"] isEqual:xml]&&!legacy[@"identity"],"legacy capture changed");
    NSDictionary* first=decodeDocumentContext([@"ELCTX2\n1\n2\n25\n测试.docx\n" stringByAppendingString:xml]);
    check([first[@"index"] intValue]==25&&[first[@"snapshot"] intValue]==2&&[first[@"ooxml"] isEqual:xml]&&[first[@"identity"] hasSuffix:@":1"],"bound capture lost header or XML");
    BOOL selectionBound=NO;NSDictionary* selected=decodeDocumentContext([@"ELCTX3\n1\n2\n25\n测试.docx\n" stringByAppendingString:xml],&selectionBound);
    check(selectionBound&&[selected isEqual:first],"ELCTX3 changed document fields or lost its selection marker");
    selectionBound=YES;NSDictionary* ordinary=decodeDocumentContext([@"ELCTX2\n1\n2\n25\n测试.docx\n" stringByAppendingString:xml],&selectionBound);
    check(!selectionBound&&[ordinary isEqual:first],"ELCTX2 was promoted to a durable selection capture");
    NSDictionary* requested=decodeDocumentContext([NSString stringWithFormat:@"ELCTX4\n77\n1\n3\n25\n测试.docx\n%@",xml],&selectionBound);
    check(selectionBound&&[requested[@"captureToken"] intValue]==77&&[requested[@"identity"] isEqual:first[@"identity"]]&&[requested[@"snapshot"] intValue]==3&&[requested[@"index"] intValue]==25&&[requested[@"ooxml"] isEqual:xml],"ELCTX4 did not preserve its activation request token and document fields");
    NSDictionary* fragment=decodeDocumentContext([NSString stringWithFormat:@"ELFRAG1\n77\n1\n3\n25\n112\n测试.docx\n%@",xml],&selectionBound);
    check(selectionBound&&[fragment[@"captureToken"] intValue]==77&&[fragment[@"index"] intValue]==25&&[fragment[@"count"] intValue]==112&&[fragment[@"scope"] isEqual:@"selection"]&&[fragment[@"identity"] isEqual:first[@"identity"]]&&[fragment[@"ooxml"] isEqual:xml],"fragment lost its nonce, exact global position, or full document identity");
    for(NSString* invalid in @[@"ELFRAG1\n0\n1\n3\n25\n112\nfile\n<xml/>",@"ELFRAG1\n77\n1\n3\n25\n25\nfile\n<xml/>",@"ELFRAG1\n77\n1\n3\n0\n0\nfile\n<xml/>"])check(!decodeDocumentContext(invalid),"invalid partial scope granted document authority");
    NSDictionary* activationFile=decodeDocumentActivationAnchor(@"ELACT1\n1\n3\n25");
    check([activationFile[@"identity"] isEqual:first[@"identity"]]&&[activationFile[@"snapshot"] intValue]==3&&[activationFile[@"index"] intValue]==25,"preactivation file did not resolve the exact captured Doc+Range coordinates");
    for(NSString* invalidActivation in @[@"ELACT1\n0\n3\n25",@"ELACT1\n1\n0\n25",@"ELACT1\n1\n3\n10001",@"ELACT1\n1x\n3\n25",@"ELACT1\n1\n3\n25\nextra"]){check(!decodeDocumentActivationAnchor(invalidActivation),"malformed preactivation file accepted");}
    NSDictionary* fastActivationFile=decodeDocumentActivationAnchor(@"ELACT2\n77\n1\n3\n25");
    check([fastActivationFile[@"nonce"] intValue]==77&&[fastActivationFile[@"identity"] isEqual:first[@"identity"]]&&[fastActivationFile[@"snapshot"] intValue]==3&&[fastActivationFile[@"index"] intValue]==25,"ELACT2 did not decode nonce plus exact Doc+Range coordinates");
    for(NSString* invalidFastActivation in @[@"ELACT2\n0\n1\n3\n25",@"ELACT2\n77\n0\n3\n25",@"ELACT2\n77\n1\n0\n25",@"ELACT2\n77\n1\n3\n10001",@"ELACT2\n77x\n1\n3\n25",@"ELACT2\n77\n1\n3\n25\nextra"]){check(!decodeDocumentActivationAnchor(invalidFastActivation),"malformed ELACT2 preactivation file accepted");}
    pendingDocument=selected;pendingDocumentSelection=YES;check(EquationLabDocumentContextIsPendingSelection(selected),"captured ELCTX3 was not marked pending");
    NSDictionary* equalButDistinct=[selected mutableCopy];check(!EquationLabDocumentContextIsPendingSelection(equalButDistinct),"equal context borrowed another dictionary's pending selection");
    EquationLabConsumeDocumentSelection(equalButDistinct);check(pendingDocument==selected&&pendingDocumentSelection,"nonidentical context consumed the pending selection");
    EquationLabConsumeDocumentSelection(selected);check(!pendingDocument&&!pendingDocumentSelection,"exact selection consumption left global context pending");
    NSInteger selectedIndex=-1,documentIdentity=0,snapshotToken=0;selectionBound=NO;BOOL explicitCached=NO;
    check(decodeSelectionEquation(@"ELSEL3\n9",&selectedIndex,&selectionBound)&&selectedIndex==9&&selectionBound,"ELSEL3 index update lost its precise selection marker");
    check(decodeSelectionEquation(@"9",&selectedIndex,&selectionBound)&&selectedIndex==9&&!selectionBound,"ordinary index update became selection-bound");
    check(!decodeSelectionEquation(@"ELSEL3\n9x",&selectedIndex,&selectionBound),"malformed ELSEL3 index was accepted");
    check(decodeSelectionEquation(@"ELSEL4\n1\n2\n26",&selectedIndex,&selectionBound,&documentIdentity,&snapshotToken,&explicitCached)&&selectedIndex==26&&selectionBound&&explicitCached&&documentIdentity==1&&snapshotToken==2,"ELSEL4 did not retain its explicit identity/snapshot/index");
    check(!decodeSelectionEquation(@"ELSEL4\n1\n2\n26\nextra",&selectedIndex,&selectionBound,&documentIdentity,&snapshotToken,&explicitCached),"malformed ELSEL4 fields were accepted");
    check(!decodeSelectionEquation(@"ELSEL4\n1x\n2\n26",&selectedIndex,&selectionBound,&documentIdentity,&snapshotToken,&explicitCached),"nonnumeric ELSEL4 identity was accepted");
    check(!decodeSelectionEquation(@"ELSEL4\n1\n0\n26",&selectedIndex,&selectionBound,&documentIdentity,&snapshotToken,&explicitCached),"zero ELSEL4 snapshot was accepted");
    installDocumentContext(selected,YES);
    EquationLabConsumeDocumentSelection(selected);check(!pendingDocument&&!pendingDocumentSelection,"consumed selection remained automatically eligible");
    check(applySelectionEquation(@"ELSEL4\n1\n2\n26")==0&&[pendingDocument[@"index"] integerValue]==26&&pendingDocumentSelection,"explicit cached selection did not restore the requested object");
    clearDocumentSelectionState();check(!pendingDocument&&!pendingDocumentSelection,"text click did not clear pending selection eligibility");
    check(applySelectionEquation(@"ELSEL4\n1\n2\n9")==0&&[pendingDocument[@"index"] integerValue]==9&&pendingDocumentSelection,"matching explicit snapshot could not be reused after text clear");
    clearDocumentSelectionState();
    check(applySelectionEquation(@"ELSEL4\n2\n2\n9")==-4&&!pendingDocument,"cached selection accepted a different document identity");
    check(applySelectionEquation(@"ELSEL4\n1\n3\n9")==-4&&!pendingDocument,"cached selection accepted a different snapshot token");
    check(applySelectionEquation(@"ELSEL3\n9")==-1&&!pendingDocument,"legacy selection was recovered from the cached base");
    check(applySelectionEquation(@"ELSEL4\n1\n2\n9x")==-3&&!pendingDocument,"malformed cached selection changed pending state");
    clearDocumentContextState();check(applySelectionEquation(@"ELSEL4\n1\n2\n9")==-1&&!pendingDocument,"document clear retained a reusable snapshot base");
    installDocumentContext(ordinary,NO);check(applySelectionEquation(@"ELSEL4\n1\n2\n9")==0&&pendingDocumentSelection,"explicit cached selection was not made precise");
    clearDocumentContextState();
    NSDictionary* next=decodeDocumentContext(@"ELCTX2\n1\n3\n0\n测试.docx\n<xml/>");
    NSDictionary* other=decodeDocumentContext(@"ELCTX2\n2\n4\n0\n测试.docx\n<xml/>");
    check([first[@"identity"] isEqual:next[@"identity"]]&&![first[@"identity"] isEqual:other[@"identity"]],"document identity relies on file name or snapshot");
    installDocumentContext(selected,YES);
    check(EquationLabArmDocumentActivationAnchor(selected)&&EquationLabActivationAnchorIsPending(),"exact selection could not arm a preactivation hint");
    NSDictionary* activation=EquationLabTakeDocumentActivationAnchor();
    check([activation[@"identity"] isEqual:selected[@"identity"]]&&[activation[@"snapshot"] isEqual:selected[@"snapshot"]]&&[activation[@"index"] isEqual:selected[@"index"]],"activation hint lost its captured document/range coordinates");
    check(!EquationLabActivationAnchorIsPending()&&!EquationLabTakeDocumentActivationAnchor(),"activation hint was not consumed exactly once");
    check(!EquationLabArmDocumentActivationAnchor(@{@"identity":selected[@"identity"],@"snapshot":@0,@"index":selected[@"index"]})&&!EquationLabActivationAnchorIsPending(),"invalid activation hint was armed");
    installDocumentContext(selected,YES);check(EquationLabArmDocumentActivationAnchor(selected),"activation expiry setup");activationAnchorExpiry=[NSDate dateWithTimeIntervalSinceNow:-1];
    check(!EquationLabActivationAnchorIsPending()&&!EquationLabTakeDocumentActivationAnchor(),"expired activation hint remained usable");
    installDocumentContext(selected,YES);check(EquationLabArmDocumentActivationAnchor(selected),"activation clear setup");
    clearDocumentSelectionState();EquationLabDocumentContextDidClearSelection();
    check(!pendingDocument&&!pendingDocumentSelection&&EquationLabActivationAnchorIsPending(),"ordinary selection clear also discarded the armed activation hint");
    EquationLabClearDocumentActivationAnchor();check(!EquationLabActivationAnchorIsPending(),"explicit activation clear retained the hint");
    NSDictionary* replacement=@{@"identity":@"process:2",@"snapshot":@4,@"index":@8};
    check(EquationLabArmDocumentActivationAnchor(selected)&&EquationLabArmDocumentActivationAnchor(replacement),"fresh activation could not replace an older hint");
    NSDictionary* replaced=EquationLabTakeDocumentActivationAnchor();
    check([replaced[@"identity"] isEqual:replacement[@"identity"]]&&[replaced[@"snapshot"] isEqual:replacement[@"snapshot"]]&&[replaced[@"index"] isEqual:replacement[@"index"]],"fresh activation did not replace the prior Doc+Range hint");
    clearDocumentContextState();
    NSString* fastIdentity=[NSString stringWithFormat:@"%@:%d",documentProcessIdentity(),42];NSDictionary* fastBinding=@{@"identity":fastIdentity,@"index":@12};
    std::int32_t fastNonce=EquationLabIssuePreCapturedDocumentActivationNonce(fastBinding);
    check(!EquationLabActivationAnchorIsPending()&&preCaptureIssue, "idle watch cleared the in-flight pre-capture nonce");
    NSDictionary* fastContext=@{@"identity":fastIdentity,@"snapshot":@901,@"index":@12,@"captureToken":@(fastNonce),@"name":@"same-name.docx",@"ooxml":@"<same-formula/>"};
    check(fastNonce>0&&EquationLabCapturePreCapturedDocumentContext(fastContext)==1&&documentCaptureSequence>[preCaptureIssue[@"sequence"] unsignedIntegerValue],"fresh ELCTX4 did not register after nonce issuance");
    check(preparedDocumentActivationNonce()==0,"unarmed pre-capture candidate exposed a reusable nonce");
    check(!EquationLabCapturedDocumentContext()&&!pendingDocumentSelection,"pre-capture candidate leaked into sticky selection state");
    NSDictionary* fastActivation=@{@"nonce":@(fastNonce),@"identity":fastIdentity,@"snapshot":@901,@"index":@12};
    check(EquationLabArmPreCapturedDocumentActivation(fastActivation),"matching ELACT2 failed to arm its independent ELCTX4 candidate");
    check(preparedDocumentActivationNonce()==fastNonce&&preparedDocumentActivationNonce()==fastNonce,"prepared-activation nonce getter consumed or changed the pending candidate");
    NSDictionary* consumedFast=EquationLabTakePreCapturedDocumentActivation();
    check([consumedFast[@"_preCapturedActivation"] boolValue]&&[consumedFast[@"captureToken"] intValue]==fastNonce&&[consumedFast[@"identity"] isEqual:fastIdentity]&&[consumedFast[@"snapshot"] intValue]==901&&[consumedFast[@"index"] intValue]==12&&preparedDocumentActivationNonce()==0&&!EquationLabTakePreCapturedDocumentActivation(),"fast-path candidate was not consumed exactly once with its exact binding");
    fastNonce=EquationLabIssuePreCapturedDocumentActivationNonce(fastBinding);
    NSDictionary* wrongDoc=[@{@"identity":[NSString stringWithFormat:@"%@:%d",documentProcessIdentity(),43],@"snapshot":@902,@"index":@12,@"captureToken":@(fastNonce),@"name":@"same-name.docx",@"ooxml":@"<same-formula/>"} copy];
    check(EquationLabCapturePreCapturedDocumentContext(wrongDoc)==-1&&!EquationLabArmPreCapturedDocumentActivation(@{@"nonce":@(fastNonce),@"identity":fastIdentity,@"snapshot":@902,@"index":@12})&&preparedDocumentActivationNonce()==0,"identical OOXML from another DocIdentity satisfied the issued nonce");
    check([EquationLabTakePreCapturedDocumentActivation()[@"_preCaptureRejected"] boolValue],"cross-document mismatch silently downgraded to a later capture");
    fastNonce=EquationLabIssuePreCapturedDocumentActivationNonce(fastBinding);
    fastContext=@{@"identity":fastIdentity,@"snapshot":@903,@"index":@13,@"captureToken":@(fastNonce),@"name":@"same-name.docx",@"ooxml":@"<same-formula/>"};
    check(EquationLabCapturePreCapturedDocumentContext(fastContext)==-1&&!EquationLabArmPreCapturedDocumentActivation(@{@"nonce":@(fastNonce),@"identity":fastIdentity,@"snapshot":@903,@"index":@12}),"same-document wrong equation index satisfied the issued nonce");
    check([EquationLabTakePreCapturedDocumentActivation()[@"_preCaptureRejected"] boolValue],"index mismatch did not fail closed");
    fastNonce=EquationLabIssuePreCapturedDocumentActivationNonce(fastBinding);
    fastContext=@{@"identity":fastIdentity,@"snapshot":@904,@"index":@12,@"captureToken":@(fastNonce),@"name":@"same-name.docx",@"ooxml":@"<same-formula/>"};
    check(EquationLabCapturePreCapturedDocumentContext(fastContext)==1,"expiry fixture candidate setup");preCaptureExpiry=[NSDate dateWithTimeIntervalSinceNow:-1];
    check(!EquationLabArmPreCapturedDocumentActivation(@{@"nonce":@(fastNonce),@"identity":fastIdentity,@"snapshot":@904,@"index":@12})&&preparedDocumentActivationNonce()==0&&[EquationLabTakePreCapturedDocumentActivation()[@"_preCaptureRejected"] boolValue],"expired candidate remained available or fell back to post-DoVerb capture");
    fastNonce=EquationLabIssuePreCapturedDocumentActivationNonce(fastBinding);fastContext=@{@"identity":fastIdentity,@"snapshot":@905,@"index":@12,@"captureToken":@(fastNonce),@"name":@"same-name.docx",@"ooxml":@"<same-formula/>"};
    check(EquationLabCapturePreCapturedDocumentContext(fastContext)==1&&EquationLabArmPreCapturedDocumentActivation(@{@"nonce":@(fastNonce),@"identity":fastIdentity,@"snapshot":@905,@"index":@12}),"selection-clear candidate setup");
    check(preparedDocumentActivationNonce()==fastNonce,"prepared-activation nonce getter missed the armed candidate");
    clearOrdinaryDocumentSelection();
    check(preparedDocumentActivationNonce()==fastNonce&&[EquationLabTakePreCapturedDocumentActivation()[@"_preCapturedActivation"] boolValue]&&preparedDocumentActivationNonce()==0&&!EquationLabTakePreCapturedDocumentActivation(),"ordinary selection clear erased the candidate or consumption left its nonce reusable");
    fastNonce=EquationLabIssuePreCapturedDocumentActivationNonce(fastBinding);fastContext=@{@"identity":fastIdentity,@"snapshot":@907,@"index":@12,@"captureToken":@(fastNonce),@"name":@"same-name.docx",@"ooxml":@"<same-formula/>"};
    check(EquationLabCapturePreCapturedDocumentContext(fastContext)==1&&EquationLabArmPreCapturedDocumentActivation(@{@"nonce":@(fastNonce),@"identity":fastIdentity,@"snapshot":@907,@"index":@12}),"document-clear candidate setup");
    clearDocumentCaptureState();check(preparedDocumentActivationNonce()==0&&!EquationLabTakePreCapturedDocumentActivation(),"document clear retained the fast-path activation");
    fastNonce=EquationLabIssuePreCapturedDocumentActivationNonce(fastBinding);fastContext=@{@"identity":fastIdentity,@"snapshot":@906,@"index":@12,@"captureToken":@(fastNonce),@"name":@"same-name.docx",@"ooxml":@"<same-formula/>"};
    check(EquationLabCapturePreCapturedDocumentContext(fastContext)==1,"supersession fixture candidate setup");
    std::int32_t replacementNonce=EquationLabIssuePreCapturedDocumentActivationNonce(@{@"identity":fastIdentity,@"index":@13});
    check(replacementNonce>0&&replacementNonce!=fastNonce&&!EquationLabArmPreCapturedDocumentActivation(@{@"nonce":@(fastNonce),@"identity":fastIdentity,@"snapshot":@906,@"index":@12})&&[EquationLabTakePreCapturedDocumentActivation()[@"_preCaptureRejected"] boolValue],"superseded nonce retained or consumed the earlier candidate");
    for(NSString* invalid in @[@"ELCTX2\n0\n2\n0\nfile\n<xml/>",@"ELCTX2\n1\n0\n0\nfile\n<xml/>",@"ELCTX2\n1\n2\n10001\nfile\n<xml/>",@"ELCTX2\n1\n2\n-1\nfile\n<xml/>",@"ELCTX2\n1\n2\n0",@"ELCTX2\n1bad\n2\n0\nfile\n<xml/>",@"invalid"]){check(!decodeDocumentContext(invalid),"malformed context accepted");}
    std::cout<<"{\"picture_4_plus_125_mib_main_ms\":"<<pictureMs<<",\"saved_snapshot_reuse_fresh_nonce_and_private_identity\":true,\"saved_snapshot_peek_commit_races_rejected\":true,\"saved_snapshot_modified_replaced_symlink_unlinked_rejected\":true,\"saved_snapshot_memory_expiry_generation_clear\":true,\"legacy_context_preserved\":true,\"bound_context_header_and_xml_preserved\":true,\"elctx3_selection_marker_is_sidechannel_only\":true,\"elctx4_request_token_and_document_fields_preserved\":true,\"elact1_exact_activation_coordinates_and_validation\":true,\"elact2_nonce_and_binding_validation\":true,\"precapture_candidate_is_independent_and_one_shot\":true,\"prepared_activation_nonce_getter_is_read_only_and_one_shot\":true,\"ordinary_selection_clear_preserves_prepared_nonce\":true,\"document_clear_removes_prepared_nonce\":true,\"precapture_mismatch_expiry_clear_supersession_and_cross_document_rejected\":true,\"elctx3_consumption_requires_same_dictionary\":true,\"elsel3_index_marker_preserved\":true,\"elsel4_cached_snapshot_selection\":true,\"text_clear_requires_explicit_matching_tokens\":true,\"document_clear_and_token_mismatch_rejected\":true,\"ordinary_selection_clear_preserves_activation_hint\":true,\"fresh_activation_replaces_previous_hint\":true,\"activation_hint_expiry_and_explicit_clear\":true,\"elctx2_remains_unanchored\":true,\"same_named_documents_have_distinct_identities\":true,\"malformed_bindings_rejected\":10,\"memory_capture_ffi_and_owned_unicode_bytes\":true,\"legacy_capture_concurrent_replacement_preserved\":true,\"real_word_or_gui_used\":false}\n";return 0;
}catch(const std::exception& error){std::cerr<<error.what()<<'\n';return 1;}}}
