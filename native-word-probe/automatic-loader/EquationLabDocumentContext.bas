Attribute VB_Name = "EquationLabDocumentContext"
Option Explicit

Private mEvents As EquationLabWordEvents
Private mNumberingRegistered As Boolean
Private mNumberingContextRegistered As Boolean
Private mNumberingExistingRegistered As Boolean
Private mDocument As Document
Private mEquations As Collection
Private mPollScheduled As Boolean
Private mPaintDocument As Document
Private mCapturing As Boolean
Private mOpeningEquation As Boolean
Private mRibbonNavigationSelecting As Boolean
Private mSnapshotReady As Boolean
Private mSnapshotAt As Double
Private mSnapshotEnd As Long
Private mSnapshotShapes As Long
Private mSnapshotGeneration As Long
Private mSnapshotSaved As Boolean
Private mSnapshotIdentity As Long
Private mSnapshotAnchorSorted As Boolean
Private mDocumentIdentity As Long
Private mPublishedIdentity As Long
Private mPublishedName As String
Private mPublishedWorkspace As String
Private mWorkspaceClearPublished As Boolean
Private mWorkspaceRefreshRecheck As Boolean
Private mReconcilingDocuments As Boolean
Private mSnapshotToken As Long
Private mKnownDocuments As Collection
Private mKnownDocumentIds As Collection
Private mBoundDocuments As Collection
Private mBoundRanges As Collection
Private mBoundShapes As Collection
Private mBoundTokens As Collection
Private mNumberedSaveDocument As Document
Private mNumberedSaveSnapshot As Long
Private mNumberedSaveIndex As Long
Private mNumberedSaveRevision As Long
Private mNumberedSaveEnd As Long
Private mNumberedSaveShapes As Long
Private mInsertionDocument As Document
Private mInsertionRange As Range
Private mInsertionToken As Long
Private mInsertionCompletionToken As Long
Private mInsertionCompletionCommand As String
Private mInsertionCompletionAttempts As Long
Private mInsertionLeadingParagraph As Boolean
Private mRequestedInsertionAfter As Range
Private mRequestedInsertionIndex As Long
Private mInsertionAfter As Range
Private mInsertionAfterIndex As Long
Private mInsertionAfterXml As String
Private mInsertionIdentity As Long
Private mInsertionCount As Long
Private mInsertionEnd As Long
Private mInsertionSaved As Boolean
Private mInsertionFullName As String
Private mInsertionText As String
Private mCaptureFailureNotified As Long
Private mActivationDocument As Document
Private mActivationRange As Range
Private mActivationAt As Double
Private mActivationNonce As Long
Private mActivationSnapshot As Long
Private mActivationIndex As Long
Private mRestoredActivationAnchor As Boolean
Private mChunkDocument As Document
Private mChunkToken As Long
Private mChunkPart As Long
Private mChunkStart As Long
Private mChunkEnd As Long
Private mChunkShapeCount As Long
Private mChunkGeneration As Long
Private mChunkNumberingRevision As Long
Private mChunkIdentity As Long
Private mChunkSnapshot As Long
Private mChunkSelected As Long
Private mChunkEquations As Collection
Private mChunkSaved As Boolean
Private mChunkFullName As String
Private mChunkText As String
Private mChunkTextOffset As Long
Private mChunkNeedsFullTextCheck As Boolean
Private mChunkXmlBytes As Long
Private mChunkInsertion As Boolean

Public Sub ELObserveDocument(ByVal Doc As Document)
    If Not mReconcilingDocuments Then ELReconcileKnownDocuments
    If Not ELIsDocumentOpen(Doc) Then Exit Sub
    mWorkspaceClearPublished = False
    If mDocument Is Nothing Then
        Set mDocument = Doc
    ElseIf Not Doc Is mDocument Then
        ELClearDocumentContext
        Set mDocument = Doc
    End If
    mDocumentIdentity = EnsureKnownDocumentIdentity(Doc)
    If mDocumentIdentity <= 0 Then Exit Sub
    PublishActiveDocument Doc
End Sub

Public Sub ELReconcileKnownDocuments()
    If mReconcilingDocuments Then Exit Sub
    mReconcilingDocuments = True
    On Error GoTo Finished
    Dim documentCount As Long, i As Long, Doc As Document
    documentCount = Application.Documents.Count
    If documentCount = 0 Then
        If Not mKnownDocuments Is Nothing Then
            For i = mKnownDocuments.Count To 1 Step -1
                Set Doc = mKnownDocuments(i)
                ELCloseDocumentContext Doc
            Next
        End If
        If Not mWorkspaceClearPublished Then
            If EquationLabNativeCommand("MathTypeBridgeClearWordWorkspace") = 0 Then
                mWorkspaceClearPublished = True
                mPublishedIdentity = 0
                mPublishedName = ""
                mPublishedWorkspace = ""
            End If
        End If
        GoTo Finished
    End If
    If Not mKnownDocuments Is Nothing Then
        For i = mKnownDocuments.Count To 1 Step -1
            Set Doc = mKnownDocuments(i)
            If Not ELIsDocumentOpen(Doc) Then ELCloseDocumentContext Doc
        Next
    End If
    If Application.Documents.Count > 0 Then ELReconcileActiveDocumentWorkspace
Finished:
    mReconcilingDocuments = False
End Sub

Private Function ELIsDocumentOpen(ByVal Doc As Document) As Boolean
    On Error GoTo Missing
    Dim candidate As Document
    ' Documents remain open while any of their windows remain. Comparing the
    ' live Documents collection avoids treating one closed window as a closed
    ' document and uses only COM identity checks, without reading document XML.
    For Each candidate In Application.Documents
        If candidate Is Doc Then
            ELIsDocumentOpen = True
            Exit Function
        End If
    Next
Missing:
End Function

Private Sub PublishActiveDocument(ByVal Doc As Document)
    PublishDocumentWorkspace Doc, mDocumentIdentity
End Sub

Private Sub ELReconcileActiveDocumentWorkspace()
    On Error GoTo Failed
    If Application.Documents.Count = 0 Then Exit Sub
    Dim Doc As Document, identity As Long
    Set Doc = ActiveDocument
    identity = EnsureKnownDocumentIdentity(Doc)
    If identity <= 0 Then Exit Sub
    mWorkspaceClearPublished = False
    PublishDocumentWorkspace Doc, identity
Failed:
End Sub

Private Function EnsureKnownDocumentIdentity(ByVal Doc As Document) As Long
    On Error GoTo Missing
    If mKnownDocuments Is Nothing Then
        Set mKnownDocuments = New Collection
        Set mKnownDocumentIds = New Collection
    End If
    Dim i As Long, identity As Long
    For i = 1 To mKnownDocuments.Count
        If Doc Is mKnownDocuments(i) Then
            EnsureKnownDocumentIdentity = CLng(mKnownDocumentIds(i))
            Exit Function
        End If
    Next
    identity = EquationLabNativeCommand("MathTypeBridgeNewDocumentToken")
    If identity <= 0 Then Exit Function
    mKnownDocuments.Add Doc
    mKnownDocumentIds.Add identity
    EnsureKnownDocumentIdentity = identity
Missing:
End Function

Private Sub PublishDocumentWorkspace(ByVal Doc As Document, ByVal identity As Long)
    On Error GoTo Failed
    Dim directory As String, result As Long, content As String
    Dim documentIdentity As Long, candidate As Document, documentName As String, readOnly As String
    If identity <= 0 Then Exit Sub
    If Application.Documents.Count > 128 Then Exit Sub
    content = "ELWORK4" & vbLf & CStr(identity) & vbLf & CStr(Application.Documents.Count) & vbLf
    For Each candidate In Application.Documents
        documentIdentity = EnsureKnownDocumentIdentity(candidate)
        If documentIdentity <= 0 Then Exit Sub
        documentName = ELWorkspaceSafeName(candidate.Name)
        readOnly = "0"
        If candidate.ReadOnly Then readOnly = "1"
        content = content & CStr(documentIdentity) & vbLf & readOnly & vbLf & documentName & vbLf & EquationLabRibbon.ELWorkspaceNumberFormat(candidate) & vbLf & CStr(EquationLabRibbon.ELNumberingRevision(candidate)) & vbLf
    Next
    If mPublishedWorkspace = content Then Exit Sub
    directory = Options.DefaultFilePath(wdStartupPath)
    Do While Right$(directory, 1) = "/": directory = Left$(directory, Len(directory) - 1): Loop
    ELWriteUtf8 directory & "/.EquationLab/active-document.txt", content
    result = EquationLabNativeCommand("MathTypeBridgePublishWordWorkspace")
    If result <> 0 Then
        ' A helper from an older installation still understands the same
        ' numbering metadata without advertising the reveal capability.
        ELWriteUtf8 directory & "/.EquationLab/active-document.txt", "ELWORK3" & Mid$(content, 8)
        result = EquationLabNativeCommand("MathTypeBridgePublishWordWorkspace")
    End If
    If result = 0 Then
        mPublishedIdentity = identity
        mPublishedName = ELWorkspaceSafeName(Doc.Name)
        mPublishedWorkspace = content
    End If
Failed:
End Sub

Private Function ELWorkspaceSafeName(ByVal value As String) As String
    Dim i As Long, code As Long
    For i = 1 To Len(value)
        code = AscW(Mid$(value, i, 1))
        If code < 0 Then code = code + 65536
        If code < 32 Or (code >= 127 And code <= 159) Then Mid$(value, i, 1) = " "
    Next
    If Len(value) > 512 Then value = Left$(value, 512)
    ELWorkspaceSafeName = value
End Function

Public Sub ELReportActiveDocument()
    If Application.Documents.Count > 0 Then
        ELObserveDocument ActiveDocument
    Else
        ELReconcileKnownDocuments
    End If
End Sub

Private Sub RememberSnapshot(ByVal anchors As Collection)
    If mBoundDocuments Is Nothing Then
        Set mBoundDocuments = New Collection
        Set mBoundRanges = New Collection
        Set mBoundShapes = New Collection
        Set mBoundTokens = New Collection
    End If
    If anchors Is Nothing Then Err.Raise vbObjectError + 7381, "Equation Lab", "Missing equation anchors."
    If anchors.Count <> mEquations.Count Then Err.Raise vbObjectError + 7381, "Equation Lab", "Equation anchors no longer match."
    RememberDocumentRanges mDocument, mSnapshotToken, anchors, mEquations
End Sub

Private Sub RememberDocumentRanges(ByVal Doc As Document, ByVal snapshotToken As Long, ByVal anchors As Collection, ByVal shapes As Collection)
    If mBoundDocuments Is Nothing Then
        Set mBoundDocuments = New Collection
        Set mBoundRanges = New Collection
        Set mBoundShapes = New Collection
        Set mBoundTokens = New Collection
    End If
    mBoundDocuments.Add Doc, CStr(snapshotToken)
    mBoundRanges.Add anchors, CStr(snapshotToken)
    mBoundShapes.Add shapes, CStr(snapshotToken)
    mBoundTokens.Add snapshotToken
    ' Keep only live Range anchors for recent editing sessions. An evicted or
    ' deleted anchor fails rather than falling back to ActiveDocument.
    If mBoundDocuments.Count > 32 Then
        mBoundDocuments.Remove 1
        mBoundRanges.Remove 1
        mBoundShapes.Remove 1
        mBoundTokens.Remove 1
    End If
End Sub

Public Sub ELCloseDocumentContext(ByVal Doc As Document)
    On Error Resume Next
    Dim i As Long, closeIdentity As Long, directory As String, preserveOtherActivation As Boolean
    If Not mNumberedSaveDocument Is Nothing Then
        If mNumberedSaveDocument Is Doc Then Set mNumberedSaveDocument = Nothing
    End If
    preserveOtherActivation = ELHasPreparedActivationForOtherDocument(Doc)
    If Not mActivationDocument Is Nothing Then
        If mActivationDocument Is Doc Then ELClearActivationAnchor
    End If
    If Not mInsertionDocument Is Nothing Then
        If mInsertionDocument Is Doc Then
            i = EquationLabNativeCommand("MathTypeBridgeCancelInsertion")
            ClearInsertion
        End If
    End If
    closeIdentity = KnownDocumentIdentity(Doc)
    If closeIdentity > 0 Then
        directory = Options.DefaultFilePath(wdStartupPath)
        Do While Right$(directory, 1) = "/": directory = Left$(directory, Len(directory) - 1): Loop
        ELWriteUtf8 directory & "/.EquationLab/document-close.txt", "ELCLOSE1" & vbLf & CStr(closeIdentity)
        i = EquationLabNativeCommand("MathTypeBridgeCloseDocumentIdentity")
        If preserveOtherActivation Then ELRestoreActivationAnchorAfterIdentityClose
        If closeIdentity = mPublishedIdentity Then
            mPublishedIdentity = 0
            mPublishedName = ""
        End If
    End If
    If Not mBoundDocuments Is Nothing Then
        For i = mBoundDocuments.Count To 1 Step -1
            If Doc Is mBoundDocuments(i) Then
                mBoundDocuments.Remove i
                mBoundRanges.Remove i
                mBoundShapes.Remove i
                mBoundTokens.Remove i
            End If
        Next
    End If
    If Not mKnownDocuments Is Nothing Then
        For i = mKnownDocuments.Count To 1 Step -1
            If Doc Is mKnownDocuments(i) Then
                mKnownDocuments.Remove i
                mKnownDocumentIds.Remove i
            End If
        Next
    End If
    If Not mDocument Is Nothing Then
        If Doc Is mDocument Then
            Set mDocument = Nothing
            Set mEquations = Nothing
            ELClearDocumentContext
        End If
    End If
    If Doc Is mPaintDocument Then Set mPaintDocument = Nothing
End Sub

