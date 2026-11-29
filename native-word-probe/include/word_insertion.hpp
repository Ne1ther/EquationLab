#pragma once
#import <Foundation/Foundation.h>
#include <cstdint>

// A new equation has no OLE owner yet. Word keeps the live insertion Range;
// this transport only owns its ticket and the eventual one-equation fragment.
std::int32_t EquationLabBeginWordInsertion(NSURL* directory,NSDictionary* document,NSDictionary* layout,std::int32_t token,bool targetCheckSupport=false);
bool EquationLabWordInsertionActive();
void EquationLabCancelWordInsertion();
NSData* EquationLabClaimWordInsertion(std::int32_t* token);
// Stage this claim under a fresh, exclusive filename. Word can otherwise use
// an already-open document's old contents for a reused InsertFile path.
std::int32_t EquationLabTakeWordInsertionFile();
// Claimed basename, ASCII code unit + 1; 0 terminates, -1 means unavailable.
std::int32_t EquationLabWordInsertionFileNameNext();
// Valid only after the fragment claim; -1 means no claimed insertion.
std::int32_t EquationLabWordInsertionInline();
// Claimed fragment's validated format, one UTF-16 code unit + 1 per call;
// 0 terminates and -1 means no claimed insertion. Empty for unnumbered/legacy results.
std::int32_t EquationLabWordInsertionNumberingNext();
void EquationLabFinishWordInsertion(bool ok);
// Call when Word cannot determine whether the live-range insertion took effect.
void EquationLabFinishWordInsertionUncertain();
enum class WordInsertionOutcome { Failed, Committed, Unconfirmed };
// 0 accepted, 1 obsolete (including a repeated result), -1 invalid caller.
std::int32_t EquationLabFinishClaimedWordInsertion(std::int32_t token,WordInsertionOutcome outcome);
// Returns the insertion error, or 7 when the outcome/acknowledgement is unconfirmed.
std::int32_t EquationLabWordInsertionError();
// Claim the pending check once, read its insertion token and return the
// signed claim token (positive for a valid live range, negative otherwise).
std::int32_t EquationLabTakeInsertionTargetCheck();
std::int32_t EquationLabInsertionTargetCheckToken();
std::int32_t EquationLabFinishInsertionTargetCheck(std::int32_t signedClaim);
// Read-only list enrichment for a partial insertion context. Claim once, then
// validate the same token before every host chunk; cancellation retires it.
std::int32_t EquationLabTakeInsertionDocumentRequest();
std::int32_t EquationLabInsertionDocumentRequestToken();
std::int32_t EquationLabFinishInsertionDocumentCapture(NSDictionary* document);
void EquationLabFailInsertionDocumentCapture();
