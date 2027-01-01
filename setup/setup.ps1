# Portable Image Studio - Windows setup. Works in Windows PowerShell 5.1 without admin rights.
# Installs Node.js and the image engine into runtime\windows\ (see docs\CONTRACT.md).
# -Check only tests whether setup is current: exit code 0 = current, 10 = setup must run.
# -Page also shows the progress in the browser, as soon as Node.js is installed.
param([switch]$Check, [switch]$Page)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$rootDir   = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$runDir    = [IO.Path]::Combine($rootDir, 'runtime', 'windows')
$nodeDir   = Join-Path $runDir 'node'
$engineDir = Join-Path $runDir 'engine'
$tmpDir    = Join-Path $runDir 'tmp'
$setupFile = Join-Path $runDir 'setup.json'

$script:offline = $false
$script:askedForRuntime = $false

$script:pageProcess = $null
$stepsFile = Join-Path $tmpDir 'steps'

# --- Setup page in the browser -----------------------------------------------

function Test-Page { return ($null -ne $script:pageProcess -and -not $script:pageProcess.HasExited) }

# Tells the page about a step. docs\CONTRACT.md lists them.
function Send-Step {
    if ($null -eq $script:pageProcess) { return }
    $line = (@($args | ForEach-Object { ([string]$_) -replace '\s+', ' ' }) -join "`t") + "`n"
    try { [IO.File]::AppendAllText($stepsFile, $line) } catch { }
}

function Start-Page {
    if (-not $Page -or $null -ne $script:pageProcess) { return }
    try {
        [IO.File]::WriteAllText($stepsFile, '')
        $info = New-Object Diagnostics.ProcessStartInfo
        $info.FileName = Join-Path $nodeDir 'node.exe'
        $info.Arguments = '"{0}" "{1}" {2}' -f [IO.Path]::Combine($rootDir, 'app', 'server', 'setup.mjs'), $stepsFile, $PID
        $info.WorkingDirectory = $rootDir
        $info.UseShellExecute = $false
        $info.EnvironmentVariables['PIS_OS'] = 'windows'
        $script:pageProcess = [Diagnostics.Process]::Start($info)
    } catch { }
}

# The page ends by itself after this, and the app takes over its address.
function Stop-Page {
    if ($null -eq $script:pageProcess) { return }
    Send-Step 'end'
    try { if (-not $script:pageProcess.WaitForExit(5000)) { $script:pageProcess.Kill() } } catch { }
    $script:pageProcess = $null
}

# Waits for a button on the page. Empty when nobody has the page open.
function Wait-Answer {
    $file = "$stepsFile.answer"
    while (Test-Page) {
        if ([IO.File]::Exists($file)) {
            try {
                $answer = [IO.File]::ReadAllText($file).Trim()
                if ($answer) { [IO.File]::Delete($file); return $answer }
            } catch { }
        }
        Start-Sleep -Milliseconds 300
    }
    return ''
}

# The page shows the steps, so this window only repeats problems.
function Write-Info { param([string]$Text) if (-not (Test-Page)) { Write-Host "  $Text" } }
function Write-Warn { param([string]$Text) Write-Host "  $Text" -ForegroundColor Yellow }

function Read-Json {
    param([string]$Path)
    return ([IO.File]::ReadAllText($Path) | ConvertFrom-Json)
}

function Get-EngineExe { param([string]$Id) return [IO.Path]::Combine($engineDir, $Id, 'sd-server.exe') }

function Get-EngineVersion {
    param([string]$Id)
    $file = [IO.Path]::Combine($engineDir, $Id, '.version')
    if (-not [IO.File]::Exists($file) -or -not [IO.File]::Exists((Get-EngineExe $Id))) { return '' }
    return [IO.File]::ReadAllText($file).Trim()
}

# --- Graphics card -----------------------------------------------------------

