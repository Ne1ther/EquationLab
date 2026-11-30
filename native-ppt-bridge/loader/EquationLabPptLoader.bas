Attribute VB_Name = "EquationLabPptLoader"
Option Explicit

' Dynamic arm64 native bridge loader for PowerPoint for Mac.
' All Declare Lib paths are macOS system libraries; the EquationLabPptBridge
' bundle is resolved relative to this add-in's actual directory (no hardcoded user paths).
#If Mac And VBA7 Then
Private Declare PtrSafe Function ELPptDlopen Lib "/usr/lib/libSystem.B.dylib" Alias "dlopen" (ByRef pathname As Byte, ByVal mode As Long) As LongPtr
Private Declare PtrSafe Function ELPptDlsym Lib "/usr/lib/libSystem.B.dylib" Alias "dlsym" (ByVal handle As LongPtr, ByRef name As Byte) As LongPtr
Private Declare PtrSafe Function ELPptAccess Lib "/usr/lib/libSystem.B.dylib" Alias "access" (ByRef pathname As Byte, ByVal mode As Long) As Long
Private Declare PtrSafe Function ELPptCalloc Lib "/usr/lib/libSystem.B.dylib" Alias "calloc" (ByVal count As LongPtr, ByVal size As LongPtr) As LongPtr
Private Declare PtrSafe Sub ELPptFree Lib "/usr/lib/libSystem.B.dylib" Alias "free" (ByVal pointer As LongPtr)
Private Declare PtrSafe Function ELPptCopyLong Lib "/usr/lib/libSystem.B.dylib" Alias "memcpy" (ByRef destination As Long, ByVal source As LongPtr, ByVal count As LongPtr) As LongPtr
Private Declare PtrSafe Function ELPptFfiPrep Lib "/usr/lib/libffi.dylib" Alias "ffi_prep_cif" (ByVal cif As LongPtr, ByVal abi As Long, ByVal nargs As Long, ByVal returnType As LongPtr, ByVal argTypes As LongPtr) As Long
Private Declare PtrSafe Sub ELPptFfiCall Lib "/usr/lib/libffi.dylib" Alias "ffi_call" (ByVal cif As LongPtr, ByVal functionPointer As LongPtr, ByVal result As LongPtr, ByVal arguments As LongPtr)
Private mNativeHandle As LongPtr
Private mFfiHandle As LongPtr
Private mInt32Type As LongPtr
#End If

Private mAttempted As Boolean
Private mConnected As Boolean
Private mRegistrationState As Long
Private mNativeResult As Long
Private mReceiptResult As Long
Private mBindingError As Long
Private mPhase As String

Public Sub ELPptConnectAtStartup()
    If mAttempted Then Exit Sub
    mAttempted = True
    ConnectPptBridge True
End Sub

Public Function ELPptEnsureConnected() As Boolean
    If Not mConnected Then ConnectPptBridge False
    ELPptEnsureConnected = mConnected
End Function

Public Function ELPptRegistrationStateValue() As Long
    If Not mConnected Then ConnectPptBridge False
    ELPptRegistrationStateValue = mRegistrationState
End Function

Private Function ResolveAddInDirectory() As String
    Dim item As AddIn
    Dim nameLower As String
    Dim dirPath As String
    On Error Resume Next
    For Each item In Application.AddIns
        nameLower = LCase$(item.Name)
        If nameLower = "equationlabpowerpoint" Or nameLower = "equationlabpowerpoint.ppam" Then
            dirPath = item.Path
            If Len(dirPath) > 0 Then Exit For
        End If
    Next item
    On Error GoTo 0
    If Len(dirPath) = 0 Then
        Dim home As String
        Dim markerPos As Long
        home = Environ("HOME")
        ' Sandboxed PowerPoint returns /Users/<user>/Library/Containers/com.microsoft.Powerpoint/Data.
        markerPos = InStr(1, home, "/Library/Containers/", vbTextCompare)
        If markerPos > 1 Then home = Left$(home, markerPos - 1)
        If Len(home) > 0 Then
            Dim baseDir As String
            Dim suffixes As Variant
            Dim suffix As Variant
            Dim candidate As String
            Dim probeBytes() As Byte
            baseDir = home & "/Library/Group Containers/UBF8T346G9.Office/"
            suffixes = Array( _
                "User Content.localized/Startup.localized/PowerPoint", _
                "User Content.localized/Startup/PowerPoint", _
                "User Content/Startup.localized/PowerPoint", _
                "User Content/Startup/PowerPoint")
            dirPath = baseDir & CStr(suffixes(0))
#If Mac And VBA7 Then
            For Each suffix In suffixes
                candidate = baseDir & CStr(suffix)
                EncodeUtf8Z candidate & "/EquationLabPptBridge.bundle/Contents/MacOS/EquationLabPptBridge", probeBytes
                If ELPptAccess(probeBytes(0), 0) = 0 Then
                    dirPath = candidate
                    Exit For
                End If
            Next suffix