Private Function ELHasPreparedActivationForOtherDocument(ByVal Doc As Document) As Boolean
    Dim elapsed As Double
    On Error GoTo Missing
    If mActivationDocument Is Nothing Or mActivationRange Is Nothing Or mDocument Is Nothing Then Exit Function
    If mActivationDocument Is Doc Or Not (mActivationDocument Is mDocument) Then Exit Function
    If Not (mActivationDocument Is ActiveDocument) Or Not ELIsDocumentOpen(mActivationDocument) Then Exit Function
    If EquationLabNativeCommand("MathTypeBridgeTransportActive") <> 0 Then Exit Function
    If mRestoredActivationAnchor Then
        elapsed = Timer - mActivationAt
        If elapsed < 0 Then elapsed = elapsed + 86400#
        ELHasPreparedActivationForOtherDocument = (elapsed < 5#)
    ElseIf mActivationNonce > 0 Then
        ELHasPreparedActivationForOtherDocument = (EquationLabNativeCommand("MathTypeBridgePreparedDocumentActivationNonce") = mActivationNonce)
    End If
Missing:
End Function

Private Sub ELRestoreActivationAnchorAfterIdentityClose()
    Dim elapsed As Double, identity As Long, directory As String, path As String, result As Long
    On Error GoTo Missing
    If mActivationDocument Is Nothing Or mActivationRange Is Nothing Or mDocument Is Nothing Then Exit Sub
    If Not (mActivationDocument Is mDocument) Or Not (mActivationDocument Is ActiveDocument) Then Exit Sub
    If Not ELIsDocumentOpen(mActivationDocument) Then Exit Sub
    elapsed = Timer - mActivationAt
    If elapsed < 0 Then elapsed = elapsed + 86400#
    If elapsed >= 5# Then Exit Sub
    identity = KnownDocumentIdentity(mActivationDocument)
    If identity <= 0 Or mActivationSnapshot <= 0 Or mActivationIndex < 0 Then Exit Sub
    directory = Options.DefaultFilePath(wdStartupPath)
    Do While Right$(directory, 1) = "/": directory = Left$(directory, Len(directory) - 1): Loop
    path = directory & "/.EquationLab/document-activation.txt"
    ' Native close retires by identity but also clears the process-wide
    ' activation hint. Restore only this still-live current document's hint;
    ' the original five-second expiry remains in force.
    ELWriteUtf8 path, "ELACT1" & vbLf & CStr(identity) & vbLf & CStr(mActivationSnapshot) & vbLf & CStr(mActivationIndex)
    result = EquationLabNativeCommand("MathTypeBridgePrepareDocumentActivation")
    If result = 0 Then
        mActivationNonce = 0
        mRestoredActivationAnchor = True
    Else
        ELClearActivationAnchor
    End If
Missing:
End Sub

Public Sub ELQueueWorkspaceRefresh()
    On Error Resume Next
    Dim result As Long
    mWorkspaceRefreshRecheck = True
    result = EquationLabNativeCommand("MathTypeBridgeQueueWorkspaceRefresh")
End Sub

Public Sub ELInvalidateDocumentSnapshot()
    mSnapshotReady = False
    ELClearActivationAnchor
    ELClearSelectionCapture
End Sub

Private Sub ELClearSelectionCapture()
    On Error Resume Next
    Dim result As Long
    ' A text click invalidates the pending selection, not the live Range
    ' bindings of existing OLE owners or their verified document snapshots.
    result = EquationLabNativeCommand("MathTypeBridgeClearDocumentSelection")
End Sub

Private Sub ELClearSelectionCaptureDuringCapture()
    On Error Resume Next
    Dim result As Long
    ' Word can re-enter selection events while WordOpenXML is being read. Clear
    ' the sticky selection context but preserve the nonce for this capture.
    result = EquationLabNativeCommand("MathTypeBridgeClearDocumentSelectionDuringCapture")
End Sub

Public Sub ELStartDocumentEvents()
    ELRegisterNumberingSupport
    If mEvents Is Nothing Then Set mEvents = New EquationLabWordEvents
    Set mEvents.Host = Word.Application
End Sub

Private Sub ELRegisterNumberingSupport()
    If mNumberingRegistered And mNumberingContextRegistered And mNumberingExistingRegistered Then Exit Sub
    On Error Resume Next
    ' Advertise only after the matching template has installed its callback.
    mNumberingRegistered = (EquationLabNativeCommand("MathTypeBridgeRegisterNumberingSupport") = 0)
    mNumberingContextRegistered = (EquationLabNativeCommand("MathTypeBridgeRegisterNumberingContextSupport") = 0)
    mNumberingExistingRegistered = (EquationLabNativeCommand("MathTypeBridgeRegisterNumberingExistingSupport") = 0)
End Sub

Public Sub ELQueueDisplayRefresh(ByVal Doc As Document)
    On Error GoTo Missing
    Set mPaintDocument = Doc
    SchedulePoll
Missing:
End Sub

Public Sub ELClearDocumentContext()
    On Error Resume Next
    Dim result As Long
    ELClearActivationAnchor
    result = EquationLabNativeCommand("MathTypeBridgeClearDocumentContext")
    mSnapshotReady = False
    ' Word can reactivate after the old OLE session ends but before the
    ' scheduled navigation callback runs. Keep its document binding until
    ' that callback consumes the requested target.
    If EquationLabNativeCommand("MathTypeBridgeTransportActive") = 0 And Not mPollScheduled Then
        Set mEquations = Nothing
        Set mDocument = Nothing
    End If
End Sub

Private Function EquationIndex(ByVal target As InlineShape) As Long
    On Error GoTo Missing
    EquationIndex = -1
    If mEquations Is Nothing Then Exit Function
    Dim index As Long, shape As InlineShape, position As Long
    position = target.Range.Start
    For Each shape In mEquations
        If shape.Range.Start = position Then EquationIndex = index: Exit Function
        index = index + 1
    Next
Missing:
End Function

Private Function ELFindEquationIndex(ByVal target As InlineShape) As Long
    On Error GoTo Missing
    ELFindEquationIndex = -1
    Dim Doc As Document, shape As InlineShape, index As Long
    Set Doc = target.Range.Document
    For Each shape In Doc.InlineShapes
        If Supported(shape) Then
            If shape.Range.Start = target.Range.Start And shape.Range.End = target.Range.End Then
                ELFindEquationIndex = index
                Exit Function
            End If
            index = index + 1
        End If
    Next
Missing:
End Function

Private Function ELIssueDocumentActivationNonce(ByVal identity As Long, ByVal index As Long) As Long
    On Error GoTo Missing
    Dim directory As String, ignored As Long, path As String
    directory = Options.DefaultFilePath(wdStartupPath)
    Do While Right$(directory, 1) = "/": directory = Left$(directory, Len(directory) - 1): Loop
    path = directory & "/.EquationLab/document-activation-request.txt"
    ELWriteUtf8 path, "ELACT0" & vbLf & CStr(identity) & vbLf & CStr(index)
    ELIssueDocumentActivationNonce = EquationLabNativeCommand("MathTypeBridgeIssueDocumentActivationNonce")
    If ELIssueDocumentActivationNonce <= 0 Then Kill path
Missing:
    Err.Clear
End Function

Private Sub ELCaptureTimingMarker(ByVal command As String)
    Dim ignored As Long
    On Error Resume Next
    ignored = EquationLabNativeCommand(command)
    Err.Clear
    On Error GoTo 0
End Sub

Public Sub ELWatchNativeSession()
    On Error GoTo Missing
    If EquationLabNativeCommand("MathTypeBridgeCaptureWatch") <> 0 Then SchedulePoll
Missing:
End Sub

Public Sub ELQueueNativeSessionWatch()
    SchedulePoll
End Sub

Private Sub ELReportDocumentCaptureFailure()
    On Error GoTo Missing
    Dim state As Long
    state = EquationLabNativeCommand("MathTypeBridgeDocumentCaptureState")
    If state = 3 Or state = 5 Then
        If mCaptureFailureNotified <> state Then
            mCaptureFailureNotified = state
            MsgBox "Equation Lab could not confirm the active equation's Word document context. The editor was not opened for this activation. Select the equation and try again.", vbExclamation, "Equation Lab"
        End If
    ElseIf state = 0 Or state = 1 Or state = 2 Then
        mCaptureFailureNotified = 0
    End If
Missing:
End Sub

Private Function Supported(ByVal shape As InlineShape) As Boolean
    On Error GoTo Missing
    Dim id As String
    id = shape.OLEFormat.ProgID
    Supported = (id = "Equation.DSMT4" Or id = "Equation.3")
Missing:
End Function

Private Function EditableEquation(ByVal shape As InlineShape) As Boolean
    On Error GoTo Missing
    ' Preserve the legacy external editor entry without including its data
    ' in our native document snapshots.
    EditableEquation = Supported(shape) Or shape.OLEFormat.ProgID = "DSEquations"
Missing:
End Function

Private Sub ELClearActivationAnchor()
    On Error Resume Next
    Dim ignored As Long
    ignored = EquationLabNativeCommand("MathTypeBridgeClearDocumentActivationAnchor")
    Set mActivationDocument = Nothing
    Set mActivationRange = Nothing
    mActivationAt = 0
    mActivationNonce = 0
    mActivationSnapshot = 0
    mActivationIndex = 0
    mRestoredActivationAnchor = False
End Sub

Private Function SameActivationTarget(ByVal target As InlineShape, ByVal Doc As Document) As Boolean
    On Error GoTo Missing
    If mActivationDocument Is Nothing Or mActivationRange Is Nothing Then Exit Function
    Dim elapsed As Double
    elapsed = Timer - mActivationAt
    If elapsed < 0 Then elapsed = elapsed + 86400#
    If elapsed > 5# Then Exit Function
    If Not (Doc Is mActivationDocument) Or Not (target.Range.Document Is mActivationDocument) Then Exit Function
    SameActivationTarget = target.Range.Start = mActivationRange.Start And target.Range.End = mActivationRange.End
Missing:
End Function

Private Function CanReusePreparedActivation(ByVal target As InlineShape, ByVal Doc As Document) As Boolean
    On Error GoTo Missing
    If mActivationNonce <= 0 Or mActivationSnapshot <= 0 Or mActivationIndex < 0 Then Exit Function
    If mActivationDocument Is Nothing Then Exit Function
    If mActivationRange Is Nothing Then Exit Function
    If Not mSnapshotReady Or Not mSnapshotSaved Or Not Doc.Saved Then Exit Function
    If Not (Doc Is mActivationDocument) Or Not (target.Range.Document Is Doc) Then Exit Function
    If Not (mActivationRange.Document Is Doc) Then Exit Function
    If mActivationRange.StoryType <> wdMainTextStory Then Exit Function
    If target.Range.StoryType <> wdMainTextStory Then Exit Function
    If target.Range.Start <> mActivationRange.Start Or target.Range.End <> mActivationRange.End Then Exit Function
    If mSnapshotToken <> mActivationSnapshot Or mSnapshotIdentity <> mDocumentIdentity Then Exit Function
    If KnownDocumentIdentity(Doc) <> mSnapshotIdentity Then Exit Function
    If mSnapshotGeneration <> EquationLabNativeCommand("MathTypeBridgeEditGeneration") Then Exit Function
    If mSnapshotEnd <> Doc.Content.End Or mSnapshotShapes <> Doc.InlineShapes.Count Then Exit Function
    Dim elapsed As Double
    elapsed = Timer - mActivationAt
    If elapsed < 0 Then elapsed = elapsed + 86400#
    If elapsed >= 0.5 Then Exit Function
    If EquationLabNativeCommand("MathTypeBridgePreparedDocumentActivationNonce") <> mActivationNonce Then Exit Function
    If mBoundRanges Is Nothing Or mBoundDocuments Is Nothing Then Exit Function
    Dim anchors As Collection, anchor As Range, bound As Document
    Set bound = mBoundDocuments(CStr(mSnapshotToken))
    If Not (bound Is Doc) Then Exit Function
    Set anchors = mBoundRanges(CStr(mSnapshotToken))
    If mActivationIndex >= anchors.Count Then Exit Function
    Set anchor = anchors(mActivationIndex + 1)
    If Not (anchor.Document Is Doc) Or anchor.StoryType <> wdMainTextStory Then Exit Function
    If anchor.Start <> target.Range.Start Or anchor.End <> target.Range.End Then Exit Function
    CanReusePreparedActivation = True
    Exit Function
Missing:
    Err.Clear
End Function

Public Sub ELCaptureSelection(ByVal selected As Selection, Optional ByVal prepareActivation As Boolean = False)
    On Error GoTo Missing
    If mRibbonNavigationSelecting Then Exit Sub
    ' OLE activation can synchronously publish more selection callbacks. The
    ' opening gesture already owns its exact target; do not replace its nonce.
    If mOpeningEquation Then Exit Sub
    If mCapturing Then
        ELClearSelectionCaptureDuringCapture
        Exit Sub
    End If
    If Not prepareActivation Then
        If EquationLabNativeCommand("MathTypeBridgeTransportActive") <> 0 Then
            ' An active editor already owns its capture. Ordinary selection
            ' callbacks must not serialize the entire document a second time.
            ' Explicit activation and token-bound recaptures keep their paths.
            ELClearSelectionCapture
            Exit Sub
        End If
    End If
    Dim shape As InlineShape
    Set shape = ELSelectedEquation(selected)
    If shape Is Nothing Then GoTo Missing
    If Not Supported(shape) Then GoTo Missing
    If prepareActivation And CanReusePreparedActivation(shape, selected.Document) Then Exit Sub
    If Not SameActivationTarget(shape, selected.Document) Then ELClearActivationAnchor
    ELCaptureEquation shape, False, True, 0, prepareActivation
    Exit Sub
Missing:
    ELClearSelectionCapture
End Sub

' A Ribbon navigation selection is not an activation. Invalidate any previous
' pending activation and suppress only the synchronous selection callbacks
' caused by our own Select; explicit Edit and double-click remain unchanged.
Public Sub ELBeginRibbonNavigation()
    ELClearActivationAnchor
    ELClearSelectionCapture
End Sub

Public Sub ELSelectRibbonNavigationTarget(ByVal target As InlineShape)
    On Error GoTo Failed
    mRibbonNavigationSelecting = True
    target.Range.Select
    mRibbonNavigationSelecting = False
    Exit Sub
Failed:
    Dim number As Long
    number = Err.Number
    mRibbonNavigationSelecting = False
    Err.Raise number, "Equation Lab", "Could not select the equation (" & CStr(number) & ")."
End Sub

Public Function ELSelectedEquation(ByVal selected As Selection) As InlineShape
    On Error GoTo Missing
    Set ELSelectedEquation = ExactSelectedEquation(selected, selected.Document)
Missing:
End Function

Public Sub ELOpenEquation(ByVal target As InlineShape)
    If mOpeningEquation Then Exit Sub
    On Error GoTo Failed
    mOpeningEquation = True
    ' Reuse only the still-pending fresh capture from this exact gesture.
    ' Neither opening nor capture needs Range.Select or an OLE sizing frame.
    Dim prepare As Boolean
    If Supported(target) Then
        prepare = (EquationLabNativeCommand("MathTypeBridgeTransportActive") = 0)
        If Not prepare Then prepare = (EquationLabNativeCommand("MathTypeBridgeDocumentCaptureAllowed") <> 0)
    End If
    If prepare Then
        If Not CanReusePreparedActivation(target, target.Range.Document) Then
            ELCaptureEquation target, False, True, 0, True
        End If
        If Not SameActivationTarget(target, target.Range.Document) Then Err.Raise vbObjectError + 7351, "Equation Lab", "Could not prepare the selected equation. Please try again."
        If mActivationNonce <= 0 Then Err.Raise vbObjectError + 7351, "Equation Lab", "Could not prepare the selected equation. Please try again."
    End If
    ' An already-active owner is re-shown by native DoVerb; do not replace
    ' its session or require an activation nonce that it already consumed.
    target.OLEFormat.Activate
    mOpeningEquation = False
    Exit Sub
Failed:
    Dim number As Long
    number = Err.Number
    mOpeningEquation = False
    Err.Raise number, "Equation Lab", "Could not open the equation (" & CStr(number) & ")."
End Sub

Private Function SavedDocumentCaptureHeader(ByVal Doc As Document, ByVal identity As Long, ByVal snapshot As Long, ByVal index As Long, ByVal count As Long, ByVal requestToken As Long) As String
    On Error GoTo Missing
    If Not Doc.Saved Then Exit Function
    Dim name As String, path As String
    name = LCase$(Doc.Name)
    If Right$(name, 5) <> ".docx" And Right$(name, 5) <> ".docm" Then Exit Function
    path = Doc.FullName
    If Left$(path, 1) <> "/" Or InStr(path, vbLf) > 0 Or InStr(path, vbCr) > 0 Then Exit Function
    SavedDocumentCaptureHeader = "ELFILE1" & vbLf & CStr(requestToken) & vbLf & CStr(identity) & vbLf & CStr(snapshot) & vbLf & CStr(index) & vbLf & CStr(count) & vbLf & Replace(Replace(Doc.Name, vbCr, " "), vbLf, " ") & vbLf & path
Missing:
End Function

' Native independently checks the saved file identity and edit generation.
' Search only previously retained live Word ranges, never cached numeric offsets.
Private Function ELReusableSavedEquationIndex(ByVal target As Range, ByVal directory As String) As Long
    On Error GoTo Missing
    ELReusableSavedEquationIndex = -1
    If Not mSnapshotAnchorSorted Or mSnapshotToken <= 0 Then Exit Function
    If mBoundDocuments Is Nothing Or mBoundRanges Is Nothing Or mEquations Is Nothing Then Exit Function
    Dim bound As Document, anchors As Collection, anchor As Range
    Set bound = mBoundDocuments(CStr(mSnapshotToken))
    If Not (bound Is mDocument) Or Not (target.Document Is bound) Then Exit Function
    Set anchors = mBoundRanges(CStr(mSnapshotToken))
    If anchors.Count <> mEquations.Count Or anchors.Count = 0 Then Exit Function
    Dim path As String, result As Long, low As Long, high As Long, middle As Long, targetStart As Long, foundStart As Long
    path = directory & "/.EquationLab/document-reuse.txt"
    ELWriteUtf8 path, "ELREUSE1" & vbLf & "0" & vbLf & CStr(mDocumentIdentity) & vbLf & CStr(mSnapshotToken) & vbLf & "0"
    result = EquationLabNativeCommand("MathTypeBridgeSavedDocumentCaptureReusable")
    On Error Resume Next
    Kill path
    On Error GoTo Missing
    If result <> 1 Then Exit Function
    targetStart = target.Start: low = 1: high = anchors.Count
    Do While low <= high
        middle = low + (high - low) \ 2
        Set anchor = anchors(middle)
        If Not (anchor.Document Is bound) Or anchor.StoryType <> wdMainTextStory Or anchor.Start >= anchor.End Then Exit Function
        foundStart = anchor.Start
        If foundStart < targetStart Then
            low = middle + 1
        ElseIf foundStart > targetStart Then
            high = middle - 1
        Else
            If anchor.End <> target.End Then Exit Function
            ELReusableSavedEquationIndex = middle - 1
            Exit Function
        End If
    Loop
Missing:
    On Error Resume Next
    If Len(path) > 0 Then Kill path
End Function

Public Sub ELCaptureEquation(ByVal target As InlineShape, Optional ByVal forceSnapshot As Boolean = False, Optional ByVal selectionBound As Boolean = False, Optional ByVal captureRequestToken As Long = 0, Optional ByVal prepareActivation As Boolean = False, Optional ByVal requireLiveXML As Boolean = False)
    On Error GoTo Failed
    If mCapturing Then Exit Sub
    If Not Supported(target) Then Exit Sub
    If EquationLabNativeCommand("MathTypeBridgeTransportActive") <> 0 Then
        If EquationLabNativeCommand("MathTypeBridgeDocumentCaptureAllowed") = 0 Then
            If selectionBound Then ELClearSelectionCapture
            SchedulePoll
            Exit Sub
        End If
    End If
    Dim targetRange As Range
    Set targetRange = target.Range
    If targetRange.StoryType <> wdMainTextStory Then Exit Sub
    mCapturing = True
    Dim shape As InlineShape, selected As Long, index As Long, directory As String, xml As String, result As Long
    Dim generation As Long, elapsed As Double, contentEnd As Long, shapeCount As Long, isSaved As Boolean, selectionText As String, contextHeader As String
    Dim activationNonce As Long, targetStart As Long, candidateStart As Long, previousStart As Long, candidateRange As Range, anchors As Collection, anchorsSorted As Boolean
    Dim enumStart As Double, enumMs As Double, rememberStart As Double, rememberMs As Double
    targetStart = targetRange.Start
    ELObserveDocument targetRange.Document
    selected = -1
    generation = EquationLabNativeCommand("MathTypeBridgeEditGeneration")
    contentEnd = mDocument.Content.End
    shapeCount = mDocument.InlineShapes.Count
    isSaved = mDocument.Saved
    elapsed = Timer - mSnapshotAt
    If elapsed < 0 Then elapsed = elapsed + 86400#
    directory = Options.DefaultFilePath(wdStartupPath)
    Do While Right$(directory, 1) = "/": directory = Left$(directory, Len(directory) - 1): Loop
    If prepareActivation And Not forceSnapshot And isSaved And mSnapshotReady And mSnapshotSaved And generation = mSnapshotGeneration And contentEnd = mSnapshotEnd And shapeCount = mSnapshotShapes And mDocumentIdentity = mSnapshotIdentity Then
        selected = ELReusableSavedEquationIndex(targetRange, directory)
        If selected >= 0 Then
            ELClearActivationAnchor
            activationNonce = ELIssueDocumentActivationNonce(mDocumentIdentity, selected)
            If activationNonce > 0 Then
                ELWriteUtf8 directory & "/.EquationLab/document-reuse.txt", "ELREUSE1" & vbLf & CStr(activationNonce) & vbLf & CStr(mDocumentIdentity) & vbLf & CStr(mSnapshotToken) & vbLf & CStr(selected)
                result = EquationLabNativeCommand("MathTypeBridgeReuseSavedDocumentCapture")
                If result = 0 Then
                    Debug.Print "Equation Lab capture timing enum_ms=0 remember_ms=0 reuse=1"
                    GoTo Captured
                End If
                ELClearActivationAnchor
                activationNonce = 0
            End If
        End If
    End If
    ' A clean document remains a valid snapshot past the short event-coalescing
    ' window. Unsaved snapshots remain short-lived because same-size edits can
    ' leave the range end and formula count unchanged.
    If isSaved Then
        If Not prepareActivation And Not forceSnapshot And mSnapshotReady And captureRequestToken = 0 And generation = mSnapshotGeneration And contentEnd = mSnapshotEnd And shapeCount = mSnapshotShapes And isSaved = mSnapshotSaved And mDocumentIdentity = mSnapshotIdentity And ((selectionBound And isSaved) Or elapsed < 0.5) Then
            selected = EquationIndex(target)
            If selected < 0 Then GoTo BuildSnapshot
            If selectionBound Then
                selectionText = "ELSEL4" & vbLf & CStr(mSnapshotIdentity) & vbLf & CStr(mSnapshotToken) & vbLf & CStr(selected)
            Else
                selectionText = CStr(selected)
            End If
            ELWriteUtf8 directory & "/.EquationLab/document-selection.txt", selectionText
            result = EquationLabNativeCommand("MathTypeBridgeSelectDocumentEquation")
            If result = 0 Then GoTo Captured
        End If
    End If
BuildSnapshot:
    Set mEquations = New Collection
    Set anchors = New Collection
    anchorsSorted = True
    selected = -1
    ' This runs inside Word's selection callback as well as explicit opens.
    ' Reading inline ranges needs no change to the host's painting state.
    enumStart = Timer
    For Each shape In mDocument.InlineShapes
        If Supported(shape) Then
            Set candidateRange = shape.Range
            candidateStart = candidateRange.Start
            If candidateStart = targetStart Then selected = index
            If index > 0 Then
                If candidateStart <= previousStart Then anchorsSorted = False
            End If
            previousStart = candidateStart
            mEquations.Add shape
            anchors.Add candidateRange.Duplicate
            index = index + 1
        End If
    Next
    enumMs = Timer - enumStart
    If enumMs < 0 Then enumMs = enumMs + 86400#
    If selected < 0 Then GoTo Failed
    If prepareActivation Then
        ELClearActivationAnchor
        activationNonce = ELIssueDocumentActivationNonce(mDocumentIdentity, selected)
        If activationNonce <= 0 Then GoTo Failed
        captureRequestToken = activationNonce
    End If
    ' WordOpenXML reflects the live document, including unsaved edits. Never
    ' save, rename, or alter the user's document to obtain this snapshot.
    ELCaptureTimingMarker "MathTypeBridgeCaptureTimingStart"
    mSnapshotToken = EquationLabNativeCommand("MathTypeBridgeNewDocumentToken")
    If Not requireLiveXML Then contextHeader = SavedDocumentCaptureHeader(mDocument, mDocumentIdentity, mSnapshotToken, selected, mEquations.Count, captureRequestToken)
    If Len(contextHeader) > 0 Then
        ELCaptureTimingMarker "MathTypeBridgeCaptureTimingXMLReady"
        result = ELSubmitDocumentCapture(contextHeader)
        If result = 0 Then
            If Not mDocument.Saved Then GoTo Failed
            GoTo SnapshotCaptured
        End If
    End If
    If forceSnapshot And captureRequestToken > 0 And (mEquations.Count > 20 Or contentEnd > 20000) Then
        If EquationLabNativeCommand("MathTypeBridgeDocumentCaptureIsEnrichment") <> 0 Then
            Set mChunkDocument = mDocument
            Set mChunkEquations = mEquations
            mChunkToken = captureRequestToken
            mChunkPart = 0
            mChunkStart = mDocument.Content.Start
            mChunkEnd = contentEnd
            mChunkShapeCount = shapeCount
            mChunkGeneration = generation
            mChunkNumberingRevision = EquationLabRibbon.ELNumberingRevision(mDocument)
            mChunkIdentity = mDocumentIdentity
            mChunkSnapshot = mSnapshotToken
            mChunkSelected = selected
            mChunkSaved = isSaved
            mChunkFullName = mDocument.FullName
            mChunkText = mDocument.Content.Text
            mChunkTextOffset = 1
            mChunkNeedsFullTextCheck = False
            mChunkXmlBytes = 0
            mSnapshotReady = False
            mCapturing = False
            ELContinueDocumentChunks
            Exit Sub
        End If
    End If
    ' Large unsaved documents open the exact owner first. The native transport
    ' requests a fresh full capture only after the editor is ready. A forced
    ' capture always takes the complete live document, never this fragment.
    If captureRequestToken > 0 And (mEquations.Count > 20 Or contentEnd > 20000) Then
        xml = target.Range.WordOpenXML
        ELCaptureTimingMarker "MathTypeBridgeCaptureTimingXMLReady"
        If Len(xml) > 134217728 Then GoTo Failed
        contextHeader = "ELFRAG1" & vbLf & CStr(captureRequestToken) & vbLf & CStr(mDocumentIdentity) & vbLf & CStr(mSnapshotToken) & vbLf & CStr(selected) & vbLf & CStr(mEquations.Count) & vbLf & Replace(Replace(mDocument.Name, vbCr, " "), vbLf, " ") & vbLf
        result = ELSubmitDocumentCapture(contextHeader & xml)
        GoTo SnapshotCaptured
    End If
    xml = mDocument.Content.WordOpenXML
    ELCaptureTimingMarker "MathTypeBridgeCaptureTimingXMLReady"
    If Len(xml) > 134217728 Then GoTo Failed
    ' Word does not emit another selection/double-click event when an already
    ' selected OLE object is opened. An exact selection remains eligible until
    ' the selection changes or one activation consumes it. Other captures keep
    ' the short-lived ELCTX2 contract.
    contextHeader = "ELCTX2"
    If selectionBound Then contextHeader = "ELCTX3"
    If captureRequestToken > 0 Then contextHeader = "ELCTX4"
    If captureRequestToken > 0 Then
        result = ELSubmitDocumentCapture(contextHeader & vbLf & CStr(captureRequestToken) & vbLf & CStr(mDocumentIdentity) & vbLf & CStr(mSnapshotToken) & vbLf & CStr(selected) & vbLf & Replace(Replace(mDocument.Name, vbCr, " "), vbLf, " ") & vbLf & xml)
    Else
        result = ELSubmitDocumentCapture(contextHeader & vbLf & CStr(mDocumentIdentity) & vbLf & CStr(mSnapshotToken) & vbLf & CStr(selected) & vbLf & Replace(Replace(mDocument.Name, vbCr, " "), vbLf, " ") & vbLf & xml)
    End If
SnapshotCaptured:
    rememberStart = Timer
    If result = 0 Then RememberSnapshot anchors
    rememberMs = Timer - rememberStart
    If rememberMs < 0 Then rememberMs = rememberMs + 86400#
    Debug.Print "Equation Lab capture timing enum_ms="; CLng(enumMs * 1000#); " remember_ms="; CLng(rememberMs * 1000#); " equations="; index
    mSnapshotReady = (result = 0)
    mSnapshotAt = Timer
    mSnapshotEnd = contentEnd
    mSnapshotShapes = shapeCount
    mSnapshotSaved = isSaved
    mSnapshotGeneration = generation
    mSnapshotIdentity = mDocumentIdentity
    mSnapshotAnchorSorted = anchorsSorted
Captured:
    mCapturing = False
    If prepareActivation Then
        If result = 0 And selected >= 0 And mSnapshotReady Then
            Set mActivationDocument = mDocument
            Set mActivationRange = target.Range.Duplicate
            ELWriteUtf8 directory & "/.EquationLab/document-activation.txt", "ELACT2" & vbLf & CStr(activationNonce) & vbLf & CStr(mDocumentIdentity) & vbLf & CStr(mSnapshotToken) & vbLf & CStr(selected)
            result = EquationLabNativeCommand("MathTypeBridgePrepareDocumentActivation")
            If result = 0 Then
                mActivationNonce = activationNonce
                mActivationSnapshot = mSnapshotToken
                mActivationIndex = selected
                mActivationAt = Timer
            Else
                ELClearActivationAnchor
            End If
        End If
    End If
    ' The fast opening path still needs the Word-owned callback for later
    ' sidebar target saves. A first cold activation may have no existing poll.
    If result = 0 Then SchedulePoll
    Exit Sub
Failed:
    mCapturing = False
    mSnapshotReady = False
    If activationNonce > 0 Then
        ELClearActivationAnchor
        ELClearSelectionCaptureDuringCapture
    Else
        ELClearSelectionCapture
    End If
    Debug.Print "Equation Lab document context unavailable: "; Err.Number
End Sub

Private Sub SchedulePoll()
    ' Native scheduling observes marked text before entering Word's macro
    ' handler. OnTime would bypass that protection and interrupt composition.
    ' Native owns coalescing. A lost callback must not leave this VBA hint
    ' blocking a later request after native retries have been exhausted.
    mPollScheduled = (EquationLabNativeCommand("MathTypeBridgeScheduleWordHostPoll") = 0)
End Sub

Private Sub ClearInsertion()
    If mChunkInsertion Then ELClearDocumentChunks
    Set mInsertionDocument = Nothing
    Set mInsertionRange = Nothing
    Set mInsertionAfter = Nothing
    mInsertionAfterIndex = -1
    mInsertionAfterXml = ""
    mInsertionIdentity = 0
    mInsertionCount = 0
    mInsertionEnd = 0
    mInsertionSaved = False
    mInsertionFullName = ""
    mInsertionText = ""
    mInsertionToken = 0
    mInsertionLeadingParagraph = False
End Sub

Private Function ELTryCleanupInlineInsertion(ByVal Doc As Document, ByVal insertionStart As Long, ByVal beforeEnd As Long) As Boolean
    On Error GoTo Failed
    Dim insertedEnd As Long, inserted As Range, trailingBreak As Range
    insertedEnd = insertionStart + Doc.Content.End - beforeEnd
    If insertedEnd <= insertionStart Then Exit Function
    Set inserted = Doc.Range(insertionStart, insertedEnd)
    If inserted.InlineShapes.Count = 1 Then
        If Supported(inserted.InlineShapes(1)) Then
            Set trailingBreak = Doc.Range(insertedEnd - 1, insertedEnd)
            If trailingBreak.Start >= inserted.InlineShapes(1).Range.End And trailingBreak.Text = vbCr Then trailingBreak.Delete
        End If
    End If
    ELTryCleanupInlineInsertion = True
    Exit Function
Failed:
    Dim failureNumber As Long
    failureNumber = Err.Number
    Debug.Print "Equation Lab inline paragraph cleanup failed: "; failureNumber
    Err.Clear
End Function

Private Function ELTryUpdateInsertedNumbers(ByVal Doc As Document, ByVal insertionStart As Long, ByVal beforeEnd As Long, ByVal numberFormat As String) As Boolean
    On Error GoTo Failed
    Dim insertedEnd As Long, inserted As Range, field As Field, code As String
    insertedEnd = insertionStart + Doc.Content.End - beforeEnd
    If insertedEnd <= insertionStart Then Exit Function
    Set inserted = Doc.Range(insertionStart, insertedEnd)
    If numberFormat <> "" Then
        ' Shared MathType counters live inside MTPlaceRef's code. A scan of
        ' top-level inserted fields sees the macrobutton, not its nested SEQs.
        ' Recalculate the owning document before acknowledging this insertion.
        EquationLabRibbon.ELUpdateNumbersForDocument Doc
    Else
        For Each field In inserted.Fields
            code = UCase$(Trim$(field.Code.Text))
            If Left$(code, 15) = "SEQ EQUATIONLAB" Then
                EquationLabRibbon.ELUpdateNumbersForDocument Doc
                EquationLabRibbon.ELRememberInsertedNumberFormat Doc, inserted
                Exit For
            End If
        Next
    End If
    If numberFormat <> "" Then EquationLabRibbon.ELAdoptInsertedNumberFormat Doc, numberFormat
    ELTryUpdateInsertedNumbers = True
    Exit Function
Failed:
    Debug.Print "Equation Lab inserted number update failed: "; Err.Number
    Err.Clear
End Function

Public Sub ELBeginEquationInsertion(ByVal kind As String, Optional ByVal leadingParagraph As Boolean = False)
    If EquationLabNativeCommand("MathTypeBridgeInsertionActive") <> 0 Or EquationLabNativeCommand("MathTypeBridgeTransportActive") <> 0 Then
        Err.Raise vbObjectError + 7358, "Equation Lab", "Please finish or cancel the current equation first."
    End If
    On Error GoTo Failed
    Dim completionSupport As Long
    On Error Resume Next
    completionSupport = EquationLabNativeCommand("MathTypeBridgeInsertionCompletionSupport")
    Err.Clear
    On Error GoTo Failed
    If completionSupport <> 1 Then Err.Raise vbObjectError + 7364, "Equation Lab", "Update the Equation Lab Word add-in before inserting an equation."
    If Selection.Start <> Selection.End Or Selection.Range.StoryType <> wdMainTextStory Then
        Err.Raise vbObjectError + 7359, "Equation Lab", "Please place an empty cursor in the document body."
    End If
    Set mInsertionDocument = Selection.Document
    If mInsertionDocument.ReadOnly Then Err.Raise vbObjectError + 7360, "Equation Lab", "This document is read only."
    Set mInsertionRange = Selection.Range.Duplicate
    mInsertionLeadingParagraph = leadingParagraph
    ELObserveDocument mInsertionDocument
    mInsertionToken = EquationLabNativeCommand("MathTypeBridgeNewDocumentToken")
    mInsertionIdentity = KnownDocumentIdentity(mInsertionDocument)
    Set mInsertionAfter = Nothing
    mInsertionAfterXml = ""
    If Not mRequestedInsertionAfter Is Nothing Then
        Set mInsertionAfter = mRequestedInsertionAfter.Duplicate
        mInsertionAfterIndex = mRequestedInsertionIndex
    End If
    Dim xml As String, result As Long, shape As InlineShape, anchor As Range
    Dim insertionEquations As Collection, insertionAnchors As Collection
    Set insertionEquations = New Collection
    For Each shape In mInsertionDocument.InlineShapes
        If Supported(shape) Then insertionEquations.Add shape
    Next
    Set insertionAnchors = New Collection
    For Each shape In insertionEquations
        Set anchor = shape.Range.Duplicate
        insertionAnchors.Add anchor
    Next
    RememberDocumentRanges mInsertionDocument, mInsertionToken, insertionAnchors, insertionEquations
    mInsertionCount = insertionEquations.Count
    mInsertionEnd = mInsertionDocument.Content.End
    xml = SavedDocumentCaptureHeader(mInsertionDocument, mDocumentIdentity, mInsertionToken, 0, insertionEquations.Count, 0)
    If Len(xml) > 0 Then
        result = ELSubmitDocumentCapture(xml, kind)
        If result = 0 Then GoTo InsertionPrepared
    End If
    If (mInsertionCount > 20 Or mInsertionEnd > 20000) And EquationLabNativeCommand("MathTypeBridgeInsertionProgressiveSupport") > 0 Then
        ' Only the exact after-formula anchor (or an empty cursor Range) is
        ' serialized before showing the editor. The full list follows later.
        Dim partialIndex As Long
        partialIndex = -1
        If mInsertionAfter Is Nothing Then
            xml = mInsertionRange.WordOpenXML
        Else
            xml = mInsertionAfter.WordOpenXML
            mInsertionAfterXml = xml
            partialIndex = mInsertionAfterIndex
        End If
        mInsertionSaved = mInsertionDocument.Saved
        mInsertionFullName = mInsertionDocument.FullName
        mInsertionText = mInsertionDocument.Content.Text
        If Len(xml) > 134217728 Then Err.Raise EquationLabRibbon.ELInsertionCaptureLimitError, "Equation Lab", "This document exceeds the 128 MiB Word capture limit."
        result = ELSubmitDocumentCapture("ELINS1" & vbLf & CStr(mInsertionIdentity) & vbLf & CStr(mInsertionToken) & vbLf & CStr(mInsertionCount) & vbLf & CStr(partialIndex) & vbLf & Replace(Replace(mInsertionDocument.Name, vbCr, " "), vbLf, " ") & vbLf & xml, kind)
        If result <> 0 Then Err.Raise EquationLabRibbon.ELInsertionEditorError, "Equation Lab", "The blank equation editor could not be opened."
        GoTo InsertionPrepared
    End If
    xml = mInsertionDocument.Content.WordOpenXML
    If Len(xml) > 134217728 Then Err.Raise EquationLabRibbon.ELInsertionCaptureLimitError, "Equation Lab", "This document exceeds the 128 MiB Word capture limit."
    result = ELSubmitDocumentCapture("ELCTX2" & vbLf & CStr(mDocumentIdentity) & vbLf & CStr(mInsertionToken) & vbLf & "0" & vbLf & Replace(Replace(mInsertionDocument.Name, vbCr, " "), vbLf, " ") & vbLf & xml, kind)
    If result <> 0 Then Err.Raise EquationLabRibbon.ELInsertionEditorError, "Equation Lab", "The blank equation editor could not be opened."
InsertionPrepared:
    SchedulePoll
    Exit Sub
Failed:
    Dim failureNumber As Long
    failureNumber = Err.Number
    ClearInsertion
    Err.Raise failureNumber, "Equation Lab", "Could not prepare the Word insertion (" & CStr(failureNumber) & ")."
End Sub

Private Function ELInsertionFileName() As String
    Dim unit As Long, name As String, prefix As String, i As Long
    prefix = "word-insert-"
    Do
        unit = EquationLabNativeCommand("MathTypeBridgeInsertionFileNameNext")
        If unit < 0 Or (Len(name) >= 80 And unit <> 0) Then GoTo Failed
        If unit = 0 Then Exit Do
        If unit < 33 Or unit > 127 Then GoTo Failed
        name = name & Chr$(unit - 1)
    Loop
    If Left$(name, Len(prefix)) <> prefix Or Right$(name, 5) <> ".docx" Then GoTo Failed
    If Len(name) <> Len(prefix) + 32 + 5 Then GoTo Failed
    For i = Len(prefix) + 1 To Len(name) - 5
        If InStr(1, "0123456789abcdef", Mid$(name, i, 1), vbBinaryCompare) = 0 Then GoTo Failed
    Next
    ELInsertionFileName = name
    Exit Function
Failed:
    Err.Raise vbObjectError + 7364, "Equation Lab", "The equation insertion file is unavailable. Update the Word add-in and reopen the equation."
End Function

Private Function ELValidatedInsertionTarget(ByVal token As Long) As Document
    On Error GoTo Invalid
    Dim Doc As Document, candidate As Document, isOpen As Boolean
    If token <> mInsertionToken Or mInsertionToken <= 0 Then Exit Function
    Set Doc = mInsertionDocument
    If Doc Is Nothing Or mInsertionRange Is Nothing Then Exit Function
    For Each candidate In Application.Documents
        If candidate Is Doc Then isOpen = True: Exit For
    Next
    If Not isOpen Or Doc.ReadOnly Or Doc.ProtectionType <> wdNoProtection Then Exit Function
    If KnownDocumentIdentity(Doc) <> mInsertionIdentity Then Exit Function
    If Not (mInsertionRange.Document Is Doc) Then Exit Function
    If mInsertionRange.StoryType <> wdMainTextStory Or mInsertionRange.Start <> mInsertionRange.End Or mInsertionRange.Text <> "" Then Exit Function
    If Not mInsertionAfter Is Nothing Then
        Dim originalAfter As InlineShape
        Set originalAfter = ResolveBoundEquation(Doc, mInsertionAfter, mInsertionAfterIndex + 1)
        If originalAfter Is Nothing Then Exit Function
        ' A partial opening proved this exact formula's native hash. Recheck
        ' its small immutable capture before authorizing the retained insertion.
        If mInsertionAfterXml <> "" Then
            If originalAfter.Range.WordOpenXML <> mInsertionAfterXml Then Exit Function
        End If
    End If
    Set ELValidatedInsertionTarget = Doc
Invalid:
End Function

Private Sub ELVerifyPendingInsertionTarget()
    Dim claim As Long, token As Long, result As Long, Doc As Document
    ' Older helpers can still service their existing insertion protocol.
    On Error Resume Next
    claim = EquationLabNativeCommand("MathTypeBridgeTakeInsertionTargetCheck")
    Err.Clear
    On Error GoTo 0
    If claim <= 0 Then Exit Sub
    token = EquationLabNativeCommand("MathTypeBridgeInsertionTargetCheckToken")
    Set Doc = ELValidatedInsertionTarget(token)
    If Doc Is Nothing Then claim = -claim
    result = EquationLabNativeCommand("MathTypeBridgeFinishInsertionTargetCheck", claim)
End Sub

Private Sub ApplyInsertion(ByVal token As Long)
    On Error GoTo Failed
    Dim Doc As Document
    Dim start As Long, beforeEnd As Long, target As Range, insertedRange As Range
    Dim existingFragmentBookmark As Range, hadFragmentBookmark As Boolean
    Dim advanceCursor As Boolean
    Dim inlineMode As Long, mutationAttempted As Boolean, mutationCompleted As Boolean
    Dim cleanupFailed As Boolean, numberUpdateFailed As Boolean
    Dim failureNumber As Long, stage As String
    Dim transaction As Collection, recovery As String
    Dim numberFormat As String, codeUnit As Long, insertionFileName As String
    Dim usableWidth As Single, leftIndent As Single, rightIndent As Single
    Dim inlineFormatting As ParagraphFormat, inlineStyle As Variant
    stage = "validate-target"
    Set Doc = ELValidatedInsertionTarget(token)
    If Doc Is Nothing Then GoTo Failed
    stage = "read-fragment"
    inlineMode = EquationLabNativeCommand("MathTypeBridgeInsertionInline")
    If inlineMode < 0 Then GoTo Failed
    insertionFileName = ELInsertionFileName()
    Do
        codeUnit = EquationLabNativeCommand("MathTypeBridgeInsertionNumberingNext")
        If codeUnit < 0 Or Len(numberFormat) >= 128 And codeUnit <> 0 Then GoTo Failed
        If codeUnit = 0 Then Exit Do
        codeUnit = codeUnit - 1
        If codeUnit > 32767 Then codeUnit = codeUnit - 65536
        numberFormat = numberFormat & ChrW$(codeUnit)
    Loop
    Set target = mInsertionRange.Duplicate
    ' The complete DOCX is an insertion fragment, so its sectPr says nothing
    ' about the bound live target. Resolve this before any document mutation.
    If inlineMode = 0 Then ELReadEquationParagraphGeometry target.Paragraphs(1).Range, usableWidth, leftIndent, rightIndent
    If inlineMode = 1 Then
        Set inlineFormatting = target.ParagraphFormat.Duplicate
        inlineStyle = target.Paragraphs(1).Style
    End If
    start = target.Start
    beforeEnd = Doc.Content.End
    If Selection.Document Is Doc Then
        advanceCursor = (Selection.Range.StoryType = wdMainTextStory And Selection.Start = start And Selection.End = start)
    End If
    Dim directory As String
    directory = Options.DefaultFilePath(wdStartupPath)
    Do While Right$(directory, 1) = "/": directory = Left$(directory, Len(directory) - 1): Loop
    stage = "prepare-undo"
    Set transaction = EquationLabRibbon.ELBeginNumberingTransaction(Doc, "Equation Lab insert equation")
    If Len(numberFormat) > 0 Then EquationLabRibbon.ELUpgradeNumberingForInterop Doc
    Set target = mInsertionRange.Duplicate
    start = target.Start: beforeEnd = Doc.Content.End
    hadFragmentBookmark = Doc.Bookmarks.Exists("EquationLabInsertBody")
    If hadFragmentBookmark Then Set existingFragmentBookmark = Doc.Bookmarks("EquationLabInsertBody").Range.Duplicate
    stage = "insert-fragment"
    mutationAttempted = True
    If mInsertionLeadingParagraph Then
        target.InsertBefore vbCr
        target.SetRange start + 1, start + 1
        start = target.Start
        beforeEnd = Doc.Content.End
    End If
    target.InsertFile FileName:=directory & "/.EquationLab/" & insertionFileName, Range:="EquationLabInsertBody", ConfirmConversions:=False, Link:=False, Attachment:=False
    mutationCompleted = True
    stage = "restore-layout"
    ' InsertFile can import the fragment's internal range marker. It is not
    ' a document reference. Preserve a user's pre-existing same-name marker.
    If Doc.Bookmarks.Exists("EquationLabInsertBody") Then Doc.Bookmarks("EquationLabInsertBody").Delete
    If hadFragmentBookmark Then Doc.Bookmarks.Add Name:="EquationLabInsertBody", Range:=existingFragmentBookmark
    Set insertedRange = Doc.Range(start, start + Doc.Content.End - beforeEnd)
    If inlineMode = 0 Then
        If insertedRange.InlineShapes.Count <> 1 Then Err.Raise vbObjectError + 7360, "Equation Lab", "The inserted equation paragraph could not be resolved."
        ELApplyEquationParagraphGeometry insertedRange.InlineShapes(1).Range.Paragraphs(1).Range, usableWidth, leftIndent, rightIndent, (Len(numberFormat) > 0)
    End If
    On Error Resume Next
    ELInvalidateDocumentSnapshot
    Err.Clear
    On Error GoTo Failed
    ' InsertFile includes the fragment's paragraph mark. For one inline OLE
    ' object followed by that new mark, remove only the inserted mark so
    ' following body text stays in its original paragraph. Never delete an
    ' original paragraph boundary or infer the mode from the initial button.
    If inlineMode = 1 Then
        cleanupFailed = Not ELTryCleanupInlineInsertion(Doc, start, beforeEnd)
        If cleanupFailed Then Err.Raise vbObjectError + 7360, "Equation Lab", "The inline paragraph could not be restored."
        If Not cleanupFailed Then
            If insertedRange.InlineShapes.Count <> 1 Then Err.Raise vbObjectError + 7360, "Equation Lab", "The inline equation paragraph could not be resolved."
            With insertedRange.InlineShapes(1).Range.Paragraphs(1).Range
                .Style = inlineStyle
                .ParagraphFormat = inlineFormatting
            End With
        End If
    End If
    If inlineMode = 0 Then numberUpdateFailed = Not ELTryUpdateInsertedNumbers(Doc, start, beforeEnd, numberFormat)
    If numberUpdateFailed Then Err.Raise vbObjectError + 7360, "Equation Lab", "The inserted number could not be updated."
    If advanceCursor Then ELAdvanceInsertionCursor Doc, insertedRange
    stage = "commit-undo"
    EquationLabRibbon.ELCommitNumberingTransaction transaction: Set transaction = Nothing
    ' Completion does not select or activate the new OLE object. Its content
    ' has already been edited; opening it again causes focus and sizing-frame races.
    ELQueueInsertionCompletion token, "MathTypeBridgeFinishInsertionV2"
    GoTo Finished
Failed:
    failureNumber = Err.Number
    If Not transaction Is Nothing Then
        recovery = EquationLabRibbon.ELTransactionRecoveryMessage(Doc, transaction)
        Set transaction = Nothing
        If recovery = "" Then mutationAttempted = False: mutationCompleted = False
    ElseIf failureNumber = EquationLabRibbon.ELNumberingRecoveryError Then
        ' Opening our undo record failed after a Word mutation may have run.
        mutationAttempted = True
    End If
    On Error Resume Next
    If recovery <> "" Then
        ELInvalidateDocumentSnapshot
        ELQueueInsertionCompletion token, "MathTypeBridgeUncertainInsertionV2"
        MsgBox EquationLabRibbon.ELWordErrorMessage( _
            "Word could not restore the document after insertion. Check the document before saving.", _
            "0057 006F 0072 0064 0020 65E0 6CD5 5728 63D2 5165 540E 6062 590D 6587 6863 3002 8BF7 5728 4FDD 5B58 524D 68C0 67E5 6587 6863 3002", failureNumber), vbExclamation, "Equation Lab"
    ElseIf mutationCompleted Then
        ELInvalidateDocumentSnapshot
        ELQueueInsertionCompletion token, "MathTypeBridgeFinishInsertionV2"
        MsgBox EquationLabRibbon.ELWordErrorMessage( _
            "The equation was inserted, but Word could not confirm the paragraph layout. Check the paragraph in Word.", _
            "516C 5F0F 5DF2 63D2 5165 FF0C 4F46 0020 0057 006F 0072 0064 0020 65E0 6CD5 786E 8BA4 6BB5 843D 5E03 5C40 3002 8BF7 5728 0020 0057 006F 0072 0064 0020 4E2D 68C0 67E5 8BE5 6BB5 843D 3002", failureNumber), vbExclamation, "Equation Lab"
    ElseIf mutationAttempted Then
        ELInvalidateDocumentSnapshot
        ELQueueInsertionCompletion token, "MathTypeBridgeUncertainInsertionV2"
        MsgBox EquationLabRibbon.ELWordErrorMessage( _
            "Word may have inserted the equation. Check the document before trying again.", _
            "0057 006F 0072 0064 0020 53EF 80FD 5DF2 63D2 5165 516C 5F0F 3002 8BF7 68C0 67E5 6587 6863 540E 518D 8BD5 3002", failureNumber), vbExclamation, "Equation Lab"
    Else
        ELQueueInsertionCompletion token, "MathTypeBridgeFailInsertionV2"
        If failureNumber <> 0 Then MsgBox EquationLabRibbon.ELWordErrorMessage( _
            "Word could not apply the equation insertion. Check the insertion point and try again.", _
            "0057 006F 0072 0064 0020 65E0 6CD5 63D2 5165 516C 5F0F 3002 8BF7 68C0 67E5 63D2 5165 4F4D 7F6E 540E 91CD 8BD5 3002", failureNumber), vbExclamation, "Equation Lab"
    End If
    Debug.Print "Equation Lab insertion failed at "; stage; ": "; failureNumber
    Err.Clear
Finished:
    ClearInsertion
End Sub

Private Sub ELQueueInsertionCompletion(ByVal token As Long, ByVal command As String)
    mInsertionCompletionToken = token
    mInsertionCompletionCommand = command
    mInsertionCompletionAttempts = 0
    ELRetryInsertionCompletion
End Sub

Private Sub ELRetryInsertionCompletion()
    Const MaximumAttempts As Long = 3
    Dim result As Long, failureNumber As Long
    If mInsertionCompletionToken <= 0 Then Exit Sub
    mInsertionCompletionAttempts = mInsertionCompletionAttempts + 1
    On Error Resume Next
    Err.Clear
    result = EquationLabNativeCommand(mInsertionCompletionCommand, mInsertionCompletionToken)
    failureNumber = Err.Number
    Err.Clear
    On Error GoTo 0
    If failureNumber <> 0 Or result <> 0 Then Debug.Print "Equation Lab insertion completion attempt="; mInsertionCompletionAttempts; "; result="; result; "; VBA error="; failureNumber
    ' Native can report an obsolete token if the first call already completed
    ' or a cleanup deadline retired the claim. The document was handled once.
    If (failureNumber = 0 And (result = 0 Or result = 1)) Or mInsertionCompletionAttempts >= MaximumAttempts Then
        mInsertionCompletionToken = 0
        mInsertionCompletionCommand = ""
        mInsertionCompletionAttempts = 0
        Exit Sub
    End If
    On Error Resume Next
    SchedulePoll
    Err.Clear
End Sub

Private Sub ELAdvanceInsertionCursor(ByVal Doc As Document, ByVal inserted As Range)
    On Error GoTo Unavailable
    ' Advance only the original empty insertion cursor. A user who moved to
    ' another document or another position keeps that selection unchanged.
    If Not (Selection.Document Is Doc) Then Exit Sub
    If Selection.Range.StoryType <> wdMainTextStory Then Exit Sub
    If Selection.Start <> inserted.Start Or Selection.End > inserted.End Then Exit Sub
    Selection.SetRange Start:=inserted.End, End:=inserted.End
Unavailable:
End Sub

Public Sub ELPollNavigation()
    ELRegisterNumberingSupport
    On Error GoTo Failed
    mPollScheduled = False
    ELReconcileKnownDocuments
    ELRetryInsertionCompletion
    ELVerifyPendingInsertionTarget
    Dim insertionToken As Long, insertionError As Long, workspaceRefreshResult As Long
    insertionToken = EquationLabNativeCommand("MathTypeBridgeTakeInsertionV2")
    If mWorkspaceRefreshRecheck Then
        ' Workspace publication is optional. Once taken, the fragment must
        ' reach ApplyInsertion even if this independent command raises.
        On Error Resume Next
        mWorkspaceRefreshRecheck = False
        workspaceRefreshResult = EquationLabNativeCommand("MathTypeBridgeQueueWorkspaceRefresh")
        Err.Clear
        On Error GoTo Failed
    End If
    If insertionToken > 0 Then
        ApplyInsertion insertionToken
        SchedulePoll
        Exit Sub
    End If
    If EquationLabNativeCommand("MathTypeBridgeInsertionActive") <> 0 Then
        If mChunkInsertion And mChunkToken > 0 Then
            ELContinueDocumentChunks
        Else
            Dim insertionDocumentToken As Long
            insertionDocumentToken = EquationLabNativeCommand("MathTypeBridgeTakeInsertionDocumentRequest")
            If insertionDocumentToken > 0 Then ELBeginInsertionDocumentChunks insertionDocumentToken
        End If
        SchedulePoll
        Exit Sub
    End If
    If mInsertionToken > 0 Then
        ClearInsertion
        insertionError = EquationLabNativeCommand("MathTypeBridgeInsertionError")
        If insertionError = 7 Then
            Debug.Print "Equation Lab insertion outcome unconfirmed"
            MsgBox "Equation Lab could not confirm the insertion. Check the document before trying again.", vbExclamation, "Equation Lab"
        ElseIf insertionError <> 0 Then
            Debug.Print "Equation Lab insertion stopped before applying the fragment; native error="; insertionError
            MsgBox "Equation Lab could not complete this insertion. The document was not changed." & vbCrLf & "Bridge error: " & CStr(insertionError) & ". You can try inserting again.", vbExclamation, "Equation Lab"
        End If
    End If
    Dim saveToken As Long
    saveToken = EquationLabNativeCommand("MathTypeBridgeTakeBackgroundSave")
    If saveToken > 0 Then
        ApplyBackgroundSave saveToken
        ELWatchNativeSession
        Exit Sub
    End If
    Dim revealToken As Long
    ' Yield between document capture chunks for an explicit navigation. Older
    ' helpers never claim a reveal and need no change to ordinary polling.
    On Error Resume Next
    revealToken = EquationLabNativeCommand("MathTypeBridgeTakeWordRevealRequest")
    Err.Clear
    On Error GoTo Failed
    If revealToken > 0 Then
        ApplyWordDocumentRequest revealToken
        SchedulePoll
        Exit Sub
    End If
    If mChunkToken > 0 Then
        ELContinueDocumentChunks
        ELWatchNativeSession
        Exit Sub
    End If
    Dim captureToken As Long
    captureToken = EquationLabNativeCommand("MathTypeBridgeTakeDocumentCaptureRequest")
    If captureToken > 0 Then
        ApplyDocumentCaptureRequest captureToken
        ELReportDocumentCaptureFailure
        ELWatchNativeSession
        Exit Sub
    End If
    ELReportDocumentCaptureFailure
    If EquationLabNativeCommand("MathTypeBridgeTransportActive") <> 0 Then SchedulePoll: Exit Sub
    Dim documentRequestToken As Long
    documentRequestToken = EquationLabNativeCommand("MathTypeBridgeTakeWordDocumentRequest")
    If documentRequestToken > 0 Then
        ApplyWordDocumentRequest documentRequestToken
        SchedulePoll
        Exit Sub
    End If
    ' Word for Mac can leave newly visible inline previews blank after a
    ' jump. Repaint once after layout settles, without changing zoom,
    ' selection, document content, or another macro's ScreenUpdating state.
    ' Share the existing timer: Word supports only one pending OnTime task.
    If Not mPaintDocument Is Nothing Then
        If Application.Documents.Count > 0 Then
            If mPaintDocument Is ActiveDocument Then
                If Application.ScreenUpdating Then
                    Application.ScreenRefresh
                End If
            End If
        End If
        Set mPaintDocument = Nothing
    End If
    Dim target As Long, shape As InlineShape
    target = EquationLabNativeCommand("MathTypeBridgeTakeNavigation")
    If target <= 0 Then
        ' Only an integer request check is repeated. WordOpenXML runs once
        ' for an explicit request, never as periodic background polling.
        ELWatchNativeSession
        Exit Sub
    End If
    If mDocument Is Nothing Or mEquations Is Nothing Then Exit Sub
    If target > mEquations.Count Then Exit Sub
    Set shape = mEquations(target)
    If Not Supported(shape) Then Exit Sub
    shape.Range.Select
    ELCaptureEquation shape
    shape.OLEFormat.Activate
    Exit Sub
Failed:
    Debug.Print "Equation Lab navigation unavailable: "; Err.Number
End Sub

Private Function ELIsRequestId(ByVal value As String) As Boolean
    If Len(value) <> 64 Then Exit Function
    Dim i As Long, character As String
    For i = 1 To 64
        character = Mid$(value, i, 1)
        If Not (character >= "0" And character <= "9") And Not (character >= "a" And character <= "f") Then Exit Function
    Next
    ELIsRequestId = True
End Function

Private Function ELIsUnsignedInteger(ByVal value As String) As Boolean
    If Len(value) = 0 Then Exit Function
    Dim i As Long, character As String
    For i = 1 To Len(value)
        character = Mid$(value, i, 1)
        If character < "0" Or character > "9" Then Exit Function
    Next
    ELIsUnsignedInteger = True
End Function

Private Function ELFirstSupportedEquation(ByVal Doc As Document) As InlineShape
    On Error GoTo Missing
    Dim candidate As InlineShape
    For Each candidate In Doc.InlineShapes
        If Supported(candidate) Then
            Set ELFirstSupportedEquation = candidate
            Exit Function
        End If
    Next
Missing:
End Function

Private Sub ELFinishWordDocumentRequest(ByVal command As String)
    On Error Resume Next
    Dim ignored As Long, directory As String, path As String
    ignored = EquationLabNativeCommand(command)
    directory = Options.DefaultFilePath(wdStartupPath)
    Do While Right$(directory, 1) = "/": directory = Left$(directory, Len(directory) - 1): Loop
    path = directory & "/.EquationLab/native-document-request.txt"
    If Len(Dir$(path)) > 0 Then Kill path
    Err.Clear
    On Error GoTo 0
End Sub

Private Sub ApplyWordDocumentRequest(ByVal requestToken As Long)
    On Error GoTo Failed
    Dim failureNumber As Long, stage As String
    Dim directory As String, path As String, fileNumber As Integer, content As String, fields As Variant
    Dim requestId As String, identity As String, snapshot As Long, targetIndex As Long, identityToken As Long
    Dim digest As String, separator As Long, Doc As Document, candidate As Document, anchors As Collection, anchor As Range, shape As InlineShape
    Dim isOpen As Boolean, result As Long, insertionMode As String, insertionKind As String, insertionCall As Boolean
    Dim insertionPoint As Range, paragraphRange As Range, needsParagraph As Boolean
    Dim reveal As Boolean
    stage = "read-request"
    directory = Options.DefaultFilePath(wdStartupPath)
    Do While Right$(directory, 1) = "/": directory = Left$(directory, Len(directory) - 1): Loop
    path = directory & "/.EquationLab/native-document-request.txt"
    fileNumber = FreeFile
    Open path For Binary Access Read Lock Read As #fileNumber
    content = Space$(LOF(fileNumber))
    If Len(content) = 0 Then GoTo Failed
    Get #fileNumber, , content
    Close #fileNumber
    fileNumber = 0
    fields = Split(content, vbLf)
    If fields(0) = "ELDREQ3" Then
        If UBound(fields) <> 9 Or fields(9) <> "" Then GoTo Failed
        insertionMode = CStr(fields(8))
        Select Case insertionMode
            Case "inline": insertionKind = "Inline"
            Case "display": insertionKind = "Display"
            Case "numbered-left": insertionKind = "Left"
            Case "numbered-right": insertionKind = "Right"
            Case Else: GoTo Failed
        End Select
        If fields(3) <> "1" And fields(3) <> "2" Then GoTo Failed
    ElseIf fields(0) = "ELDREQ4" Then
        If UBound(fields) <> 8 Or fields(3) <> "1" Or fields(8) <> "" Then GoTo Failed
        reveal = True
    ElseIf UBound(fields) <> 8 Or fields(0) <> "ELDREQ2" Or fields(8) <> "" Then
        GoTo Failed
    End If
    If CLng(fields(1)) <> requestToken Or requestToken <= 0 Then GoTo Failed
    requestId = CStr(fields(2))
    If Not ELIsRequestId(requestId) Then GoTo Failed
    If EquationLabNativeCommand("MathTypeBridgeWordDocumentRequestCurrent") = 0 Then GoTo Cancelled
    If fields(3) = "0" Then
        If fields(4) <> "" Or fields(5) <> "0" Or fields(6) <> "0" Or fields(7) <> "" Then GoTo Failed
        If Application.Documents.Count = 0 Then
            ELFinishWordDocumentRequest "MathTypeBridgeFinishWordDocumentRequestNoDocument"
            Exit Sub
        End If
        Set Doc = ActiveDocument
        ELObserveDocument Doc
        Set shape = ELSelectedEquation(Selection)
        If shape Is Nothing Then
            Set shape = ELFirstSupportedEquation(Doc)
        ElseIf Not Supported(shape) Then
            Set shape = ELFirstSupportedEquation(Doc)
        End If
        If shape Is Nothing Then
            ELFinishWordDocumentRequest "MathTypeBridgeFinishWordDocumentRequestEmpty"
            Exit Sub
        End If
    ElseIf fields(3) = "2" Then
        identity = CStr(fields(4))
        If fields(5) <> "0" Or fields(6) <> "0" Or fields(7) <> "" Then GoTo Failed
        separator = InStrRev(identity, ":")
        If separator <= 1 Or separator = Len(identity) Then GoTo Failed
        If Not ELIsUnsignedInteger(Mid$(identity, separator + 1)) Then GoTo Failed
        identityToken = CLng(Mid$(identity, separator + 1))
        If identityToken <= 0 Or mKnownDocuments Is Nothing Or mKnownDocumentIds Is Nothing Then GoTo Failed
        For Each candidate In mKnownDocuments
            If KnownDocumentIdentity(candidate) = identityToken Then
                Set Doc = candidate
                Exit For
            End If
        Next
        If Doc Is Nothing Or KnownDocumentIdentity(Doc) <> identityToken Then GoTo Failed
        For Each candidate In Application.Documents
            If candidate Is Doc Then isOpen = True: Exit For
        Next
        If Not isOpen Or Doc.ReadOnly Then GoTo Failed
        If Not (Doc Is ActiveDocument) Then Doc.Activate
        If Not (Doc Is ActiveDocument) Then GoTo Failed
        ELObserveDocument Doc
        If insertionMode <> "" Then
            If Not (Selection.Document Is Doc) Or Selection.Start <> Selection.End Then GoTo Failed
            Set insertionPoint = Selection.Range.Duplicate
            GoTo PrepareInsertionRequest
        End If
        Set shape = ELSelectedEquation(Selection)
        If shape Is Nothing Then
            Set shape = ELFirstSupportedEquation(Doc)
        ElseIf Not Supported(shape) Or Not (shape.Range.Document Is Doc) Then
            Set shape = ELFirstSupportedEquation(Doc)
        End If
        If shape Is Nothing Then
            ELFinishWordDocumentRequest "MathTypeBridgeFinishWordDocumentRequestEmpty"
            Exit Sub
        End If
    ElseIf fields(3) = "1" Then
        stage = "validate-target"
        identity = CStr(fields(4)): digest = CStr(fields(7))
        If Len(digest) <> 64 Or Not ELIsRequestId(digest) Then GoTo Failed
        If Not ELIsUnsignedInteger(CStr(fields(5))) Or Not ELIsUnsignedInteger(CStr(fields(6))) Then GoTo Failed
        snapshot = CLng(fields(5)): targetIndex = CLng(fields(6))
        If snapshot <= 0 Or targetIndex < 0 Or targetIndex > 10000 Then GoTo Failed
        separator = InStrRev(identity, ":")
        If separator <= 1 Or separator = Len(identity) Then GoTo Failed
        If Not ELIsUnsignedInteger(Mid$(identity, separator + 1)) Then GoTo Failed
        identityToken = CLng(Mid$(identity, separator + 1))
        If identityToken <= 0 Then GoTo Failed
        If reveal Then
            ApplyWordReveal identityToken, snapshot, targetIndex + 1
            Exit Sub
        End If
        stage = "find-document"
        If insertionMode = "" And snapshot = mNumberedSaveSnapshot And targetIndex + 1 = mNumberedSaveIndex Then
            Set Doc = mNumberedSaveDocument
            If Not Doc Is Nothing Then
                If KnownDocumentIdentity(Doc) <> identityToken Or Doc.Content.End <> mNumberedSaveEnd Or Doc.InlineShapes.Count <> mNumberedSaveShapes Or EquationLabRibbon.ELNumberingRevision(Doc) <> mNumberedSaveRevision Then Set Doc = Nothing
            End If
            If Not Doc Is Nothing Then Set shape = ELNumberedSaveEquation(Doc, targetIndex + 1)
        End If
        If shape Is Nothing Then
            If mBoundDocuments Is Nothing Or mBoundRanges Is Nothing Then GoTo Failed
            Set Doc = mBoundDocuments(CStr(snapshot))
        End If
        If KnownDocumentIdentity(Doc) <> identityToken Then GoTo Failed
        For Each candidate In Application.Documents
            If candidate Is Doc Then isOpen = True: Exit For
        Next
        If Not isOpen Or Doc.ReadOnly Then GoTo Failed
        If shape Is Nothing Then
            stage = "resolve-anchor"
            Set anchors = mBoundRanges(CStr(snapshot))
            If targetIndex + 1 > anchors.Count Then GoTo Failed
            Set anchor = anchors(targetIndex + 1)
            Set shape = ResolveBoundEquation(Doc, anchor, targetIndex + 1)
            If shape Is Nothing Then GoTo Failed
        End If
    Else
        GoTo Failed
    End If
    If Not (shape.Range.Document Is Doc) Or shape.Range.StoryType <> wdMainTextStory Then GoTo Failed
    If shape.Range.InlineShapes.Count <> 1 Or Not Supported(shape) Then GoTo Failed
    If insertionMode <> "" Then
        If Not (Doc Is ActiveDocument) Then Doc.Activate
        If Not (Doc Is ActiveDocument) Then GoTo Failed
        ' Insert after the complete paragraph, including its existing number.
        ' At the document/cell end defer a new paragraph until actual commit.
        Set paragraphRange = shape.Range.Paragraphs(1).Range.Duplicate
        If Right$(paragraphRange.Text, 2) = vbCr & Chr$(7) Then
            Set insertionPoint = Doc.Range(paragraphRange.End - 2, paragraphRange.End - 2)
            needsParagraph = True
        ElseIf paragraphRange.End >= Doc.Content.End Then
            Set insertionPoint = Doc.Range(Doc.Content.End - 1, Doc.Content.End - 1)
            needsParagraph = True
        Else
            Set insertionPoint = Doc.Range(paragraphRange.End, paragraphRange.End)
        End If
        GoTo PrepareInsertionRequest
    End If
    If EquationLabNativeCommand("MathTypeBridgeWordDocumentRequestCurrent") = 0 Then GoTo Cancelled
    If EquationLabNativeCommand("MathTypeBridgeBeginWordDocumentRequest") = 0 Then GoTo Cancelled
    stage = "open-equation"
    ELOpenEquation shape
    ELFinishWordDocumentRequest "MathTypeBridgeFinishWordDocumentRequestOpened"
    Exit Sub
PrepareInsertionRequest:
    If Doc.ReadOnly Or Doc.ProtectionType <> wdNoProtection Then GoTo Failed
    If insertionPoint Is Nothing Then GoTo Failed
    If Not (insertionPoint.Document Is Doc) Or insertionPoint.StoryType <> wdMainTextStory Then GoTo Failed
    If EquationLabNativeCommand("MathTypeBridgeWordDocumentRequestCurrent") = 0 Then GoTo Cancelled
    If EquationLabNativeCommand("MathTypeBridgeBeginWordDocumentRequest") = 0 Then GoTo Cancelled
    Set mRequestedInsertionAfter = Nothing
    If fields(3) = "1" Then
        Set mRequestedInsertionAfter = shape.Range.Duplicate
        mRequestedInsertionIndex = targetIndex
    End If
    Err.Clear
    stage = "prepare-insertion"
    insertionCall = True
    EquationLabRibbon.ELStartEquationInsertion insertionKind, insertionPoint, needsParagraph
    insertionCall = False
    Set mRequestedInsertionAfter = Nothing
    ELFinishWordDocumentRequest "MathTypeBridgeFinishWordDocumentRequestOpened"
    Exit Sub
Cancelled:
    Set mRequestedInsertionAfter = Nothing
    ' A status recheck retired this request before activation. Do not open it.
    On Error Resume Next
    If Len(Dir$(path)) > 0 Then Kill path
    Err.Clear
    On Error GoTo 0
    Exit Sub
Failed:
    failureNumber = Err.Number
    On Error Resume Next
    Set mRequestedInsertionAfter = Nothing
    If fileNumber <> 0 Then Close #fileNumber
    Debug.Print "Equation Lab document request failed at "; stage; ": "; failureNumber
    If insertionCall And failureNumber = EquationLabRibbon.ELBookmarkConflictError Then
        ELFinishWordDocumentRequest "MathTypeBridgeFinishWordDocumentRequestBookmarkConflict"
    Else
        ELFinishWordDocumentRequest "MathTypeBridgeFinishWordDocumentRequestFailed"
    End If
End Sub

Private Sub ApplyWordReveal(ByVal identity As Long, ByVal snapshot As Long, ByVal index As Long)
    On Error GoTo Failed
    Dim Doc As Document, candidate As Document, shape As InlineShape
    For Each candidate In Application.Documents
        If KnownDocumentIdentity(candidate) = identity Then
            Set Doc = candidate
            Exit For
        End If
    Next
    If Doc Is Nothing Then
        ELFinishWordDocumentRequest "MathTypeBridgeFinishWordDocumentRequestNoDocument"
        Exit Sub
    End If
    Set shape = ResolveWordRevealEquation(Doc, snapshot, index)
    If shape Is Nothing Then GoTo Failed
    If EquationLabNativeCommand("MathTypeBridgeBeginWordDocumentRequest") = 0 Then GoTo Failed
    ELRevealEquationInWindow Doc, shape.Range.Duplicate
    ELFinishWordDocumentRequest "MathTypeBridgeFinishWordDocumentRequestRevealed"
    Exit Sub
Failed:
    ELFinishWordDocumentRequest "MathTypeBridgeFinishWordDocumentRequestFailed"
End Sub

Private Function ResolveWordRevealEquation(ByVal Doc As Document, ByVal snapshot As Long, ByVal index As Long) As InlineShape
    On Error GoTo Missing
    Dim bound As Document, anchors As Collection, shapes As Collection, anchor As Range
    Dim shape As InlineShape, retained As InlineShape, retainedRange As Range
    If mBoundDocuments Is Nothing Or mBoundRanges Is Nothing Or mBoundShapes Is Nothing Then Exit Function
    Set bound = mBoundDocuments(CStr(snapshot))
    If Not (bound Is Doc) Then Exit Function
    Set anchors = mBoundRanges(CStr(snapshot))
    Set shapes = mBoundShapes(CStr(snapshot))
    If index > anchors.Count Or index > shapes.Count Then Exit Function
    Set anchor = anchors(index)
    Set retained = shapes(index)
    Set retainedRange = retained.Range
    ' A range alone can survive a deletion or replacement. Require the
    ' retained shape as well as the live range and original ordinal.
    Set shape = ResolveBoundEquation(Doc, anchor, index, True)
    If shape Is Nothing Then Exit Function
    If Not (retainedRange.Document Is Doc) Or Not Supported(retained) Then Exit Function
    If retainedRange.StoryType <> wdMainTextStory Or retainedRange.InlineShapes.Count <> 1 Then Exit Function
    If retainedRange.Start <> shape.Range.Start Or retainedRange.End <> shape.Range.End Then Exit Function
    Set ResolveWordRevealEquation = retained
Missing:
End Function

Private Sub ELRevealEquationInWindow(ByVal Doc As Document, ByVal target As Range)
    On Error GoTo Failed
    Dim previousWindow As Window, previousSelection As Range, number As Long
    Set previousWindow = ActiveWindow
    ELBeginRibbonNavigation
    mRibbonNavigationSelecting = True
    If Not (Doc Is ActiveDocument) Then Doc.Activate
    If Not (Doc Is ActiveDocument) Then Err.Raise vbObjectError + 7381, "Equation Lab", "Word could not activate the document."
    Set previousSelection = Selection.Range.Duplicate
    target.Select
    If Not (Selection.Document Is Doc) Or Selection.Start <> target.Start Or Selection.End <> target.End Then
        Err.Raise vbObjectError + 7381, "Equation Lab", "Word could not select the equation."
    End If
    ' Range.Select also brings the result into view. ScrollIntoView can be
    ' unavailable in some views (e.g. Outline), so keep the valid selection.
    On Error Resume Next
    ActiveWindow.ScrollIntoView target, True
    mRibbonNavigationSelecting = False
    Err.Clear
    Exit Sub
Failed:
    number = Err.Number
    On Error Resume Next
    If Not previousSelection Is Nothing Then previousSelection.Select
    If Not previousWindow Is Nothing Then previousWindow.Activate
    mRibbonNavigationSelecting = False
    On Error GoTo 0
    Err.Raise number, "Equation Lab", "Could not reveal the equation (" & CStr(number) & ")."
End Sub

Private Function KnownDocumentIdentity(ByVal Doc As Document) As Long
    On Error GoTo Missing
    If mKnownDocuments Is Nothing Then Exit Function
    Dim i As Long
    For i = 1 To mKnownDocuments.Count
        If Doc Is mKnownDocuments(i) Then
            KnownDocumentIdentity = CLng(mKnownDocumentIds(i))
            Exit Function
        End If
    Next
Missing:
End Function

Private Function ExactSelectedEquation(ByVal selected As Selection, ByVal Doc As Document) As InlineShape
    On Error GoTo Missing
    If Application.Documents.Count = 0 Then Exit Function
    If Not (Doc Is ActiveDocument) Or Not (selected.Document Is Doc) Then Exit Function
    If selected.Range.StoryType <> wdMainTextStory Then Exit Function
    Dim shapes As InlineShapes, shape As InlineShape, position As Long
    position = selected.Range.Start
    Set shapes = selected.InlineShapes
    If shapes.Count = 1 Then
        Set shape = shapes(1)
        If position >= shape.Range.Start And position < shape.Range.End And selected.Range.End <= shape.Range.End And EditableEquation(shape) Then
            Set ExactSelectedEquation = shape
            Exit Function
        End If
    End If
    ' The paragraph collection is only a lookup surface. The selected OLE
    ' character must still contain the actual selection start; there is no
    ' single-object paragraph fallback.
    Set shapes = selected.Paragraphs(1).Range.InlineShapes
    For Each shape In shapes
        If position >= shape.Range.Start And position < shape.Range.End And selected.Range.End <= shape.Range.End Then
            If EditableEquation(shape) Then Set ExactSelectedEquation = shape
            Exit Function
        End If
    Next
    ' Word can expose an embedded equation as an EMBED field. Blue text
    ' selection then includes field delimiters outside the OLE character.
    ' Accept only that field's own envelope, never adjacent body text.
    Dim embedded As Field, fieldStart As Long
    For Each embedded In selected.Paragraphs(1).Range.Fields
        If embedded.Type = wdFieldEmbed Then
            If embedded.Result.InlineShapes.Count = 1 Then
                Set shape = embedded.Result.InlineShapes(1)
                If EditableEquation(shape) Then
                    fieldStart = EmbeddedEquationFieldStart(embedded, Doc)
                    If fieldStart >= 0 Then
                        If position >= fieldStart And position <= shape.Range.Start And selected.Range.End >= shape.Range.End And selected.Range.End <= embedded.Result.End + 1 Then
                            Set ExactSelectedEquation = shape
                            Exit Function
                        End If
                    End If
                End If
            End If
        End If
    Next
Missing:
End Function

Private Function EmbeddedEquationFieldStart(ByVal embedded As Field, ByVal Doc As Document) As Long
    On Error GoTo Missing
    EmbeddedEquationFieldStart = -1
    Dim position As Long, text As String
    ' Mac Word's EMBED field can report Code.Start two positions past the
    ' opening delimiter, and hides delimiter characters from Range.Text.
    ' Accept only these empty control positions or an explicit field-begin
    ' character; stop before any adjacent body text.
    For position = embedded.Code.Start - 1 To embedded.Code.Start - 2 Step -1
        If position < 0 Then Exit For
        text = Doc.Range(position, position + 1).Text
        If Len(text) > 0 And text <> Chr$(19) Then Exit For
        EmbeddedEquationFieldStart = position
        If text = Chr$(19) Then Exit Function
    Next
Missing:
End Function

Private Function ResolveBoundEquation(ByVal Doc As Document, ByVal anchor As Range, ByVal expectedIndex As Long, Optional ByVal readOnlyCapture As Boolean = False) As InlineShape
    On Error GoTo Missing
    If Doc Is Nothing Or anchor Is Nothing Then Exit Function
    If Not (anchor.Document Is Doc) Then Exit Function
    If anchor.StoryType <> wdMainTextStory Or anchor.Start >= anchor.End Then Exit Function
    Dim shape As InlineShape, span As Range, index As Long, startAt As Long, endAt As Long
    startAt = anchor.Start
    endAt = anchor.End
    If readOnlyCapture Then
        ' Word can expand a retained OLE range to include its EMBED field
        ' delimiters after activation. Recover only its single inline object.
        On Error Resume Next
        If anchor.InlineShapes.Count = 1 Then Set span = anchor.InlineShapes(1).Range
        On Error GoTo Missing
        If Not span Is Nothing Then
            startAt = span.Start
            endAt = span.End
        End If
    End If
    For Each shape In Doc.InlineShapes
        If Supported(shape) Then
            If shape.Range.Start = startAt And shape.Range.End = endAt Then
                If shape.Range.StoryType <> wdMainTextStory Then Exit Function
                If Not readOnlyCapture Then
                    If shape.Range.InlineShapes.Count <> 1 Then Exit Function
                End If
                If index + 1 <> expectedIndex Then Exit Function
                Set ResolveBoundEquation = shape
                Exit Function
            End If
            index = index + 1
        End If
    Next
Missing:
End Function

Private Function EmbeddedEquationFieldForShape(ByVal Doc As Document, ByVal target As InlineShape) As Field
    On Error GoTo Missing
    If Doc Is Nothing Or target Is Nothing Then Exit Function
    If Not (target.Range.Document Is Doc) Or target.Range.StoryType <> wdMainTextStory Then Exit Function
    Dim targetStart As Long, targetEnd As Long, embedded As Field, resultShape As InlineShape, fieldStart As Long
    targetStart = target.Range.Start
    targetEnd = target.Range.End
    For Each embedded In target.Range.Paragraphs(1).Range.Fields
        If embedded.Type = wdFieldEmbed Then
            If embedded.Result.InlineShapes.Count = 1 Then
                Set resultShape = embedded.Result.InlineShapes(1)
                If resultShape.Range.Start = targetStart And resultShape.Range.End = targetEnd Then
                    fieldStart = EmbeddedEquationFieldStart(embedded, Doc)
                    If fieldStart >= 0 And fieldStart <= targetStart And embedded.Result.End + 1 >= targetEnd Then
                        Set EmbeddedEquationFieldForShape = embedded
                        Exit Function
                    End If
                End If
            End If
        End If
    Next
Missing:
    Err.Clear
End Function

Private Function RangeWithinEmbeddedEquationEnvelope(ByVal Doc As Document, ByVal span As Range, ByVal target As InlineShape, ByVal embedded As Field) As Boolean
    On Error GoTo Missing
    If Doc Is Nothing Or span Is Nothing Or target Is Nothing Or embedded Is Nothing Then Exit Function
    If Not (span.Document Is Doc) Or span.StoryType <> wdMainTextStory Then Exit Function
    If Not (target.Range.Document Is Doc) Or target.Range.StoryType <> wdMainTextStory Then Exit Function
    If embedded.Type <> wdFieldEmbed Then Exit Function
    If embedded.Result.InlineShapes.Count <> 1 Then Exit Function
    Dim resultShape As InlineShape, fieldStart As Long, fieldEnd As Long
    Set resultShape = embedded.Result.InlineShapes(1)
    If resultShape.Range.Start <> target.Range.Start Or resultShape.Range.End <> target.Range.End Then Exit Function
    fieldStart = EmbeddedEquationFieldStart(embedded, Doc)
    If fieldStart < 0 Then Exit Function
    fieldEnd = embedded.Result.End + 1
    If fieldStart > target.Range.Start Or fieldEnd < target.Range.End Then Exit Function
    RangeWithinEmbeddedEquationEnvelope = (span.Start >= fieldStart And span.End <= fieldEnd)
Missing:
    Err.Clear
End Function

Private Function ResolvePostActivationBackgroundEquation(ByVal Doc As Document, ByVal anchor As Range, ByVal liveShape As InlineShape, ByVal preField As Field, ByVal expectedIndex As Long, ByVal expectedShapeCount As Long) As InlineShape
    On Error GoTo Missing
    Dim resolved As InlineShape, candidate As InlineShape, embedded As Field
    ' Path 1: the retained Range anchor still matches the exact inline object.
    Set resolved = ResolveBoundEquation(Doc, anchor, expectedIndex)
    If Not resolved Is Nothing Then
        Set ResolvePostActivationBackgroundEquation = resolved
        Exit Function
    End If
    If Doc Is Nothing Or anchor Is Nothing Then Exit Function
    If Doc.InlineShapes.Count <> expectedShapeCount Then Exit Function
    ' Path 2: Word expanded the retained Range to include its own wdFieldEmbed
    ' delimiters during activation without collapsing or detaching the Range.
    If anchor.Document Is Doc And anchor.StoryType = wdMainTextStory And anchor.Start < anchor.End Then
        If anchor.Paragraphs.Count = 1 And anchor.InlineShapes.Count = 1 Then
            Set candidate = anchor.InlineShapes(1)
            If Supported(candidate) Then
                Set embedded = EmbeddedEquationFieldForShape(Doc, candidate)
                If RangeWithinEmbeddedEquationEnvelope(Doc, anchor, candidate, embedded) Then
                    If anchor.Start <= candidate.Range.Start And anchor.End >= candidate.Range.End Then
                        Set resolved = ResolveBoundEquation(Doc, candidate.Range, expectedIndex)
                        If Not resolved Is Nothing Then
                            Set ResolvePostActivationBackgroundEquation = resolved
                            Exit Function
                        End If
                    End If
                End If
            End If
        End If
    End If
    ' Path 3: the retained Range collapsed during SaveObject, but both the
    ' activated InlineShape COM object and its enclosing wdFieldEmbed COM object
    ' survived intact and still bound the retained anchor. Never relocate by
    ' ordinal alone if Word deleted or replaced the live COM objects.
    If Not liveShape Is Nothing And Not preField Is Nothing Then
        If liveShape.Range.Document Is Doc And liveShape.Range.StoryType = wdMainTextStory Then
            If liveShape.Range.InlineShapes.Count = 1 And Supported(liveShape) Then
                If RangeWithinEmbeddedEquationEnvelope(Doc, anchor, liveShape, preField) Then
                    Set resolved = ResolveBoundEquation(Doc, liveShape.Range, expectedIndex)
                    If Not resolved Is Nothing Then
                        Set ResolvePostActivationBackgroundEquation = resolved
                        Exit Function
                    End If
                End If
            End If
        End If
    End If
Missing:
    Err.Clear
End Function

Private Sub ELClearDocumentChunks()
    Set mChunkDocument = Nothing
    Set mChunkEquations = Nothing
    mChunkToken = 0
    mChunkSaved = False
    mChunkFullName = ""
    mChunkText = ""
    mChunkTextOffset = 0
    mChunkNeedsFullTextCheck = False
    mChunkXmlBytes = 0
    mChunkInsertion = False
    mCapturing = False
End Sub

Private Sub ELBeginInsertionDocumentChunks(ByVal token As Long)
    On Error GoTo Failed
    If token <> mInsertionToken Or token <= 0 Then GoTo Failed
    If EquationLabNativeCommand("MathTypeBridgeInsertionDocumentRequestToken") <> token Then Exit Sub
    If Not ELIsDocumentOpen(mInsertionDocument) Then GoTo Failed
    If KnownDocumentIdentity(mInsertionDocument) <> mInsertionIdentity Then GoTo Failed
    If mInsertionDocument.Saved <> mInsertionSaved Or mInsertionDocument.FullName <> mInsertionFullName Then GoTo Failed
    If mInsertionDocument.Content.End <> mInsertionEnd Or mInsertionDocument.Content.Text <> mInsertionText Then GoTo Failed
    Dim equations As Collection, shape As InlineShape, result As Long
    Set equations = New Collection
    For Each shape In mInsertionDocument.InlineShapes
        If Supported(shape) Then equations.Add shape
    Next
    If equations.Count <> mInsertionCount Then GoTo Failed
    Set mChunkDocument = mInsertionDocument
    Set mChunkEquations = equations
    mChunkInsertion = True
    mChunkToken = token
    mChunkPart = 0
    mChunkStart = mInsertionDocument.Content.Start
    mChunkEnd = mInsertionEnd
    mChunkShapeCount = mInsertionDocument.InlineShapes.Count
    mChunkGeneration = EquationLabNativeCommand("MathTypeBridgeEditGeneration")
    mChunkNumberingRevision = EquationLabRibbon.ELNumberingRevision(mInsertionDocument)
    mChunkIdentity = mInsertionIdentity
    mChunkSnapshot = EquationLabNativeCommand("MathTypeBridgeNewDocumentToken")
    mChunkSelected = 0
    mChunkSaved = mInsertionSaved
    mChunkFullName = mInsertionFullName
    mChunkText = mInsertionText
    mChunkTextOffset = 1
    mChunkNeedsFullTextCheck = False
    mChunkXmlBytes = 0
    ELContinueDocumentChunks
    Exit Sub
Failed:
    result = EquationLabNativeCommand("MathTypeBridgeFailInsertionDocumentCapture")
    ELClearDocumentChunks
End Sub

Private Function ELDocumentChunkRequestToken() As Long
    If mChunkInsertion Then
        ELDocumentChunkRequestToken = EquationLabNativeCommand("MathTypeBridgeInsertionDocumentRequestToken")
    Else
        ELDocumentChunkRequestToken = EquationLabNativeCommand("MathTypeBridgeDocumentCaptureRequestToken")
    End If
End Function

Private Function ELChunkDocumentMetadataMatches() As Boolean
    On Error GoTo Missing
    If Not ELIsDocumentOpen(mChunkDocument) Then Exit Function
    If KnownDocumentIdentity(mChunkDocument) <> mChunkIdentity Then Exit Function
    If mChunkDocument.Content.End <> mChunkEnd Or mChunkDocument.InlineShapes.Count <> mChunkShapeCount Then Exit Function
    If EquationLabNativeCommand("MathTypeBridgeEditGeneration") <> mChunkGeneration Then Exit Function
    If EquationLabRibbon.ELNumberingRevision(mChunkDocument) <> mChunkNumberingRevision Then Exit Function
    If mChunkDocument.Saved <> mChunkSaved Or mChunkDocument.FullName <> mChunkFullName Then Exit Function
    ELChunkDocumentMetadataMatches = True
Missing:
End Function

Private Function ELNextDocumentChunkEnd(ByVal Doc As Document, ByVal chunkStart As Long, ByVal chunkEnd As Long, ByVal partIndex As Long, ByVal xmlBytesUsed As Long) As Long
    ' Keep segmented capture within a fixed part budget (64 <= native 256 cap)
    ' and an adaptive XML byte budget. Larger ranges amortize WordOpenXML setup
    ' and shared styles; paragraph boundaries keep objects and fields intact.
    Const CHUNK_PART_BUDGET As Long = 64
    Const CHUNK_MIN_CHARS As Long = 7500
    Const CHUNK_BYTE_BUDGET As Long = 100663296
    Dim remaining As Long, remainingParts As Long, avgBytes As Long, byteRemainingParts As Long
    Dim stepSize As Long, last As Long, span As Range, paraStart As Long
    remaining = chunkEnd - chunkStart
    If remaining <= 0 Then
        ELNextDocumentChunkEnd = chunkEnd
        Exit Function
    End If
    remainingParts = CHUNK_PART_BUDGET - partIndex
    If remainingParts < 1 Then remainingParts = 1
    If partIndex > 0 And xmlBytesUsed > 0 Then
        If xmlBytesUsed >= CHUNK_BYTE_BUDGET Then
            remainingParts = 1
        Else
            avgBytes = xmlBytesUsed \ partIndex
            If avgBytes < 1 Then avgBytes = 1
            byteRemainingParts = (CHUNK_BYTE_BUDGET - xmlBytesUsed) \ avgBytes
            If byteRemainingParts < 1 Then byteRemainingParts = 1
            If byteRemainingParts < remainingParts Then remainingParts = byteRemainingParts
        End If
    End If
    If remainingParts <= 1 Then
        ELNextDocumentChunkEnd = chunkEnd
        Exit Function
    End If
    stepSize = (remaining + remainingParts - 1) \ remainingParts
    If stepSize < CHUNK_MIN_CHARS Then stepSize = CHUNK_MIN_CHARS
    last = chunkStart + stepSize
    If last >= chunkEnd Then
        ELNextDocumentChunkEnd = chunkEnd
        Exit Function
    End If
    Set span = Doc.Range(chunkStart, last)
    paraStart = span.Paragraphs.Last.Range.Start
    If paraStart > chunkStart And paraStart < last Then last = paraStart
    ELNextDocumentChunkEnd = last
End Function

Private Sub ELContinueDocumentChunks()
    On Error GoTo Failed
    Dim token As Long, result As Long, last As Long, span As Range, xml As String, header As String, final As Long
    Dim chunkText As String, chunkLen As Long, fullVerified As Boolean
    token = mChunkToken
    If token <= 0 Then Exit Sub
    If ELDocumentChunkRequestToken() <> token Then ELClearDocumentChunks: Exit Sub
    If Not ELChunkDocumentMetadataMatches() Then GoTo Failed
    ' Never serialize a range while the user is actively working in Word.
    ' The next host tick resumes the same bound request, without selecting it.
    ' Any foreground pause requires a full Content.Text recheck on resume.
    If EquationLabNativeCommand("MathTypeBridgeCanReadDocumentChunk") = 0 Then
        mChunkNeedsFullTextCheck = True
        SchedulePoll
        Exit Sub
    End If
    If mChunkNeedsFullTextCheck Then
        If mChunkDocument.Content.Text <> mChunkText Then GoTo Failed
        mChunkNeedsFullTextCheck = False
        fullVerified = True
    End If
    mCapturing = True
    last = ELNextDocumentChunkEnd(mChunkDocument, mChunkStart, mChunkEnd, mChunkPart, mChunkXmlBytes)
    Set span = mChunkDocument.Range(mChunkStart, last)
    ' Verify only this chunk's local text slice against mChunkText on ordinary
    ' background ticks (O(N) total). Any mismatch falls back to a full
    ' Content.Text check so same-length edits still fail while field-split text
    ' quirks never false-fail.
    chunkText = span.Text
    chunkLen = Len(chunkText)
    If mChunkTextOffset > 0 Then
        If chunkLen > 0 Then
            If mChunkTextOffset + chunkLen - 1 <= Len(mChunkText) Then
                If Mid$(mChunkText, mChunkTextOffset, chunkLen) = chunkText Then
                    mChunkTextOffset = mChunkTextOffset + chunkLen
                Else
                    If Not fullVerified Then
                        If mChunkDocument.Content.Text <> mChunkText Then GoTo Failed
                        fullVerified = True
                    End If
                    mChunkTextOffset = 0
                End If
            Else
                If Not fullVerified Then
                    If mChunkDocument.Content.Text <> mChunkText Then GoTo Failed
                    fullVerified = True
                End If
                mChunkTextOffset = 0
            End If
        End If
    ElseIf Not fullVerified Then
        If mChunkDocument.Content.Text <> mChunkText Then GoTo Failed
        fullVerified = True
    End If
    ELCaptureTimingMarker "MathTypeBridgeCaptureTimingStart"
    xml = span.WordOpenXML
    ELCaptureTimingMarker "MathTypeBridgeCaptureTimingXMLReady"
    If Len(xml) > 134217728 Then GoTo Failed
    final = 0
    If last = mChunkEnd Then final = 1
    If final = 1 Then
        ' Recheck metadata, save identity, and full Content.Text once before
        ' committing the final segment to catch earlier-range same-length edits.
        If Not ELChunkDocumentMetadataMatches() Then GoTo Failed
        If mChunkDocument.Content.Text <> mChunkText Then GoTo Failed
    End If
    header = "ELPART1" & vbLf & CStr(token) & vbLf & CStr(mChunkIdentity) & vbLf & CStr(mChunkSnapshot) & vbLf & CStr(mChunkSelected) & vbLf & CStr(mChunkEquations.Count) & vbLf & CStr(mChunkPart) & vbLf & CStr(final) & vbLf & Replace(Replace(mChunkDocument.Name, vbCr, " "), vbLf, " ") & vbLf
    If mChunkInsertion Then header = "ELIPART1" & Mid$(header, Len("ELPART1") + 1)
    result = ELSubmitDocumentCapture(header & xml)
    If final = 0 Then
        If result <> 1 Then GoTo Failed
        If Len(xml) >= 134217728 - mChunkXmlBytes Then
            mChunkXmlBytes = 134217728
        Else
            mChunkXmlBytes = mChunkXmlBytes + Len(xml)
        End If
        mChunkStart = last
        mChunkPart = mChunkPart + 1
        mCapturing = False
        If mChunkInsertion Then
            result = EquationLabNativeCommand("MathTypeBridgeQueueInsertionDocumentChunk")
        Else
            result = EquationLabNativeCommand("MathTypeBridgeQueueDocumentChunk")
        End If
        If result <> 0 Then GoTo Failed
        Exit Sub
    End If
    If result <> 0 Then GoTo Failed
    Dim anchors As Collection, shape As InlineShape
    Set anchors = New Collection
    For Each shape In mChunkEquations
        anchors.Add shape.Range.Duplicate
    Next
    RememberDocumentRanges mChunkDocument, mChunkSnapshot, anchors, mChunkEquations
    ' This segmented snapshot is intentionally not reusable by an ordinary
    ' selection event; every future activation still gets its own fresh nonce.
    mSnapshotReady = False
    If Not mChunkInsertion Then result = EquationLabNativeCommand("MathTypeBridgeFinishDocumentCaptureRequest")
    ELClearDocumentChunks
    Exit Sub
Failed:
    If token > 0 Then
        If ELDocumentChunkRequestToken() = token Then
            If mChunkInsertion Then
                result = EquationLabNativeCommand("MathTypeBridgeFailInsertionDocumentCapture")
            Else
                result = EquationLabNativeCommand("MathTypeBridgeFailDocumentCaptureRequest")
            End If
        End If
    End If
    ELClearDocumentChunks
End Sub

Private Sub ApplyDocumentCaptureRequest(ByVal requestToken As Long)
    On Error GoTo Failed
    Dim snapshot As Long, index As Long, identity As Long, result As Long
    Dim Doc As Document, candidate As Document, anchors As Collection, anchor As Range, shape As InlineShape, isOpen As Boolean, enrichment As Boolean
    snapshot = EquationLabNativeCommand("MathTypeBridgeDocumentCaptureSnapshot")
    index = EquationLabNativeCommand("MathTypeBridgeDocumentCaptureIndex")
    identity = EquationLabNativeCommand("MathTypeBridgeDocumentCaptureIdentity")
    enrichment = (EquationLabNativeCommand("MathTypeBridgeDocumentCaptureIsEnrichment") <> 0)
    If EquationLabNativeCommand("MathTypeBridgeDocumentCaptureRequestToken") <> requestToken Then Exit Sub
    If snapshot > 0 Then
        If index <= 0 Or identity <= 0 Then GoTo Failed
        If mBoundDocuments Is Nothing Or mBoundRanges Is Nothing Then GoTo Failed
        Set Doc = mBoundDocuments(CStr(snapshot))
        If KnownDocumentIdentity(Doc) <> identity Then GoTo Failed
        For Each candidate In Application.Documents
            If candidate Is Doc Then isOpen = True: Exit For
        Next
        If Not isOpen Then GoTo Failed
        Set anchors = mBoundRanges(CStr(snapshot))
        If index > anchors.Count Then GoTo Failed
        Set anchor = anchors(index)
        If enrichment Then
            Set shape = ResolveBoundEquation(Doc, anchor, index, True)
        Else
            Set shape = ResolveBoundEquation(Doc, anchor, index)
        End If
        If shape Is Nothing Then GoTo Failed
    Else
        If snapshot <> 0 Or index <> 0 Or identity <> 0 Or Application.Documents.Count = 0 Then GoTo Failed
        Set Doc = ActiveDocument
        If Not (Selection.Document Is Doc) Then GoTo Failed
        ELObserveDocument Doc
        ' A document switch retires this claimed token and creates a request
        ' for the still-active native activation against the newly observed doc.
        If EquationLabNativeCommand("MathTypeBridgeDocumentCaptureRequestToken") <> requestToken Then Exit Sub
        Set shape = ExactSelectedEquation(Selection, Doc)
        If shape Is Nothing Then GoTo Failed
    End If
    If Not (shape.Range.Document Is Doc) Then GoTo Failed
    If shape.Range.StoryType <> wdMainTextStory Then GoTo Failed
    If Not enrichment Then
        If shape.Range.InlineShapes.Count <> 1 Then GoTo Failed
    End If
    If Not Supported(shape) Then GoTo Failed
    ELObserveDocument Doc
    If EquationLabNativeCommand("MathTypeBridgeDocumentCaptureRequestToken") <> requestToken Then Exit Sub
    ' Bound requests use the retained Document+Range and its unchanged index.
    ' Unbound requests use only the exact current OLE selection in ActiveDocument.
    ' Both paths carry a one-shot token into the fresh full-document capture.
    ELCaptureEquation shape, True, True, requestToken, False, (EquationLabNativeCommand("MathTypeBridgeDocumentCaptureRequiresLiveXML") > 0)
    If mChunkToken = requestToken Then Exit Sub
    If EquationLabNativeCommand("MathTypeBridgeDocumentCaptureRequestToken") <> requestToken Then Exit Sub
    result = EquationLabNativeCommand("MathTypeBridgeFinishDocumentCaptureRequest")
    Exit Sub
Failed:
    If EquationLabNativeCommand("MathTypeBridgeDocumentCaptureRequestToken") = requestToken Then
        result = EquationLabNativeCommand("MathTypeBridgeFailDocumentCaptureRequest")
    End If
    Debug.Print "Equation Lab requested document capture unavailable: "; Err.Number
End Sub

Private Sub ApplyBackgroundSave(ByVal token As Long)
    On Error GoTo Failed
    Dim Doc As Document, anchors As Collection, anchor As Range, shape As InlineShape, liveShape As InlineShape, preField As Field, index As Long, preShapeCount As Long, result As Long
    Dim stage As String, failureNumber As Long, side As Long, codeUnit As Long, numberFormat As String
    Dim chapter As Long, section As Long, expectedChapter As Long, expectedSection As Long, existingRevision As Long
    Dim displayOnly As Boolean
    stage = "bindings"
    If mBoundDocuments Is Nothing Or mBoundRanges Is Nothing Then GoTo Failed
    stage = "document-anchor"
    Set Doc = mBoundDocuments(CStr(token))
    Set anchors = mBoundRanges(CStr(token))
    stage = "target-index"
    index = EquationLabNativeCommand("MathTypeBridgeBackgroundSaveIndex")
    If index <= 0 Or index > anchors.Count Then GoTo Failed
    Set anchor = anchors(index)
    stage = "resolve-equation"
    Set shape = ResolveBoundEquation(Doc, anchor, index)
    If shape Is Nothing Then GoTo Failed
    stage = "validate-equation"
    If Not (shape.Range.Document Is Doc) Then GoTo Failed
    If shape.Range.InlineShapes.Count <> 1 Then GoTo Failed
    If Not Supported(shape) Then GoTo Failed
    Set liveShape = shape
    Set preField = EmbeddedEquationFieldForShape(Doc, shape)
    preShapeCount = Doc.InlineShapes.Count
    existingRevision = -1
    If mNumberingExistingRegistered Then existingRevision = EquationLabNativeCommand("MathTypeBridgeBackgroundNumberingExistingRevision")
    If existingRevision >= 0 Then
        If Doc.ReadOnly Or Doc.ProtectionType <> wdNoProtection Or Doc.TrackRevisions Then GoTo Failed
        If EquationLabRibbon.ELNumberingRevision(Doc) <> existingRevision Then GoTo Failed
    End If
    ' Word may accept the OLE update without marking its container dirty.
    ' Mark this verified document before activating its exact target; this
    ' neither saves the file nor replaces its owner. A failed activation can
    ' leave an extra save prompt.
    stage = "mark-document-dirty"
    If existingRevision < 0 Then Doc.Saved = False
    ' Activation supplies the target's real OLE owner and client site. Native
    ' code verifies its original Native hash and applies the prepared result
    ' directly. Do not select/scroll the object or launch the editor again.
    stage = "activate-ole"
    shape.OLEFormat.Activate
    stage = "numbering-side"
    side = EquationLabNativeCommand("MathTypeBridgeBackgroundNumberingSide")
    If side > 0 Then
        If side <> 1 And side <> 2 Then Err.Raise vbObjectError + 7380, "Equation Lab", "Invalid numbering side."
        stage = "numbering-format"
        Do
            codeUnit = EquationLabNativeCommand("MathTypeBridgeBackgroundNumberingNext")
            If codeUnit < 0 Or Len(numberFormat) >= 128 And codeUnit <> 0 Then Err.Raise vbObjectError + 7380, "Equation Lab", "Invalid numbering format."
            If codeUnit = 0 Then Exit Do
            codeUnit = codeUnit - 1
            If codeUnit > 32767 Then codeUnit = codeUnit - 65536
            numberFormat = numberFormat & ChrW$(codeUnit)
        Loop
        stage = "resolve-numbering-target"
        Set shape = ResolvePostActivationBackgroundEquation(Doc, anchor, liveShape, preField, index, preShapeCount)
        If shape Is Nothing Then Err.Raise vbObjectError + 7380, "Equation Lab", "The saved equation is no longer available for numbering."
        stage = "apply-numbering"
        If existingRevision >= 0 And EquationLabRibbon.ELNumberingRevision(Doc) <> existingRevision Then GoTo Failed
        chapter = EquationLabNativeCommand("MathTypeBridgeBackgroundNumberingChapter")
        section = EquationLabNativeCommand("MathTypeBridgeBackgroundNumberingSection")
        expectedChapter = EquationLabNativeCommand("MathTypeBridgeBackgroundNumberingExpectedChapter")
        expectedSection = EquationLabNativeCommand("MathTypeBridgeBackgroundNumberingExpectedSection")
        EquationLabRibbon.NumberSelectedEquation Doc, shape, (side = 2), numberFormat, True, chapter, section, expectedChapter, expectedSection, (existingRevision >= 0), displayOnly
        ELRememberNumberedSave Doc, token, index
        stage = "finish-numbering"
        result = -1
        If displayOnly Then
            On Error Resume Next
            result = EquationLabNativeCommand("MathTypeBridgeFinishBackgroundNumberingDisplayOnly")
            On Error GoTo Failed
        End If
        If result <> 0 Then result = EquationLabNativeCommand("MathTypeBridgeFinishBackgroundNumbering")
        If result <> 0 Then Err.Raise vbObjectError + 7380, "Equation Lab", "Word did not confirm the numbering update."
    End If
    stage = "finish-activation"
    If side <= 0 Then result = EquationLabNativeCommand("MathTypeBridgeBackgroundSaveActivationFinished")
    mSnapshotReady = False
    Exit Sub
Failed:
    ' Preserve the original error before the bridge call can overwrite Err.
    ' Do not log document identity, content, paths or session tokens.
    failureNumber = Err.Number
    result = EquationLabNativeCommand("MathTypeBridgeFailBackgroundSave")
    Debug.Print "Equation Lab background save unavailable at "; stage; ": "; failureNumber
End Sub

Private Sub ELRememberNumberedSave(ByVal Doc As Document, ByVal snapshot As Long, ByVal index As Long)
    On Error GoTo Missing
    Set mNumberedSaveDocument = Nothing
    mNumberedSaveEnd = Doc.Content.End
    mNumberedSaveShapes = Doc.InlineShapes.Count
    mNumberedSaveRevision = EquationLabRibbon.ELNumberingRevision(Doc)
    mNumberedSaveSnapshot = snapshot
    mNumberedSaveIndex = index
    Set mNumberedSaveDocument = Doc
Missing:
End Sub

Private Function ELNumberedSaveEquation(ByVal Doc As Document, ByVal expectedIndex As Long) As InlineShape
    On Error GoTo Missing
    ' Word can move a retained OLE Range when it replaces the adjacent number.
    ' Use the saved document and ordinal only for the just-committed target.
    ' The App still checks the returned document, ordinal, and Native hash.
    Dim shape As InlineShape, index As Long
    For Each shape In Doc.InlineShapes
        If Supported(shape) Then
            index = index + 1
            If index = expectedIndex Then
                If shape.Range.StoryType = wdMainTextStory Then Set ELNumberedSaveEquation = shape
                Exit Function
            End If
        End If
    Next
Missing:
End Function
