Attribute VB_Name = "EquationLabPptRibbon"
Option Explicit

Private mTrackedPresentations As Collection
Private mTrackedTokens As Collection
Private mInstanceSeq As Long

Public Sub Auto_Open()
    EquationLabPptLoader.ELPptConnectAtStartup
    On Error Resume Next
    If EquationLabPptLoader.ELPptEnsureConnected() Then
        Call EquationLabPptLoader.ELPptCallInt32("ELPptStartWorkspacePolling")
        ELPptPublishWorkspace
    End If
    On Error GoTo 0
End Sub

Public Sub ELPptRibbonInsert(ByVal control As IRibbonControl)
    Dim targetFile As String
    Dim targetWritten As Boolean
    Dim fileNum As Integer
    On Error GoTo Failed
    Dim targetSlide As Slide
    Set targetSlide = RequireEditableSlide()
    Dim targetPres As Presentation
    Set targetPres = targetSlide.Parent
    If targetPres Is Nothing Or ELPptIsAddInPresentation(targetPres) Then
        Err.Raise vbObjectError + 7520, "Equation Lab", "Open a PowerPoint presentation first."
    End If
    If targetPres.ReadOnly Then
        Err.Raise vbObjectError + 7521, "Equation Lab", "This presentation is read-only."
    End If
    If Not EquationLabPptLoader.ELPptEnsureConnected() Then
        Err.Raise vbObjectError + 7510, "Equation Lab", "Equation Lab PowerPoint component is not ready."
    End If
    If EquationLabPptLoader.ELPptRegistrationStateValue() <> 1 Then
        Err.Raise vbObjectError + 7512, "Equation Lab", "Equation.DSMT4 registry file is not installed."
    End If
    If EquationLabPptLoader.ELPptCallInt32("ELPptTransportActive") <> 0 Then
        Err.Raise vbObjectError + 7513, "Equation Lab", "Finish or cancel the active Equation Lab edit first."
    End If
    Dim dirPath As String
    dirPath = ELPptGroupContainerDir()
    If Len(dirPath) = 0 Then
        Err.Raise vbObjectError + 7514, "Equation Lab", "Equation Lab PowerPoint group container is unavailable."
    End If
    Dim instanceToken As String
    instanceToken = ELPptInstanceToken(targetPres)
    targetFile = dirPath & "/insert-target.txt"
    fileNum = FreeFile
    Open targetFile For Output As #fileNum
    Print #fileNum, "identity=" & ELPptEncodeAscii(ELPptPresentationIdentity(targetPres))
    Print #fileNum, "instanceToken=" & ELPptEncodeAscii(instanceToken)
    Print #fileNum, "name=" & ELPptEncodeAscii(targetPres.Name)
    Print #fileNum, "slideId=" & CStr(targetSlide.SlideID)
    Print #fileNum, "slideIndex=" & CStr(targetSlide.SlideIndex)
    Print #fileNum, "slideWidthPt100=" & CStr(CLng(targetPres.PageSetup.SlideWidth * 100!))
    Print #fileNum, "slideHeightPt100=" & CStr(CLng(targetPres.PageSetup.SlideHeight * 100!))
    Close #fileNum
    fileNum = 0
    targetWritten = True
    Dim hr As Long
    hr = EquationLabPptLoader.ELPptCallInt32("ELPptStartInsert")
    If hr <> 0 Then
        Err.Raise vbObjectError + 7514, "Equation Lab", "Could not start the Equation Lab insertion session (" & CStr(hr) & ")."
    End If
    Exit Sub
Failed:
    Dim errNum As Long
    errNum = Err.Number
    On Error Resume Next
    If fileNum <> 0 Then Close #fileNum
    If targetWritten And Len(targetFile) > 0 Then Kill targetFile
    On Error GoTo 0
    MsgBox ELPptErrorMessage(errNum), vbExclamation, "Equation Lab"
End Sub