# Returns nvidia, other or none, or an empty string when Windows does not answer.
function Get-GpuVendor {
    try {
        $searcher = New-Object System.Management.ManagementObjectSearcher 'SELECT Name, PNPDeviceID, ConfigManagerErrorCode FROM Win32_VideoController'
        $searcher.Options.Timeout = [TimeSpan]::FromSeconds(5)
        $found = 'none'
        foreach ($card in $searcher.Get()) {
            $name = [string]$card['Name']
            $id   = [string]$card['PNPDeviceID']
            if ([int]$card['ConfigManagerErrorCode'] -ne 0) { continue }
            if ($name -match 'Microsoft (Basic|Remote|Hyper-V)|Virtual|Remote Display|Mirage') { continue }
            # Emulated cards (Hyper-V, VMware, VirtualBox, QEMU, Red Hat, Xen, Parallels, Cirrus) and server consoles
            if ($id -match 'VEN_(1414|15AD|80EE|1234|1AF4|1B36|5853|1AB8|1013|1A03|102B)') { continue }
            if ($id -match '^PCI\\VEN_10DE') { return 'nvidia' }
            if ($id -match '^PCI\\VEN_|VEN_QCOM|QCOM') { $found = 'other' }
        }
        return $found
    } catch {
        return ''
    }
}

# --- Quick check used on every start -----------------------------------------

function Test-SetupCurrent {
    $versions = Read-Json ([IO.Path]::Combine($rootDir, 'setup', 'versions.json'))
    $saved = Read-Json $setupFile
    if ($saved.version -ne 1 -or $saved.incomplete) { return $false }
    if ($saved.node -ne $versions.node.version -or $saved.engine -ne $versions.engine.version) { return $false }
    if (-not [IO.File]::Exists((Join-Path $nodeDir 'node.exe'))) { return $false }
    $engines = @($saved.engines)
    if ($engines.Count -eq 0 -or $engines -notcontains $saved.preferred) { return $false }
    foreach ($id in $engines) {
        if ((Get-EngineVersion $id) -ne $versions.engine.version) { return $false }
    }
    $gpu = Get-GpuVendor
    return ($gpu -eq '' -or $gpu -eq $saved.gpu)
}

if ($Check) {
    $current = $false
    try { $current = Test-SetupCurrent } catch { }
    if ($current) { exit 0 } else { exit 10 }
}

# --- Files -------------------------------------------------------------------

function Remove-Tree {
    param([string]$Path)
    if (Test-Path -LiteralPath $Path) { Remove-Item -LiteralPath $Path -Recurse -Force -ErrorAction Stop }
}

# Antivirus programs can hold new files for a moment, so try a few times.
function Move-Folder {
    param([string]$From, [string]$To)
    for ($try = 1; ; $try++) {
        try { [IO.Directory]::Move($From, $To); return }
        catch { if ($try -ge 6) { throw }; Start-Sleep -Seconds 1 }
    }
}

# Swap a finished folder in. If that fails, the previous folder is put back.
function Install-Folder {
    param([string]$Staging, [string]$Dest, [string]$Id)
    $old = Join-Path $tmpDir "$Id.old"
    Remove-Tree $old
    [IO.Directory]::CreateDirectory((Split-Path -Parent $Dest)) | Out-Null
    if ([IO.Directory]::Exists($Dest)) { Move-Folder $Dest $old }
    try {
        Move-Folder $Staging $Dest
    } catch {
        if ([IO.Directory]::Exists($old) -and -not [IO.Directory]::Exists($Dest)) { Move-Folder $old $Dest }
        throw
    }
    try { Remove-Tree $old } catch { }
}

# --- Downloads ---------------------------------------------------------------

function Format-Size {
    param([long]$Bytes)
    if ($Bytes -ge 1GB) { return '{0:N2} GB' -f ($Bytes / 1GB) }
    return '{0:N0} MB' -f ($Bytes / 1MB)
}

function New-Request {
    param([string]$Url, [int]$TimeoutMs)
    $req = [Net.HttpWebRequest][Net.WebRequest]::Create($Url)
    $req.UserAgent = 'Portable-Image-Studio'
    $req.Timeout = $TimeoutMs
    $req.ReadWriteTimeout = $TimeoutMs
    if ($req.Proxy) { $req.Proxy.Credentials = [Net.CredentialCache]::DefaultCredentials }
    return $req
}

