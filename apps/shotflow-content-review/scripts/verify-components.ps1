$ErrorActionPreference='Stop'
$root=Split-Path -Parent $PSScriptRoot
$manifest=Get-Content (Join-Path $PSScriptRoot 'component-checksums.json') -Raw | ConvertFrom-Json
$fail=0
foreach($c in $manifest.components){
 $path=Join-Path $root $c.relativePath
 if(-not (Test-Path -LiteralPath $path -PathType Leaf)){Write-Output "MISSING $($c.id): $($c.relativePath)"; $fail++; continue}
 $item=Get-Item -LiteralPath $path
 $hash=(Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash
 if($item.Length -ne $c.sizeBytes -or $hash -ne $c.sha256){Write-Output "FAIL $($c.id): size/hash differs"; $fail++}else{Write-Output "OK $($c.id): size and SHA256 match"}
}
if($fail){exit 1}; Write-Output 'All listed component artifacts match.'