Public Sub ELPptRibbonEdit(ByVal control As IRibbonControl)
    On Error GoTo Failed
    Dim shp As Shape
    Set shp = RequireSelectedEquation()
    If Not EquationLabPptLoader.ELPptEnsureConnected() Then
        Err.Raise vbObjectError + 7510, "Equation Lab", "Equation Lab PowerPoint component is not ready."
    End If
    shp.OLEFormat.Activate
    Exit Sub
Failed:
    MsgBox ELPptErrorMessage(Err.Number), vbExclamation, "Equation Lab"
End Sub

Public Sub ELPptRibbonOpenApp(ByVal control As IRibbonControl)
    On Error GoTo Failed
    If Not EquationLabPptLoader.ELPptEnsureConnected() Then
        Err.Raise vbObjectError + 7510, "Equation Lab", "Equation Lab PowerPoint component is not ready."
    End If
    Dim hr As Long
    hr = EquationLabPptLoader.ELPptCallInt32("ELPptOpenEditor")
    If hr <> 0 Then
        Err.Raise vbObjectError + 7515, "Equation Lab", "Could not open Equation Lab (" & CStr(hr) & ")."
    End If
    Exit Sub
Failed:
    MsgBox ELPptErrorMessage(Err.Number), vbExclamation, "Equation Lab"
End Sub

' Invoked by the native bridge via the in-process PowerPoint macro AppleEvent
' once the user confirms "Finish and Insert" in Equation Lab.
Public Sub ELPptCompletePendingInsert()
    Dim acked As Long
    Dim finished As Boolean
    Dim fileNum As Integer
    Dim failCode As Long
    failCode = 0
    On Error GoTo Failed
    If Not EquationLabPptLoader.ELPptEnsureConnected() Then Exit Sub
    acked = EquationLabPptLoader.ELPptCallInt32("ELPptAcknowledgePump")
    If EquationLabPptLoader.ELPptCallInt32("ELPptHasPendingInsert") = 0 Then Exit Sub

    Dim pendingPath As String
    pendingPath = ELPptGroupContainerDir() & "/pending-insert.txt"
    Dim boundIdentity As String
    Dim boundInstanceToken As String
    Dim boundSlideId As Long
    Dim boundSlideWidthPt100 As Long
    Dim boundSlideHeightPt100 As Long
    Dim lineText As String
    Dim eqPos As Long
    Dim key As String
    Dim fieldValue As String

    fileNum = FreeFile
    Open pendingPath For Input As #fileNum
    Do While Not EOF(fileNum)
        Line Input #fileNum, lineText
        eqPos = InStr(1, lineText, "=", vbBinaryCompare)
        If eqPos > 1 Then
            key = Left$(lineText, eqPos - 1)
            fieldValue = Mid$(lineText, eqPos + 1)
            Select Case key
                Case "identity": boundIdentity = ELPptDecodeAscii(fieldValue)
                Case "instanceToken": boundInstanceToken = ELPptDecodeAscii(fieldValue)
                Case "slideId": boundSlideId = CLng(VBA.Val(fieldValue))
                Case "slideWidthPt100": boundSlideWidthPt100 = CLng(VBA.Val(fieldValue))
                Case "slideHeightPt100": boundSlideHeightPt100 = CLng(VBA.Val(fieldValue))
            End Select
        End If
    Loop
    Close #fileNum
    fileNum = 0

    If Len(boundIdentity) = 0 Or Len(boundInstanceToken) = 0 Or boundSlideId <= 0 Then
        failCode = -1
        Err.Raise vbObjectError + 7524, "Equation Lab", "Missing bound PowerPoint presentation target."
    End If

    Dim targetPres As Presentation
    Set targetPres = ELPptFindPresentationInstance(boundIdentity, boundInstanceToken)
    If targetPres Is Nothing Then
        failCode = -1
        Err.Raise vbObjectError + 7524, "Equation Lab", "The target presentation was closed."
    End If
    If targetPres.ReadOnly Then
        failCode = -3
        Err.Raise vbObjectError + 7521, "Equation Lab", "This presentation is read-only."
    End If

    Dim sld As Slide
    Set sld = ELPptFindSlideById(targetPres, boundSlideId)
    If sld Is Nothing Then
        failCode = -2
        Err.Raise vbObjectError + 7525, "Equation Lab", "The target slide was deleted or is no longer available."
    End If

    Dim widthPt As Single
    Dim heightPt As Single
    widthPt = CSng(EquationLabPptLoader.ELPptCallInt32("ELPptPendingInsertWidthPt100")) / 100!
    heightPt = CSng(EquationLabPptLoader.ELPptCallInt32("ELPptPendingInsertHeightPt100")) / 100!
    If widthPt < 4! Then widthPt = 72!
    If heightPt < 4! Then heightPt = 36!

    Dim slideWidth As Single
    Dim slideHeight As Single
    On Error Resume Next
    slideWidth = targetPres.PageSetup.SlideWidth
    slideHeight = targetPres.PageSetup.SlideHeight
    On Error GoTo Failed
    If slideWidth <= 0! And boundSlideWidthPt100 > 0 Then slideWidth = CSng(boundSlideWidthPt100) / 100!
    If slideHeight <= 0! And boundSlideHeightPt100 > 0 Then slideHeight = CSng(boundSlideHeightPt100) / 100!
    If slideWidth <= 0! Then slideWidth = 720!
    If slideHeight <= 0! Then slideHeight = 540!

    Dim leftPt As Single
    Dim topPt As Single
    leftPt = (slideWidth - widthPt) / 2!
    topPt = (slideHeight - heightPt) / 2!
    If leftPt < 12! Then leftPt = 12!
    If topPt < 12! Then topPt = 12!

    Dim shp As Shape
    Set shp = sld.Shapes.AddOLEObject( _
        Left:=leftPt, Top:=topPt, Width:=widthPt, Height:=heightPt, _
        ClassName:="Equation.DSMT4", DisplayAsIcon:=msoFalse)
    On Error Resume Next
    If targetPres.Windows.Count > 0 Then
        targetPres.Windows(1).View.GotoSlide sld.SlideIndex
    End If
    shp.Select
    On Error GoTo Failed

    Call EquationLabPptLoader.ELPptCallInt32Arg("ELPptFinishInsert", 1)
    finished = True
    Exit Sub