#End If
        End If
    End If
    Do While Len(dirPath) > 1 And Right$(dirPath, 1) = "/"
        dirPath = Left$(dirPath, Len(dirPath) - 1)
    Loop
    ResolveAddInDirectory = dirPath
End Function

Private Sub ConnectPptBridge(Optional ByVal fromAutoOpen As Boolean = False)
    On Error GoTo Failed
    mConnected = False
    mRegistrationState = 0
    mBindingError = 0
    mReceiptResult = -1001
#If Mac And VBA7 Then
    Dim addInDir As String
    Dim libraryPath As String
    Dim bytes() As Byte
    Dim receiptName As String
    Dim receiptFn As LongPtr

    mPhase = "addin-path"
    addInDir = ResolveAddInDirectory()
    If Len(addInDir) < 2 Or Left$(addInDir, 1) <> "/" Then
        Err.Raise vbObjectError + 7501, "Equation Lab", "PowerPoint add-in folder must be an absolute POSIX path."
    End If
    libraryPath = addInDir & "/EquationLabPptBridge.bundle/Contents/MacOS/EquationLabPptBridge"

    mPhase = "load-libffi"
    If mFfiHandle = 0 Then
        EncodeUtf8Z "/usr/lib/libffi.dylib", bytes
        mFfiHandle = ELPptDlopen(bytes(0), 6)
        If mFfiHandle = 0 Then Err.Raise vbObjectError + 7502, "Equation Lab", "System libffi could not load."
        mInt32Type = FindSymbol(mFfiHandle, "ffi_type_sint32")
        If mInt32Type = 0 Then Err.Raise vbObjectError + 7503, "Equation Lab", "System int32 ffi type is unavailable."
    End If

    mPhase = "load-bridge"
    If mNativeHandle = 0 Then
        EncodeUtf8Z libraryPath, bytes
        mNativeHandle = ELPptDlopen(bytes(0), 6)
        If mNativeHandle = 0 Then Err.Raise vbObjectError + 7504, "Equation Lab", "Equation Lab PowerPoint native bridge could not load."
    End If

    mPhase = "initialize"
    mRegistrationState = CallOwnInt32("ELPptRegistrationState")
    If mRegistrationState > 0 Then
        mNativeResult = 0
        mConnected = True
    Else
        mNativeResult = CallOwnInt32("ELPptInitialize")
        mRegistrationState = CallOwnInt32("ELPptRegistrationState")
        mConnected = (mNativeResult = 0 And mRegistrationState > 0)
    End If

    If mConnected Then
        mPhase = "receipt"
        If fromAutoOpen Then
            receiptName = "ELPptWriteStartupReceipt"
        Else
            receiptName = "ELPptWriteConnectionReceipt"
        End If
        receiptFn = FindSymbol(mNativeHandle, receiptName)
        If receiptFn <> 0 Then mReceiptResult = InvokeInt32(receiptFn, False, 0)
        mPhase = "registered"
    End If
#Else
    mNativeResult = -1
    mPhase = "unsupported-host"
#End If
    Debug.Print "Equation Lab PPT phase="; mPhase; "; native="; mNativeResult; "; regState="; mRegistrationState; "; receipt="; mReceiptResult
    Exit Sub
Failed:
    mBindingError = Err.Number
    mConnected = False
    Debug.Print "Equation Lab PPT phase="; mPhase; "; binding="; mBindingError
End Sub

Public Function ELPptCallInt32(ByVal name As String) As Long
    If Not ELPptEnsureConnected() Then Err.Raise vbObjectError + 7510, "Equation Lab", "PowerPoint native component is not connected."
#If Mac And VBA7 Then
    ELPptCallInt32 = CallOwnInt32(name)
#Else
    ELPptCallInt32 = -1
#End If
End Function

Public Function ELPptCallInt32Arg(ByVal name As String, ByVal arg As Long) As Long
    If Not ELPptEnsureConnected() Then Err.Raise vbObjectError + 7510, "Equation Lab", "PowerPoint native component is not connected."
#If Mac And VBA7 Then
    Dim pointer As LongPtr
    pointer = FindSymbol(mNativeHandle, name)
    If pointer = 0 Then Err.Raise vbObjectError + 7505, "Equation Lab", "Required PowerPoint native entry point is unavailable."
    ELPptCallInt32Arg = InvokeInt32(pointer, True, arg)
#Else
    ELPptCallInt32Arg = -1
#End If
End Function

Public Sub ELPptShowStatus()
    MsgBox "Connected: " & CStr(mConnected) & vbCrLf & _
        "Registration state: " & CStr(mRegistrationState) & vbCrLf & _
        "Phase: " & mPhase & vbCrLf & _
        "Native result: " & CStr(mNativeResult) & vbCrLf & _
        "Receipt result: " & CStr(mReceiptResult) & vbCrLf & _
        "VBA binding error: " & CStr(mBindingError), _
        IIf(mConnected, vbInformation, vbExclamation), "Equation Lab"
