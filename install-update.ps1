$ErrorActionPreference='Stop'
# Only GitHub's stable releases for this package may be installed.
$repo='koych77/premiere-russian-captions'
$fileName='RussianCaptions-Setup.exe'
$ver=$env:RC_VERSION
$state=$env:RC_STATE
$cfg=$env:RC_CONFIG
if($ver -notmatch '^\d+\.\d+\.\d+$' -or $env:RC_DIGEST -notmatch '^[a-f0-9]{64}$' -or
    [long]$env:RC_SIZE -lt 1 -or [long]$env:RC_SIZE -gt 2147483648){exit 1}
function Test-UpdateAllowed {
    if(!(Test-Path -LiteralPath $cfg)){return $false}
    $current=Get-Content -LiteralPath $cfg -Raw -Encoding UTF8 | ConvertFrom-Json
    if($current.repository -ne $repo -or $current.asset -ne $fileName -or [version]$current.version -ge [version]$ver){return $false}
    $prefs=Join-Path $state 'updates.json'
    if((Test-Path -LiteralPath $prefs) -and (Get-Content -LiteralPath $prefs -Raw -Encoding UTF8 | ConvertFrom-Json).automatic -eq $false){return $false}
    return $true
}
function Write-UpdateLog($text) {
    Add-Content -LiteralPath (Join-Path $state 'updates.log') -Encoding UTF8 -Value ((Get-Date -Format s)+' '+$text)
}
function Save-ReleaseFile($target){
    $url=[uri]('https://github.com/'+$repo+'/releases/download/v'+$ver+'/'+$fileName)
    [Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12
    for($hop=0;$hop -le 5;$hop++){
        if($url.Scheme -ne 'https' -or $url.Port -ne 443 -or $url.UserInfo -or
          $url.Host -notin 'github.com','release-assets.githubusercontent.com','objects.githubusercontent.com'){throw 'Unexpected update host'}
        $r=[Net.HttpWebRequest]::Create($url)
        $r.AllowAutoRedirect=$false
        $r.UserAgent='RussianCaptions-Updater'
        $r.Timeout=60000
        $r.ReadWriteTimeout=60000
        $res=$r.GetResponse()
        try{
            if([int]$res.StatusCode -in 301,302,303,307,308){
                $url=[uri]::new($url,$res.Headers['Location'])
                continue
            }
            if([int]$res.StatusCode -ne 200 -or $res.ContentLength -gt [long]$env:RC_SIZE){throw 'Unexpected response'}
            $inputStream=$res.GetResponseStream()
            $out=[IO.File]::Open($target,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
            try{
                $buffer=New-Object byte[] 262144
                while(($count=$inputStream.Read($buffer,0,$buffer.Length)) -gt 0){
                    if($out.Length+$count -gt [long]$env:RC_SIZE){throw 'Invalid size'}
                    $out.Write($buffer,0,$count)
                }
                if($out.Length -ne [long]$env:RC_SIZE){throw 'Incomplete update'}
            }finally{$out.Dispose()}
            return
        }finally{$res.Dispose()}
    }
    throw 'Too many redirects'
}
$lock=New-Object System.Threading.Mutex($false,'Local\RussianCaptionsApplyUpdate')
$held=$false
$exe=$null
$stage=$null
$stream=$null
try{
    try{$held=$lock.WaitOne(0)}catch [System.Threading.AbandonedMutexException]{$held=$true}
    if(!$held -or !(Test-UpdateAllowed)){exit 0}
    $stage=Join-Path $state ('update-'+[guid]::NewGuid().ToString('N'))
    [void][IO.Directory]::CreateDirectory($stage)
    $exe=Join-Path $stage $fileName
    Save-ReleaseFile $exe
    $stream=[IO.File]::Open($exe,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
    if((Get-FileHash -InputStream $stream -Algorithm SHA256).Hash -ne $env:RC_DIGEST){throw 'Digest mismatch'}
    Write-UpdateLog ('Verified '+$ver+', waiting for Premiere to close')
    $until=[DateTime]::UtcNow.AddHours(24)
    while([Diagnostics.Process]::GetProcessesByName('Adobe Premiere Pro').Length -gt 0){
        if([DateTime]::UtcNow -gt $until -or !(Test-UpdateAllowed)){exit 0}
        Start-Sleep -Seconds 10
    }
    if(!(Test-UpdateAllowed)){exit 0}
    $p=Start-Process -FilePath $exe -ArgumentList '/VERYSILENT /SUPPRESSMSGBOXES /NORESTART /NOCLOSEAPPLICATIONS /SP-' -Wait -PassThru -WindowStyle Hidden
    if($p.ExitCode -ne 0){throw ('Setup exit code '+$p.ExitCode)}
    $installed=Get-Content -LiteralPath $cfg -Raw -Encoding UTF8 | ConvertFrom-Json
    if($installed.version -ne $ver){throw 'Version mismatch'}
    Write-UpdateLog ('Installed '+$ver)
}catch{
    Write-UpdateLog ('Update failed for '+$ver+' at line '+$_.InvocationInfo.ScriptLineNumber+' '+$_.Exception.GetType().Name)
    exit 1
}finally{
    if($stream){$stream.Dispose()}
    if($exe -and [IO.File]::Exists($exe)){[IO.File]::Delete($exe)}
    if($stage -and [IO.Directory]::Exists($stage)){[IO.Directory]::Delete($stage,$false)}
    if($held){$lock.ReleaseMutex()}
    $lock.Dispose()
}