Failed:
    Dim errNum As Long
    errNum = Err.Number
    On Error Resume Next
    If fileNum <> 0 Then Close #fileNum
    If Not finished Then Call EquationLabPptLoader.ELPptCallInt32Arg("ELPptFinishInsert", failCode)
    On Error GoTo 0
    MsgBox ELPptErrorMessage(errNum), vbExclamation, "Equation Lab"
End Sub

Private Function RequireEditableSlide() As Slide
    If Application.Presentations.Count = 0 Or Application.Windows.Count = 0 Then
        Err.Raise vbObjectError + 7520, "Equation Lab", "Open a PowerPoint presentation first."
    End If
    If ActivePresentation.ReadOnly Then
        Err.Raise vbObjectError + 7521, "Equation Lab", "This presentation is read-only."
    End If
    Dim sld As Slide
    On Error Resume Next
    Set sld = ActiveWindow.View.Slide
    On Error GoTo 0
    If sld Is Nothing Then
        Err.Raise vbObjectError + 7522, "Equation Lab", "Select a slide in Normal view before inserting an equation."
    End If
    Set RequireEditableSlide = sld
End Function

Private Function RequireSelectedEquation() As Shape
    Dim sld As Slide
    Set sld = RequireEditableSlide()
    If ActiveWindow.Selection.Type <> ppSelectionShapes Then
        Err.Raise vbObjectError + 7523, "Equation Lab", "Select one MathType equation on the slide."
    End If
    If ActiveWindow.Selection.ShapeRange.Count <> 1 Then
        Err.Raise vbObjectError + 7523, "Equation Lab", "Select a single MathType equation on the slide."
    End If
    Dim shp As Shape
    Set shp = ActiveWindow.Selection.ShapeRange(1)
    If shp.Type <> msoEmbeddedOLEObject Then
        Err.Raise vbObjectError + 7523, "Equation Lab", "The selected shape is not an embedded equation."
    End If
    Dim progId As String
    On Error Resume Next
    progId = shp.OLEFormat.ProgID
    On Error GoTo 0
    If StrComp(progId, "Equation.DSMT4", vbTextCompare) <> 0 Then
        Err.Raise vbObjectError + 7523, "Equation Lab", "The selected OLE object is not a supported MathType equation."
    End If
    Set RequireSelectedEquation = shp