# PowerShell wraps .NET errors, so look inside for the web error.
function Get-WebError {
    param($ErrorRecord)
    $e = $ErrorRecord.Exception
    while ($e) {
        if ($e -is [Net.WebException]) { return $e }
        $e = $e.InnerException
    }
    return $null
}

# Any answer from the server, even an error page, means there is a connection.
# Redirects are not followed: a download server can have one address that does not answer, and Windows
# needs about 21 seconds to move on to the next one. Receive-File waits long enough for that.
function Test-Online {
    param([string]$Url)
    foreach ($try in 1, 2) {
        $resp = $null
        try {
            $req = New-Request $Url 10000
            $req.Method = 'HEAD'
            $req.AllowAutoRedirect = $false
            $resp = $req.GetResponse()
            return $true
        } catch {
            $web = Get-WebError $_
            if ($web -and $web.Response) { $web.Response.Close(); return $true }
        } finally {
            if ($resp) { $resp.Close() }
        }
    }
    return $false
}

function Write-Progress-Line {
    param([string]$Text)
    if (Test-Page) { return }
    Write-Host -NoNewline ("`r  " + $Text.PadRight(74).Substring(0, 74))
}

function Get-Sha256 {
    param([string]$Path)
    $sha = [Security.Cryptography.SHA256]::Create()
    $file = [IO.File]::OpenRead($Path)
    try { return ([BitConverter]::ToString($sha.ComputeHash($file)) -replace '-', '').ToLowerInvariant() }
    finally { $file.Close(); $sha.Dispose() }
}

# One connection. Continues $Part from where it stopped and throws when the connection breaks.
function Receive-File {
    param([string]$Url, [string]$Part, [string]$Label, [long]$Size)
    $have = [long]0
    if ([IO.File]::Exists($Part)) { $have = (New-Object IO.FileInfo $Part).Length }
    if ($Size -gt 0 -and $have -gt $Size) { [IO.File]::Delete($Part); $have = [long]0 }
    if ($Size -gt 0 -and $have -eq $Size) { return }

    $resp = $null; $in = $null; $out = $null
    try {
        $req = New-Request $Url 60000
        if ($have -gt 0) { $req.AddRange($have) }
        Write-Progress-Line "$Label  Connecting..."
        try {
            $resp = $req.GetResponse()
        } catch {
            $web = Get-WebError $_
            if ($web -and $web.Response -and [int]$web.Response.StatusCode -eq 416) {
                # Nothing left to send. The checksum decides whether the file is good.
                $web.Response.Close()
                return
            }
            throw
        }
        $append = $false
        if ($have -gt 0 -and [int]$resp.StatusCode -eq 206) {
            $append = ([string]$resp.Headers['Content-Range']) -match "^bytes $have-"
            if (-not $append) { [IO.File]::Delete($Part); throw 'The server sent the wrong part of the file.' }
        }
        if (-not $append) { $have = [long]0 }
        $total = [long]$resp.ContentLength
        if ($total -ge 0) { $total += $have } else { $total = $Size }

        $in = $resp.GetResponseStream()
        $mode = [IO.FileMode]::Create
        if ($append) { $mode = [IO.FileMode]::Append }
        $out = New-Object IO.FileStream $Part, $mode, ([IO.FileAccess]::Write)
        $buffer = New-Object byte[] 262144
        $done = $have
        $lastDone = $done
        $clock = [Diagnostics.Stopwatch]::StartNew()
        while (($read = $in.Read($buffer, 0, $buffer.Length)) -gt 0) {
            $out.Write($buffer, 0, $read)
            $done += $read
            $seconds = $clock.Elapsed.TotalSeconds
            if ($seconds -ge 0.5) {
                $speed = ($done - $lastDone) / $seconds
                $text = "$Label  $(Format-Size $done)"
                if ($total -gt 0) {
                    $percent = [Math]::Floor(100 * $done / $total)
                    $text = "$Label  $percent%  $(Format-Size $done) of $(Format-Size $total)"
                }
                $text += '  {0:N1} MB/s' -f ($speed / 1MB)
                if ($total -gt 0 -and $speed -gt 0) {
                    $text += '  {0:N0} min left' -f [Math]::Ceiling(($total - $done) / $speed / 60)
                }
                Write-Progress-Line $text
                $lastDone = $done
                $clock.Restart()
            }
        }
        if ($total -gt 0 -and $done -ne $total) { throw 'The connection was lost.' }
        Write-Progress-Line "$Label  100%  $(Format-Size $done)"
    } finally {
        if ($out) { $out.Close() }
        if ($in) { $in.Close() }
        if ($resp) { $resp.Close() }
        if (-not (Test-Page)) { Write-Host '' }
    }
}