End Sub

#If Mac And VBA7 Then
Private Function FindSymbol(ByVal handle As LongPtr, ByVal name As String) As LongPtr
    Dim bytes() As Byte
    EncodeUtf8Z name, bytes
    FindSymbol = ELPptDlsym(handle, bytes(0))
End Function

Private Function CallOwnInt32(ByVal name As String) As Long
    Dim pointer As LongPtr
    pointer = FindSymbol(mNativeHandle, name)
    If pointer = 0 Then Err.Raise vbObjectError + 7505, "Equation Lab", "Required PowerPoint native entry point is unavailable."
    CallOwnInt32 = InvokeInt32(pointer, False, 0)
End Function

Private Function InvokeInt32(ByVal pointer As LongPtr, ByVal hasArg As Boolean, ByVal argValue As Long) As Long
    On Error GoTo Failed
    Dim cif As LongPtr
    Dim result As LongPtr
    Dim ignored As LongPtr
    Dim value As Long
    Dim status As Long
    Dim argTypes(0 To 0) As LongPtr
    Dim argPtrs(0 To 0) As LongPtr
    Dim argCount As Long
    Dim argTypesPtr As LongPtr
    Dim argPtrsPtr As LongPtr
    Dim number As Long

    If pointer = 0 Then Err.Raise vbObjectError + 7505, "Equation Lab", "Cannot call missing native entry point."
    cif = ELPptCalloc(1, 256)
    result = ELPptCalloc(1, 8)
    If cif = 0 Or result = 0 Then Err.Raise vbObjectError + 7506, "Equation Lab", "Native call allocation failed."

    If hasArg Then
        argCount = 1
        argTypes(0) = mInt32Type
        argPtrs(0) = VarPtr(argValue)
        argTypesPtr = VarPtr(argTypes(0))
        argPtrsPtr = VarPtr(argPtrs(0))
    End If

    status = ELPptFfiPrep(cif, 1, argCount, mInt32Type, argTypesPtr)
    If status <> 0 Then Err.Raise vbObjectError + 7507, "Equation Lab", "Unsupported native libffi ABI."
    ELPptFfiCall cif, pointer, result, argPtrsPtr
    ignored = ELPptCopyLong(value, result, 4)
    InvokeInt32 = value
    ELPptFree result
    ELPptFree cif
    Exit Function
Failed:
    number = Err.Number
    If result <> 0 Then ELPptFree result
    If cif <> 0 Then ELPptFree cif
    Err.Raise number, "Equation Lab", "Could not call the PowerPoint native component (" & CStr(number) & ")."
End Function

Private Sub EncodeUtf8Z(ByVal value As String, ByRef bytes() As Byte)
    Dim i As Long
    Dim used As Long
    Dim code As Long
    Dim following As Long
    ReDim bytes(0 To Len(value) * 3)
    i = 1
    Do While i <= Len(value)
        code = AscW(Mid$(value, i, 1)) And &HFFFF&
        If code = 0 Then Err.Raise vbObjectError + 7508, "Equation Lab", "Native string contains NUL."
        If code >= &HD800& And code <= &HDBFF& Then
            If i = Len(value) Then Err.Raise vbObjectError + 7508, "Equation Lab", "Invalid UTF-16 path."
            following = AscW(Mid$(value, i + 1, 1)) And &HFFFF&
            If following < &HDC00& Or following > &HDFFF& Then Err.Raise vbObjectError + 7508, "Equation Lab", "Invalid UTF-16 path."
            code = &H10000 + (code - &HD800&) * 1024 + following - &HDC00&
            i = i + 1
        ElseIf code >= &HDC00& And code <= &HDFFF& Then
            Err.Raise vbObjectError + 7508, "Equation Lab", "Invalid UTF-16 path."
        End If
        If code < &H80& Then
            bytes(used) = CByte(code): used = used + 1
        ElseIf code < &H800& Then
            bytes(used) = CByte(&HC0& Or (code \ 64)): bytes(used + 1) = CByte(&H80& Or (code And 63)): used = used + 2
        ElseIf code < &H10000 Then
            bytes(used) = CByte(&HE0& Or (code \ 4096)): bytes(used + 1) = CByte(&H80& Or ((code \ 64) And 63)): bytes(used + 2) = CByte(&H80& Or (code And 63)): used = used + 3
        Else
            bytes(used) = CByte(&HF0& Or (code \ 262144)): bytes(used + 1) = CByte(&H80& Or ((code \ 4096) And 63)): bytes(used + 2) = CByte(&H80& Or ((code \ 64) And 63)): bytes(used + 3) = CByte(&H80& Or (code And 63)): used = used + 4
        End If
        i = i + 1
    Loop
    bytes(used) = 0
    ReDim Preserve bytes(0 To used)
End Sub
#End If