End Function

' UTF-16 code units keep the source cleanly importable in Mac PowerPoint VBE.
Private Function ELPptErrorMessage(ByVal number As Long) As String
    Select Case number
        Case vbObjectError + 7510
            ELPptErrorMessage = ELPptBilingual( _
                "The Equation Lab PowerPoint component is not ready.", _
                "0045 0071 0075 0061 0074 0069 006F 006E 0020 004C 0061 0062 0020 7684 0020 0050 006F 0077 0065 0072 0050 006F 0069 006E 0074 0020 7EC4 4EF6 5C1A 672A 5C31 7EEA 3002", number)
        Case vbObjectError + 7512
            ELPptErrorMessage = ELPptBilingual( _
                "Inserting new equations requires EquationLab.reg in Microsoft PowerPoint Registries. Double-clicking existing equations still works.", _
                "65B0 5EFA 516C 5F0F 9700 8981 5B89 88C5 0020 0045 0071 0075 0061 0074 0069 006F 006E 004C 0061 0062 002E 0072 0065 0067 0020 6CE8 518C 8868 6587 4EF6 3002 53CC 51FB 7F16 8F91 5DF2 6709 516C 5F0F 4ECD 53EF 6B63 5E38 4F7F 7528 3002", number)
        Case vbObjectError + 7513
            ELPptErrorMessage = ELPptBilingual( _
                "Finish or cancel the active Equation Lab edit before starting a new one.", _
                "8BF7 5148 5B8C 6210 6216 53D6 6D88 5F53 524D 7684 516C 5F0F 7F16 8F91 540E 518D 8BD5 3002", number)
        Case vbObjectError + 7520, vbObjectError + 7522
            ELPptErrorMessage = ELPptBilingual( _
                "Open a presentation and select a slide before continuing.", _
                "8BF7 5148 6253 5F00 6F14 793A 6587 7A3F 5E76 9009 4E2D 4E00 9875 5E7B 706F 7247 3002", number)
        Case vbObjectError + 7521
            ELPptErrorMessage = ELPptBilingual( _
                "This presentation is read-only.", _
                "6B64 6F14 793A 6587 7A3F 4E3A 53EA 8BFB 3002", number)
        Case vbObjectError + 7523
            ELPptErrorMessage = ELPptBilingual( _
                "Select one MathType equation on the slide to edit.", _
                "8BF7 5728 5E7B 706F 7247 4E0A 9009 4E2D 4E00 4E2A 0020 004D 0061 0074 0068 0054 0079 0070 0065 0020 516C 5F0F 540E 518D 7F16 8F91 3002", number)
        Case vbObjectError + 7524
            ELPptErrorMessage = ELPptBilingual( _
                "The target presentation was closed or is no longer available. Your equation draft was kept in Equation Lab.", _
                "76EE 6807 6F14 793A 6587 7A3F 5DF2 5173 95ED 6216 4E0D 53EF 7528 FF0C 516C 5F0F 8349 7A3F 5DF2 4FDD 7559 5728 0020 0045 0071 0075 0061 0074 0069 006F 006E 0020 004C 0061 0062 0020 4E2D 3002", number)
        Case vbObjectError + 7525
            ELPptErrorMessage = ELPptBilingual( _
                "The target slide was deleted or is no longer available. Your equation draft was kept in Equation Lab.", _
                "76EE 6807 5E7B 706F 7247 5DF2 5220 9664 6216 4E0D 53EF 7528 FF0C 516C 5F0F 8349 7A3F 5DF2 4FDD 7559 5728 0020 0045 0071 0075 0061 0074 0069 006F 006E 0020 004C 0061 0062 0020 4E2D 3002", number)
        Case Else
            ELPptErrorMessage = ELPptBilingual( _
                "Equation Lab could not complete this PowerPoint command.", _
                "0045 0071 0075 0061 0074 0069 006F 006E 0020 004C 0061 0062 0020 65E0 6CD5 5B8C 6210 6B64 0020 0050 006F 0077 0065 0072 0050 006F 0069 006E 0074 0020 547D 4EE4 3002", number)
    End Select