# The checksum in the name keeps files of different versions apart.
function Get-PartPath {
    param($Entry)
    return (Join-Path $tmpDir ($Entry.sha256.Substring(0, 8) + '-' + ([Uri]$Entry.url).Segments[-1] + '.part'))
}

# Downloads one entry of versions.json and returns the path of the checked file.
function Get-Download {
    param($Entry, [string]$Label)
    $size = [long]0
    if ($Entry.size) { $size = [long]$Entry.size }
    $part = Get-PartPath $Entry

    if (-not ($size -gt 0 -and [IO.File]::Exists($part) -and (New-Object IO.FileInfo $part).Length -eq $size)) {
        if (-not $script:offline -and -not (Test-Online $Entry.url)) { $script:offline = $true }
        if ($script:offline) { throw 'No internet connection.' }
    }

    $badFiles = 0
    $failures = 0
    while ($true) {
        $before = [long]0
        if ([IO.File]::Exists($part)) { $before = (New-Object IO.FileInfo $part).Length }
        try {
            Receive-File $Entry.url $part $Label $size
        } catch {
            $after = [long]0
            if ([IO.File]::Exists($part)) { $after = (New-Object IO.FileInfo $part).Length }
            # A slow connection that still moves forward may retry as often as it needs.
            if ($after -gt $before + 1MB) { $failures = 1 } else { $failures++ }
            if ($failures -ge 5) { throw "Download of $Label failed: $($_.Exception.GetBaseException().Message)" }
            Write-Warn 'Download interrupted. Continuing in a moment...'
            Send-Step 'note' 'The connection stopped. Trying again...'
            Start-Sleep -Seconds (2 * $failures)
            continue
        }
        Write-Info "Checking $Label..."
        if ((Get-Sha256 $part) -eq $Entry.sha256) { return $part }
        [IO.File]::Delete($part)
        $badFiles++
        if ($badFiles -ge 2) { throw "The downloaded file for $Label is damaged (wrong checksum)." }
        Write-Warn 'The downloaded file is damaged. Downloading it again...'
        Send-Step 'note' 'The file was damaged. Downloading it again...'
    }
}

# Extracts the wanted files of a ZIP into one flat folder.
function Expand-Files {
    param([string]$Zip, [string]$Dest, [string]$Pattern)
    [IO.Directory]::CreateDirectory($Dest) | Out-Null
    $archive = [IO.Compression.ZipFile]::OpenRead($Zip)
    try {
        foreach ($entry in $archive.Entries) {
            if ($entry.Name -eq '' -or $entry.Name.StartsWith('._') -or $entry.FullName -notmatch $Pattern) { continue }
            [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, (Join-Path $Dest $entry.Name), $true)
        }
    } finally { $archive.Dispose() }
}

function Assert-FreeSpace {
    param([long]$Needed)
    $free = $null
    try { $free = (New-Object IO.DriveInfo ([IO.Path]::GetPathRoot($rootDir))).AvailableFreeSpace } catch { }
    if ($null -ne $free -and $free -lt $Needed) {
        throw "Not enough free space. $(Format-Size $Needed) is needed, $(Format-Size $free) is free."
    }
}

