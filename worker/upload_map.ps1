param(
    [Parameter(Mandatory=$true)][string]$FilePath,
    [string]$MapName = "",
    [string]$Author = "QuantaDev",
    [string]$Version = "1.0.0",
    [string]$Summary = "Custom map for Sker Ritual.",
    [string]$Game = "Sker Ritual",
    [ValidateSet("map","download")][string]$Kind = "map",
    [string]$Token = "",
    [string]$ApiBase = "https://sker-workshop-api.fuclu-jd.workers.dev"
)

$ErrorActionPreference = "Stop"
if (!(Test-Path $FilePath)) { throw "File not found: $FilePath" }
if ([string]::IsNullOrWhiteSpace($Token)) {
    $sec = Read-Host "Enter UPLOAD_TOKEN" -AsSecureString
    $Token = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec))
}

$headers = @{ "Authorization" = "Bearer $Token" }
$fileName = [System.IO.Path]::GetFileName($FilePath)
$fileInfo = Get-Item $FilePath
$totalBytes = $fileInfo.Length
$chunkSize = 25MB

Write-Host "Starting multipart upload ($Kind) for $fileName ($([Math]::Round($totalBytes/1MB, 2)) MB)..."
$startBody = @{ filename = $fileName; kind = $Kind } | ConvertTo-Json
$startRes = Invoke-RestMethod -Method Post -Uri "$ApiBase/api/v1/multipart/start" -Headers $headers -ContentType "application/json" -Body $startBody

$fs = [System.IO.File]::OpenRead($FilePath)
$parts = @()
$partNum = 1
$buf = New-Object byte[] $chunkSize

try {
    while ($true) {
        $totalRead = 0
        while ($totalRead -lt $chunkSize) {
            $r = $fs.Read($buf, $totalRead, $chunkSize - $totalRead)
            if ($r -eq 0) { break }
            $totalRead += $r
        }
        if ($totalRead -eq 0) { break }

        if ($totalRead -eq $chunkSize) {
            $chunk = $buf
        } else {
            $chunk = New-Object byte[] $totalRead
            [Array]::Copy($buf, 0, $chunk, 0, $totalRead)
        }

        Write-Host "  Uploading part $partNum ($totalRead bytes)..."
        $partUrl = "$ApiBase/api/v1/multipart/part?key=$([Uri]::EscapeDataString($startRes.key))&uploadId=$([Uri]::EscapeDataString($startRes.uploadId))&partNumber=$partNum"
        $partRes = Invoke-RestMethod -Method Put -Uri $partUrl -Headers $headers -ContentType "application/octet-stream" -Body $chunk
        $parts += @{ partNumber = [int]$partRes.partNumber; etag = [string]$partRes.etag }
        $partNum++
    }
}
finally { $fs.Close() }

Write-Host "Completing upload & updating catalog..."
$compBody = @{
    key = $startRes.key
    uploadId = $startRes.uploadId
    filename = $startRes.filename
    parts = $parts
    name = $MapName
    author = $Author
    version = $Version
    summary = $Summary
    game = $Game
    filesize = $totalBytes
} | ConvertTo-Json -Depth 4

$done = Invoke-RestMethod -Method Post -Uri "$ApiBase/api/v1/multipart/complete" -Headers $headers -ContentType "application/json" -Body $compBody
Write-Host "SUCCESS! Download URL: $($done.downloadUrl)"