End Function

Private Function ELPptBilingual(ByVal english As String, ByVal chineseUnits As String, ByVal number As Long) As String
    Dim unit As Variant
    Dim chinese As String
    Dim code As String
    For Each unit In Split(chineseUnits, " ")
        chinese = chinese & ChrW$(CLng(VBA.Val("&H" & CStr(unit))))
    Next
    code = CStr(number)
    ELPptBilingual = english & vbCrLf & "Error code " & code & vbCrLf & vbCrLf & _
        chinese & vbCrLf & ChrW$(&H9519) & ChrW$(&H8BEF) & ChrW$(&H4EE3) & ChrW$(&H7801) & " " & code
End Function

Public Sub ELPptPublishWorkspace()
    On Error GoTo Done
    If Not EquationLabPptLoader.ELPptEnsureConnected() Then Exit Sub

    Dim dirPath As String
    dirPath = ELPptGroupContainerDir()
    If Len(dirPath) = 0 Then Exit Sub

    Dim activePres As Presentation
    On Error Resume Next
    Set activePres = ActivePresentation
    On Error GoTo Done

    Dim activeLine As String
    activeLine = "active="
    If Not activePres Is Nothing Then
        If Not ELPptIsAddInPresentation(activePres) Then
            activeLine = "active=" & ELPptEncodeAscii(ELPptPresentationIdentity(activePres)) & "|" & ELPptEncodeAscii(activePres.Name)
        End If
    End If

    Dim statePath As String
    statePath = dirPath & "/workspace-state.txt"
    Dim fileNum As Integer
    fileNum = FreeFile
    Open statePath For Output As #fileNum
    Print #fileNum, activeLine

    Dim pres As Presentation
    Dim roFlag As String
    For Each pres In Application.Presentations
        If Not ELPptIsAddInPresentation(pres) Then
            If pres.ReadOnly Then roFlag = "1" Else roFlag = "0"
            Print #fileNum, "pres=" & ELPptEncodeAscii(ELPptPresentationIdentity(pres)) & "|" & _
                ELPptEncodeAscii(pres.Name) & "|" & roFlag & "|" & CStr(pres.Slides.Count)
        End If
    Next pres
    Close #fileNum
    fileNum = 0

    Call EquationLabPptLoader.ELPptCallInt32("ELPptNotifyWorkspacePublished")
Done:
    On Error Resume Next
    If fileNum <> 0 Then Close #fileNum
    On Error GoTo 0
End Sub