# --- Running programs --------------------------------------------------------

# Without this, Windows shows a blocking error window when a DLL is missing.
# Built in memory because Add-Type would compile through temporary files.
function Disable-ErrorWindows {
    try {
        $name = New-Object Reflection.AssemblyName 'PisNative'
        $assembly = [AppDomain]::CurrentDomain.DefineDynamicAssembly($name, [Reflection.Emit.AssemblyBuilderAccess]::Run)
        $type = $assembly.DefineDynamicModule('PisNative').DefineType('PisNative', 'Public, Class')
        $method = $type.DefinePInvokeMethod('SetErrorMode', 'kernel32.dll', 'Public, Static, PinvokeImpl',
            [Reflection.CallingConventions]::Standard, [uint32], [Type[]]@([uint32]),
            [Runtime.InteropServices.CallingConvention]::Winapi, [Runtime.InteropServices.CharSet]::Unicode)
        $method.SetImplementationFlags('PreserveSig')
        $native = $type.CreateType()
        $native::SetErrorMode([uint32]0x8003) | Out-Null
    } catch { }
}

function Invoke-Program {
    param([string]$Exe, [string]$Arguments, [int]$TimeoutSeconds)
    $info = New-Object Diagnostics.ProcessStartInfo
    $info.FileName = $Exe
    $info.Arguments = $Arguments
    $info.WorkingDirectory = Split-Path -Parent $Exe
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    $info.RedirectStandardOutput = $true
    $info.RedirectStandardError = $true
    $result = @{ Code = $null; Output = ''; TimedOut = $false; Error = '' }
    $process = $null
    try {
        $process = [Diagnostics.Process]::Start($info)
        $stdout = $process.StandardOutput.ReadToEndAsync()
        $stderr = $process.StandardError.ReadToEndAsync()
        if ($process.WaitForExit($TimeoutSeconds * 1000)) {
            $result.Code = $process.ExitCode
        } else {
            $result.TimedOut = $true
            try { $process.Kill() } catch { }
        }
        if ($stdout.Wait(5000)) { $result.Output = $stdout.Result }
        if ($stderr.Wait(5000)) { $result.Error = $stderr.Result }
    } catch {
        $result.Error = $_.Exception.GetBaseException().Message
    } finally {
        if ($process) { $process.Dispose() }
    }
    return $result
}

# --- Microsoft Visual C++ runtime --------------------------------------------

function Get-MissingRuntimeDlls {
    param([string]$Dir)
    foreach ($dll in 'vcruntime140.dll', 'vcruntime140_1.dll', 'msvcp140.dll', 'msvcp140_codecvt_ids.dll', 'vcomp140.dll') {
        if ([IO.File]::Exists([IO.Path]::Combine($env:SystemRoot, 'System32', $dll))) { continue }
        if ([IO.File]::Exists((Join-Path $Dir $dll))) { continue }
        $dll
    }
}

