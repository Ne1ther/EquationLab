Attribute VB_Name = "EquationLabPptRibbon"
Option Explicit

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
    On Error GoTo Failed
    Dim slide As Slide
    Set slide = RequireEditableSlide()
    If Not EquationLabPptLoader.ELPptEnsureConnected() Then
        Err.Raise vbObjectError + 7510, "Equation Lab", "Equation Lab PowerPoint component is not ready."
    End If
    If EquationLabPptLoader.ELPptRegistrationStateValue() <> 1 Then
        Err.Raise vbObjectError + 7512, "Equation Lab", "Equation.DSMT4 registry file is not installed."
    End If
    If EquationLabPptLoader.ELPptCallInt32("ELPptTransportActive") <> 0 Then
        Err.Raise vbObjectError + 7513, "Equation Lab", "Finish or cancel the active Equation Lab edit first."
    End If
    Dim hr As Long
    hr = EquationLabPptLoader.ELPptCallInt32("ELPptStartInsert")
    If hr <> 0 Then
        Err.Raise vbObjectError + 7514, "Equation Lab", "Could not start the Equation Lab insertion session (" & CStr(hr) & ")."
    End If
    Exit Sub
Failed:
    MsgBox ELPptErrorMessage(Err.Number), vbExclamation, "Equation Lab"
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
    On Error GoTo Failed
    If Not EquationLabPptLoader.ELPptEnsureConnected() Then Exit Sub
    acked = EquationLabPptLoader.ELPptCallInt32("ELPptAcknowledgePump")
    If EquationLabPptLoader.ELPptCallInt32("ELPptHasPendingInsert") = 0 Then Exit Sub

    Dim sld As Slide
    Set sld = RequireEditableSlide()

    Dim widthPt As Single
    Dim heightPt As Single
    widthPt = CSng(EquationLabPptLoader.ELPptCallInt32("ELPptPendingInsertWidthPt100")) / 100!
    heightPt = CSng(EquationLabPptLoader.ELPptCallInt32("ELPptPendingInsertHeightPt100")) / 100!
    If widthPt < 4! Then widthPt = 72!
    If heightPt < 4! Then heightPt = 36!

    Dim slideWidth As Single
    Dim slideHeight As Single
    slideWidth = ActivePresentation.PageSetup.SlideWidth
    slideHeight = ActivePresentation.PageSetup.SlideHeight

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
    shp.Select
    On Error GoTo Failed

    Call EquationLabPptLoader.ELPptCallInt32Arg("ELPptFinishInsert", 1)
    finished = True
    Exit Sub
Failed:
    Dim errNum As Long
    errNum = Err.Number
    On Error Resume Next
    If Not finished Then Call EquationLabPptLoader.ELPptCallInt32Arg("ELPptFinishInsert", 0)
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
        chinese = chinese & ChrW$(Val("&H" & CStr(unit)))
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
    Dim fileNum As Integer
    On Error GoTo Failed
    If Not EquationLabPptLoader.ELPptEnsureConnected() Then Exit Sub
    If EquationLabPptLoader.ELPptCallInt32("ELPptAckWorkspaceCommand") = 0 Then Exit Sub

    Dim cmdPath As String
    cmdPath = ELPptGroupContainerDir() & "/workspace-cmd.txt"
    Dim kind As String
    Dim identity As String
    Dim snapshotPath As String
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
                Case "kind": kind = fieldValue
                Case "identity": identity = ELPptDecodeAscii(fieldValue)
                Case "snapshotPath": snapshotPath = ELPptDecodeAscii(fieldValue)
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
        If slideIndex < 1 Or slideIndex > targetPres.Slides.Count Then
            Err.Raise vbObjectError + 7532, "Equation Lab", "Slide index out of range."
        End If
        Dim sld As Slide
        Set sld = targetPres.Slides(slideIndex)
        Dim shp As Shape
        Dim candidate As Shape
        If shapeId > 0 Then
            For Each candidate In sld.Shapes
                If candidate.Id = shapeId Then
                    Set shp = candidate
                    Exit For
                End If
            Next candidate
        End If
        If shp Is Nothing And Len(shapeName) > 0 Then
            For Each candidate In sld.Shapes
                If candidate.Name = shapeName Then
                    Set shp = candidate
                    Exit For
                End If
            Next candidate
        End If
        If shp Is Nothing Then Err.Raise vbObjectError + 7533, "Equation Lab", "Equation shape not found."
        On Error Resume Next
        If targetPres.Windows.Count > 0 Then targetPres.Windows(1).Activate
        ActiveWindow.View.GotoSlide slideIndex
        shp.Select
        On Error GoTo Failed
        shp.OLEFormat.Activate
        Call EquationLabPptLoader.ELPptCallInt32Arg("ELPptFinishWorkspaceCommand", 1)
        finished = True
        Exit Sub
    End If

Failed:
    On Error Resume Next
    If fileNum <> 0 Then Close #fileNum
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
            outText = outText & ChrW$(Val("&H" & hexPart))
            i = i + 6
        Else
            outText = outText & Mid$(value, i, 1)
            i = i + 1
        End If
    Loop
    ELPptDecodeAscii = outText
End Function