Public Sub ELPptRunWorkspaceCommand()
    Const EL_PP_SAVE_AS_OPENXML As Long = 24
    Dim finished As Boolean
    Dim activationArmed As Boolean
    Dim fileNum As Integer
    On Error GoTo Failed
    If Not EquationLabPptLoader.ELPptEnsureConnected() Then Exit Sub
    If EquationLabPptLoader.ELPptCallInt32("ELPptAckWorkspaceCommand") = 0 Then Exit Sub

    Dim cmdPath As String
    cmdPath = ELPptGroupContainerDir() & "/workspace-cmd.txt"
    Dim requestId As String
    Dim kind As String
    Dim identity As String
    Dim snapshotPath As String
    Dim slideId As Long
    Dim slideIndex As Long
    Dim shapeId As Long
    Dim shapeName As String
    Dim lineText As String
    Dim eqPos As Long
    Dim key As String
    Dim fieldValue As String

    fileNum = FreeFile
    Open cmdPath For Input As #fileNum
    Do While Not EOF(fileNum)
        Line Input #fileNum, lineText
        eqPos = InStr(1, lineText, "=", vbBinaryCompare)
        If eqPos > 1 Then
            key = Left$(lineText, eqPos - 1)
            fieldValue = Mid$(lineText, eqPos + 1)
            Select Case key
                Case "requestId": requestId = fieldValue
                Case "kind": kind = fieldValue
                Case "identity": identity = ELPptDecodeAscii(fieldValue)
                Case "snapshotPath": snapshotPath = ELPptDecodeAscii(fieldValue)
                Case "slideId": slideId = CLng(VBA.Val(fieldValue))
                Case "slideIndex": slideIndex = CLng(VBA.Val(fieldValue))
                Case "shapeId": shapeId = CLng(VBA.Val(fieldValue))
                Case "shapeName": shapeName = ELPptDecodeAscii(fieldValue)
            End Select
        End If
    Loop
    Close #fileNum
    fileNum = 0

    Dim targetPres As Presentation
    Set targetPres = ELPptFindPresentation(identity)
    If targetPres Is Nothing Then Err.Raise vbObjectError + 7530, "Equation Lab", "Presentation not found."

    If kind = "capture-presentation" Then
        If Len(snapshotPath) = 0 Then Err.Raise vbObjectError + 7531, "Equation Lab", "Missing snapshot path."
        targetPres.SaveCopyAs snapshotPath, EL_PP_SAVE_AS_OPENXML
        Call EquationLabPptLoader.ELPptCallInt32Arg("ELPptFinishWorkspaceCommand", 1)
        finished = True
        Exit Sub
    ElseIf kind = "activate-equation" Then
        Dim sld As Slide
        Dim isFuzzy As Boolean
        isFuzzy = False
        If slideId > 0 Then
            Set sld = ELPptFindSlideById(targetPres, slideId)
        End If
        If sld Is Nothing Then
            If slideIndex < 1 Or slideIndex > targetPres.Slides.Count Then
                Err.Raise vbObjectError + 7532, "Equation Lab", "Slide not found."
            End If
            Set sld = targetPres.Slides(slideIndex)
            If slideId > 0 Then isFuzzy = True
        End If
        Dim shp As Shape
        If shapeId > 0 Then
            Set shp = ELPptFindShapeInCollection(sld.Shapes, shapeId, "", True)
        End If
        If shp Is Nothing And Len(shapeName) > 0 Then
            Set shp = ELPptFindShapeInCollection(sld.Shapes, 0, shapeName, False)
            If Not shp Is Nothing Then isFuzzy = True
        End If
        If shp Is Nothing Then Err.Raise vbObjectError + 7533, "Equation Lab", "Equation shape not found."
        If Not ELPptIsEquationShape(shp) Then Err.Raise vbObjectError + 7533, "Equation Lab", "Shape is not a MathType equation."

        Dim actCtxPath As String
        Dim fuzzyFlag As String
        If isFuzzy Then fuzzyFlag = "1" Else fuzzyFlag = "0"
        actCtxPath = ELPptGroupContainerDir() & "/activation-context.txt"
        fileNum = FreeFile
        Open actCtxPath For Output As #fileNum
        Print #fileNum, "requestId=" & ELPptEncodeAscii(requestId)
        Print #fileNum, "identity=" & ELPptEncodeAscii(ELPptPresentationIdentity(targetPres))
        Print #fileNum, "instanceToken=" & ELPptEncodeAscii(ELPptInstanceToken(targetPres))
        Print #fileNum, "name=" & ELPptEncodeAscii(targetPres.Name)
        Print #fileNum, "slideId=" & CStr(sld.SlideID)
        Print #fileNum, "slideIndex=" & CStr(sld.SlideIndex)
        Print #fileNum, "shapeId=" & CStr(shp.Id)
        Print #fileNum, "fuzzy=" & fuzzyFlag
        Close #fileNum
        fileNum = 0

        On Error Resume Next
        If targetPres.Windows.Count > 0 Then targetPres.Windows(1).Activate
        ActiveWindow.View.GotoSlide sld.SlideIndex
        shp.Select
        On Error GoTo Failed

        If EquationLabPptLoader.ELPptCallInt32("ELPptBeginActivation") = 0 Then
            Err.Raise vbObjectError + 7534, "Equation Lab", "Could not begin verified equation activation."
        End If
        activationArmed = True
        shp.OLEFormat.Activate
        Call EquationLabPptLoader.ELPptCallInt32("ELPptEndActivation")
        activationArmed = False
        Call EquationLabPptLoader.ELPptCallInt32Arg("ELPptFinishWorkspaceCommand", 1)
        finished = True
        Exit Sub
    End If