# Returns $true when the missing DLLs are now available.
function Repair-Runtime {
    param([string]$Dir)
    # Another engine folder may already contain them.
    foreach ($dll in @(Get-MissingRuntimeDlls $Dir)) {
        foreach ($other in [IO.Directory]::GetDirectories($engineDir)) {
            $source = Join-Path $other $dll
            if ([IO.File]::Exists($source)) { [IO.File]::Copy($source, (Join-Path $Dir $dll), $true); break }
        }
    }
    $missing = @(Get-MissingRuntimeDlls $Dir)
    if ($missing.Count -eq 0) { return $true }
    if ($script:askedForRuntime) { return $false }
    $script:askedForRuntime = $true

    $url = 'https://aka.ms/vc14/vc_redist.x64.exe'
    Write-Host ''
    Write-Warn 'The image engine needs the Microsoft Visual C++ runtime, which this PC does not have.'
    Write-Info "Missing: $($missing -join ', ')"
    Write-Info "Setup can download the installer from Microsoft (about 20 MB): $url"
    Write-Info 'It installs into Windows, not this folder, and needs administrator approval.'
    Send-Step 'ask' 'runtime'
    $answer = Wait-Answer
    if (-not $answer) { try { $answer = Read-Host '  Download and open it now? (Y/N)' } catch { } }
    Send-Step 'answered'
    if ($answer -notmatch '^\s*y') {
        Write-Info 'Skipped. You can install it yourself from the address above.'
        return $false
    }
    $installer = Join-Path $tmpDir 'vc_redist.x64.exe'
    try {
        if ([IO.File]::Exists($installer)) { [IO.File]::Delete($installer) }
        Receive-File $url $installer 'Visual C++ runtime' 0
        $signature = Get-AuthenticodeSignature -LiteralPath $installer
        if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch 'O=Microsoft Corporation') {
            throw 'The installer is not signed by Microsoft.'
        }
        Write-Info 'Follow the steps in the Microsoft window...'
        $process = Start-Process -FilePath $installer -ArgumentList '/install', '/norestart' -Verb RunAs -Wait -PassThru
        if ($process.ExitCode -eq 3010) { Write-Warn 'Windows may need a restart to finish the installation.' }
    } catch {
        Write-Warn "The Visual C++ runtime was not installed: $($_.Exception.GetBaseException().Message)"
    } finally {
        try { [IO.File]::Delete($installer) } catch { }
    }
    return (@(Get-MissingRuntimeDlls $Dir).Count -eq 0)
}

# --- Node.js and engines -----------------------------------------------------

function Get-NodeVersion {
    $exe = Join-Path $nodeDir 'node.exe'
    if (-not [IO.File]::Exists($exe)) { return '' }
    $run = Invoke-Program $exe '--version' 60
    if ($run.Code -eq 0 -and $run.Output -match '^v(\d+\.\d+\.\d+)') { return $Matches[1] }
    return ''
}

function Install-Node {
    param($Info)
    Assert-FreeSpace 250MB
    $zip = Get-Download $Info.windows 'Node.js'
    $staging = Join-Path $tmpDir 'node.new'
    Remove-Tree $staging
    # npm is not needed, so only the program and its license are kept.
    Expand-Files $zip $staging '^[^/\\]+[/\\](node\.exe|LICENSE)$'
    if (-not [IO.File]::Exists((Join-Path $staging 'node.exe'))) { throw 'node.exe is missing in the download.' }
    Install-Folder $staging $nodeDir 'node'
    [IO.File]::Delete($zip)
}

function Install-Engine {
    param([string]$Id, $Info)
    if ((Get-EngineVersion $Id) -eq $Info.version) { return }
    $parts = @($Info.windows.$Id)
    if ($Id -eq 'cuda') { $parts += $Info.windows.'cuda-runtime' }
    if ($Id -eq 'cuda') { Assert-FreeSpace 2600MB } else { Assert-FreeSpace 150MB }

    foreach ($part in $parts) { Send-Step 'file' (Get-PartPath $part) $part.size }
    $zips = @()
    $number = 0
    foreach ($part in $parts) {
        $number++
        $label = "$Id engine"
        if ($parts.Count -gt 1) { $label = "$Id engine ($number of $($parts.Count))" }
        $zips += Get-Download $part $label
    }
    Write-Info "Installing the $Id engine. This can take a few minutes..."
    Send-Step 'install'
    $staging = Join-Path $tmpDir "$Id.new"
    Remove-Tree $staging
    foreach ($zip in $zips) { Expand-Files $zip $staging '(sd-server\.exe|\.dll|\.txt)$' }
    if (-not [IO.File]::Exists((Join-Path $staging 'sd-server.exe'))) { throw 'sd-server.exe is missing in the download.' }
    [IO.File]::WriteAllText((Join-Path $staging '.version'), $Info.version)
    Install-Folder $staging (Join-Path $engineDir $Id) $Id
    foreach ($zip in $zips) { [IO.File]::Delete($zip) }
}

