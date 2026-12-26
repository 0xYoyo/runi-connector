# Sets up Reichman Courses on Windows in the apps named in $env:RUNI_APPS: claude, chatgpt, claude-code
# (all of them if it is empty).
# If Node.js is missing, it is downloaded from nodejs.org, checked, and kept in the connector's own
# folder. No administrator rights, and nothing else on the computer changes.
& {
  $ErrorActionPreference = 'Stop'
  $ProgressPreference = 'SilentlyContinue' # the progress bar makes Windows PowerShell downloads very slow
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
  $data = Join-Path $env:APPDATA 'runi-connector'
  $own = Join-Path $data 'node'

  function Test-Node {
    if (-not (Get-Command node.exe -ErrorAction SilentlyContinue)) { return $false }
    if (-not (Get-Command npx.cmd -ErrorAction SilentlyContinue)) { return $false }
    $version = & node.exe --version
    return ($version -match '^v(\d+)\.') -and ([int]$Matches[1] -ge 20)
  }

  $oldPath = $env:PATH
  try {
    if (-not (Test-Node)) { $env:PATH = "$own;$env:PATH" }
    if (-not (Test-Node)) {
      Write-Host 'Getting Node.js from nodejs.org...'
      $arch = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64' -or $env:PROCESSOR_ARCHITEW6432 -eq 'ARM64') { 'arm64' } else { 'x64' }
      $site = 'https://nodejs.org/dist/latest-v24.x'
      $work = Join-Path ([IO.Path]::GetTempPath()) ([Guid]::NewGuid().ToString('N'))
      New-Item -ItemType Directory -Path $work | Out-Null
      try {
        $sums = Join-Path $work 'sums.txt'
        Invoke-WebRequest -UseBasicParsing "$site/SHASUMS256.txt" -OutFile $sums
        $line = Get-Content $sums | Where-Object { $_ -match "  node-v[\d.]+-win-$arch\.zip$" } | Select-Object -First 1
        if (-not $line) { throw 'Node.js has no version for this computer.' }
        $sum, $file = $line -split '\s+'
        $zip = Join-Path $work $file
        Invoke-WebRequest -UseBasicParsing "$site/$file" -OutFile $zip
        if ((Get-FileHash $zip -Algorithm SHA256).Hash -ne $sum) { throw 'The Node.js download was damaged. Try again.' }
        New-Item -ItemType Directory -Path $data -Force | Out-Null
        & (Join-Path $env:SystemRoot 'System32\tar.exe') -xf $zip -C $work
        if ($LASTEXITCODE -ne 0) { throw "Couldn't unpack Node.js." }
        if (Test-Path $own) { Remove-Item $own -Recurse -Force }
        Move-Item (Join-Path $work ([IO.Path]::GetFileNameWithoutExtension($file))) $own
      } finally {
        Remove-Item $work -Recurse -Force -ErrorAction SilentlyContinue
      }
    }
    $package = if ($env:RUNI_PACKAGE) { $env:RUNI_PACKAGE } else { 'reichman-courses-connector@latest' }
    $apps = @("$env:RUNI_APPS" -split '[\s,]+' | Where-Object { $_ })
    & npx.cmd -y "--package=$package" reichman-courses-connector install @apps
    if ($LASTEXITCODE -ne 0) { throw 'The setup did not finish.' }
  } finally {
    $env:PATH = $oldPath
  }
}