Failed:
    On Error Resume Next
    If fileNum <> 0 Then Close #fileNum
    If activationArmed Then Call EquationLabPptLoader.ELPptCallInt32("ELPptEndActivation")
    If Not finished Then Call EquationLabPptLoader.ELPptCallInt32Arg("ELPptFinishWorkspaceCommand", 0)
    On Error GoTo 0
End Sub

Private Function ELPptGroupContainerDir() As String
    Dim home As String
    Dim markerPos As Long
    home = Environ("HOME")
    markerPos = InStr(1, home, "/Library/Containers/", vbTextCompare)
    If markerPos > 1 Then home = Left$(home, markerPos - 1)
    If Len(home) = 0 Then Exit Function
    ELPptGroupContainerDir = home & "/Library/Group Containers/UBF8T346G9.Office/EquationLabPpt"
End Function

Private Function ELPptIsAddInPresentation(ByVal pres As Presentation) As Boolean
    Dim lowerName As String
    lowerName = LCase$(pres.Name)
    ELPptIsAddInPresentation = (Right$(lowerName, 5) = ".ppam" Or Right$(lowerName, 4) = ".ppa")
End Function

Private Function ELPptPresentationIdentity(ByVal pres As Presentation) As String
    Dim fullPath As String
    On Error Resume Next
    If Len(pres.Path) > 0 Then fullPath = pres.FullName
    On Error GoTo 0
    If Len(fullPath) > 0 Then
        ELPptPresentationIdentity = "ppt:" & fullPath
    Else
        ELPptPresentationIdentity = "ppt:unsaved:" & pres.Name
    End If
End Function

Private Function ELPptIsPresentationOpen(ByVal candidate As Presentation) As Boolean
    If candidate Is Nothing Then Exit Function
    Dim openPres As Presentation
    For Each openPres In Application.Presentations
        If openPres Is candidate Then
            ELPptIsPresentationOpen = True
            Exit Function
        End If
    Next openPres
End Function

Private Function ELPptInstanceToken(ByVal pres As Presentation) As String
    If pres Is Nothing Then Exit Function
    If mTrackedPresentations Is Nothing Then Set mTrackedPresentations = New Collection
    If mTrackedTokens Is Nothing Then Set mTrackedTokens = New Collection
    Dim idx As Long
    Dim tracked As Presentation
    For idx = mTrackedPresentations.Count To 1 Step -1
        Set tracked = Nothing
        On Error Resume Next
        Set tracked = mTrackedPresentations(idx)
        On Error GoTo 0
        If Not ELPptIsPresentationOpen(tracked) Then
            mTrackedPresentations.Remove idx
            mTrackedTokens.Remove idx
        End If
    Next idx
    For idx = 1 To mTrackedPresentations.Count
        If mTrackedPresentations(idx) Is pres Then
            ELPptInstanceToken = CStr(mTrackedTokens(idx))
            Exit Function
        End If
    Next idx
    mInstanceSeq = mInstanceSeq + 1
    Dim token As String
    token = "inst-" & CStr(mInstanceSeq) & "-" & CStr(CLng(Timer * 100!))
    mTrackedPresentations.Add pres
    mTrackedTokens.Add token
    ELPptInstanceToken = token
End Function

Private Function ELPptFindPresentation(ByVal identity As String) As Presentation
    Dim pres As Presentation
    For Each pres In Application.Presentations
        If Not ELPptIsAddInPresentation(pres) Then
            If ELPptPresentationIdentity(pres) = identity Then
                Set ELPptFindPresentation = pres
                Exit Function
            End If
        End If
    Next pres