# An engine counts only when it starts and lists its own kind of device (CUDA0, Vulkan0, CPU).
function Test-Engine {
    param([string]$Id)
    $exe = Get-EngineExe $Id
    if (-not [IO.File]::Exists($exe)) { return $false }
    Write-Info "Testing the $Id engine..."
    Send-Step 'test'
    $device = '(?im)^\s*' + $Id + '\d+\b'
    if ($Id -eq 'cpu') { $device = '(?im)^\s*cpu\d*\b' }
    foreach ($try in 1, 2) {
        $run = Invoke-Program $exe '--list-devices' 120
        if ($run.Code -eq 0 -and $run.Output -match $device) {
            Write-Info "The $Id engine works."
            return $true
        }
        # Exit code 0xC0000135 means that Windows did not find a DLL. A missing DLL can also hide a device.
        if (@(Get-MissingRuntimeDlls (Split-Path -Parent $exe)).Count -eq 0) { break }
        if ($try -eq 2 -or -not (Repair-Runtime (Split-Path -Parent $exe))) { break }
    }
    $reason = 'it found no matching graphics card'
    if ($Id -eq 'cpu') { $reason = 'it found no usable processor' }
    if ($run.TimedOut) { $reason = 'it did not answer in time' }
    elseif ($run.Code -eq -1073741515) { $reason = 'a system or driver file is missing' }
    elseif ($null -eq $run.Code) { $reason = $run.Error }
    elseif ($run.Code -ne 0) { $reason = 'error 0x{0:X8}' -f $run.Code }
    Write-Warn "The $Id engine does not work on this PC: $reason."
    if ($Id -eq 'cuda') { Write-Info 'Updating the NVIDIA driver may help.' }
    return $false
}

# --- Setup -------------------------------------------------------------------

function Invoke-Setup {
    $versions = Read-Json ([IO.Path]::Combine($rootDir, 'setup', 'versions.json'))
    $incomplete = $false

    # Put back anything that an interrupted setup left half swapped.
    foreach ($id in 'node', 'cuda', 'vulkan', 'cpu') {
        $dest = Join-Path $engineDir $id
        if ($id -eq 'node') { $dest = $nodeDir }
        $old = Join-Path $tmpDir "$id.old"
        if ([IO.Directory]::Exists($old) -and -not [IO.Directory]::Exists($dest)) {
            [IO.Directory]::CreateDirectory((Split-Path -Parent $dest)) | Out-Null
            Move-Folder $old $dest
        }
    }

    $nodeVersion = Get-NodeVersion
    if ($nodeVersion -ne $versions.node.version) {
        try {
            Install-Node $versions.node
        } catch {
            if ($nodeVersion -eq '') { throw }
            Write-Warn "Node.js was not updated: $($_.Exception.GetBaseException().Message)"
            $incomplete = $true
        }
        $nodeVersion = Get-NodeVersion
        if ($nodeVersion -eq '') { throw 'Node.js does not start on this PC. Windows 10 or 11 (64-bit) is needed.' }
    }

    Start-Page
    $gpu = Get-GpuVendor
    if ($gpu -eq '') {
        # Windows did not answer. Ask the NVIDIA tool, and otherwise just try Vulkan.
        $gpu = 'other'
        $smi = [IO.Path]::Combine($env:SystemRoot, 'System32', 'nvidia-smi.exe')
        if ([IO.File]::Exists($smi)) {
            $run = Invoke-Program $smi '-L' 15
            if ($run.Code -eq 0 -and $run.Output -match 'GPU \d+') { $gpu = 'nvidia' }
        }
    }
    Send-Step 'gpu' $gpu
    $order = @('cpu')
    if ($gpu -eq 'nvidia') { $order = @('cuda', 'vulkan'); Write-Info 'NVIDIA graphics card found.' }
    elseif ($gpu -eq 'other') { $order = @('vulkan'); Write-Info 'Graphics card found.' }
    else { Write-Info 'No supported graphics card found. Images will be made on the processor, which is slow.' }

    Send-Step 'plan' ($order -join ',')
    $working = @()
    $lastError = ''
    for ($i = 0; $i -lt $order.Count; $i++) {
        $id = $order[$i]
        Send-Step 'engine' $id
        try {
            Install-Engine $id $versions.engine
        } catch {
            $lastError = $_.Exception.GetBaseException().Message
            Write-Warn "The $id engine was not installed: $lastError"
            $incomplete = $true
        }
        # A failed update leaves the previous engine in place, and that one may still work.
        if (Test-Engine $id) { $working += $id; Send-Step 'works' } else { Send-Step 'fails' }
        if ($i -eq $order.Count - 1 -and $working.Count -eq 0 -and $order -notcontains 'cpu') { $order += 'cpu' }
    }
    if ($working.Count -eq 0) {
        if ($script:offline) { throw 'No internet connection. Connect to the internet and try again.' }
        if ($lastError) { throw $lastError }
        throw 'No image engine works on this PC.'
    }

    $result = [ordered]@{
        version   = 1
        node      = $nodeVersion
        engine    = (Get-EngineVersion $working[0])
        engines   = @($working)
        preferred = $working[0]
        gpu       = $gpu
    }
    # Something is still missing: start now, and let the next start try again.
    if ($incomplete) { $result.incomplete = $true }

    $new = Join-Path $tmpDir 'setup.json'
    [IO.File]::WriteAllText($new, ($result | ConvertTo-Json -Compress), (New-Object Text.UTF8Encoding $false))
    if ([IO.File]::Exists($setupFile)) { [IO.File]::Delete($setupFile) }
    [IO.File]::Move($new, $setupFile)

    if ($incomplete) { Write-Warn 'Starting with what is installed. The rest is tried again next time.' }
    else { Write-Info 'Setup is finished.' }
    return (-not $incomplete)
}

$exitCode = 1
$finished = $false
$lock = $null
try {
    Write-Host ''
    Write-Host '  Portable Image Studio setup'
    Write-Host ''
    if (-not [Environment]::Is64BitProcess) { throw 'A 64-bit version of Windows 10 or 11 is needed.' }
    try {
        [IO.Directory]::CreateDirectory($tmpDir) | Out-Null
        [IO.File]::WriteAllText((Join-Path $tmpDir 'write-test'), '')
    } catch {
        throw 'This folder cannot be written to. Move it to a folder or drive where you can save files.'
    }
    try { $lock = [IO.File]::Open((Join-Path $tmpDir 'lock'), 'OpenOrCreate', 'ReadWrite', 'None') }
    catch { throw 'Setup is already running in another window.' }

    # Keep temporary files of this process and its programs inside this folder.
    $env:TEMP = $tmpDir
    $env:TMP = $tmpDir
    Add-Type -AssemblyName System.IO.Compression
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    # 3072 is TLS 1.2
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Enum]::ToObject([Net.SecurityProtocolType], 3072)
    Disable-ErrorWindows

    while ($true) {
        try {
            $finished = Invoke-Setup
            break
        } catch {
            # With the page open, its Try again button runs setup again from here.
            if (-not (Test-Page)) { throw }
            $message = $_.Exception.GetBaseException().Message
            Write-Warn $message
            Send-Step 'failed' $message
            if ((Wait-Answer) -ne 'retry') { throw }
            Send-Step 'retry'
            $script:offline = $false
            $script:askedForRuntime = $false
        }
    }
    Send-Step 'ready'
    $exitCode = 0
} catch {
    Write-Host ''
    Write-Host "  $($_.Exception.GetBaseException().Message)" -ForegroundColor Red
} finally {
    Stop-Page
    if ($lock) {
        $lock.Close()
        # Unfinished downloads stay, so that the next run can continue them.
        try {
            foreach ($item in @(Get-ChildItem -LiteralPath $tmpDir -Force)) {
                if (-not $finished -and ($item.Name -like '*.part' -or $item.Name -like '*.old')) { continue }
                Remove-Item -LiteralPath $item.FullName -Recurse -Force -ErrorAction SilentlyContinue
            }
            if ($finished) { [IO.Directory]::Delete($tmpDir) }
        } catch { }
    }
}
exit $exitCode