End Function

Private Function ELPptFindPresentationInstance(ByVal identity As String, ByVal instanceToken As String) As Presentation
    If Len(identity) = 0 Or Len(instanceToken) = 0 Then Exit Function
    Dim pres As Presentation
    For Each pres In Application.Presentations
        If Not ELPptIsAddInPresentation(pres) Then
            If ELPptPresentationIdentity(pres) = identity Then
                If ELPptInstanceToken(pres) = instanceToken Then
                    Set ELPptFindPresentationInstance = pres
                    Exit Function
                End If
            End If
        End If
    Next pres
End Function

Private Function ELPptFindSlideById(ByVal pres As Presentation, ByVal targetSlideId As Long) As Slide
    If pres Is Nothing Or targetSlideId <= 0 Then Exit Function
    Dim found As Slide
    On Error Resume Next
    Set found = pres.Slides.FindBySlideID(targetSlideId)
    On Error GoTo 0
    If Not found Is Nothing Then
        Set ELPptFindSlideById = found
        Exit Function
    End If
    Dim candidate As Slide
    For Each candidate In pres.Slides
        If candidate.SlideID = targetSlideId Then
            Set ELPptFindSlideById = candidate
            Exit Function
        End If
    Next candidate
End Function

Private Function ELPptIsEquationShape(ByVal shp As Shape) As Boolean
    If shp Is Nothing Then Exit Function
    If shp.Type <> msoEmbeddedOLEObject Then Exit Function
    Dim progId As String
    On Error Resume Next
    progId = shp.OLEFormat.ProgID
    On Error GoTo 0
    ELPptIsEquationShape = (StrComp(progId, "Equation.DSMT4", vbTextCompare) = 0 Or StrComp(progId, "Equation.3", vbTextCompare) = 0)
End Function

Private Function ELPptFindShapeInCollection(ByVal shapesCol As Object, ByVal targetId As Long, ByVal targetName As String, ByVal byId As Boolean) As Shape
    Dim candidate As Shape
    Dim nested As Shape
    For Each candidate In shapesCol
        If byId Then
            If candidate.Id = targetId Then
                Set ELPptFindShapeInCollection = candidate
                Exit Function
            End If
        Else
            If candidate.Name = targetName Then
                Set ELPptFindShapeInCollection = candidate
                Exit Function
            End If
        End If
        If candidate.Type = msoGroup Then
            Set nested = ELPptFindShapeInCollection(candidate.GroupItems, targetId, targetName, byId)
            If Not nested Is Nothing Then
                Set ELPptFindShapeInCollection = nested
                Exit Function
            End If
        End If
    Next candidate
End Function

Private Function ELPptEncodeAscii(ByVal value As String) As String
    Dim i As Long
    Dim code As Long
    Dim hexCode As String
    Dim outText As String
    For i = 1 To Len(value)
        code = AscW(Mid$(value, i, 1)) And &HFFFF&
        If code >= 32 And code <= 126 And code <> 92 And code <> 124 Then
            outText = outText & Chr$(code)
        Else
            hexCode = Hex$(code)
            If Len(hexCode) < 4 Then hexCode = String$(4 - Len(hexCode), "0") & hexCode
            outText = outText & "\u" & LCase$(hexCode)
        End If
    Next i
    ELPptEncodeAscii = outText
End Function

Private Function ELPptDecodeAscii(ByVal value As String) As String
    Dim i As Long
    Dim n As Long
    Dim outText As String
    Dim hexPart As String
    n = Len(value)
    i = 1
    Do While i <= n
        If Mid$(value, i, 2) = "\u" And i + 5 <= n Then
            hexPart = Mid$(value, i + 2, 4)
            outText = outText & ChrW$(CLng(VBA.Val("&H" & hexPart)))
            i = i + 6
        Else
            outText = outText & Mid$(value, i, 1)
            i = i + 1
        End If
    Loop
    ELPptDecodeAscii = outText
End Function
