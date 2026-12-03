param(
    [Parameter(Mandatory = $true)][string]$Token,
    [string]$SubmissionId = "",
    [ValidateSet("list","download","approve","reject")][string]$Action = "",
    [string]$OutDir = ".",
    [string]$WorkerUrl = "https://sker-workshop-api.fuclu-jd.workers.dev"
)

$ErrorActionPreference = "Stop"
$headers = @{ Authorization = "Bearer $Token" }

if ([string]::IsNullOrWhiteSpace($Action)) {
    $Action = if ([string]::IsNullOrWhiteSpace($SubmissionId)) { "list" } else { "approve" }
}

if ($Action -eq "list" -or [string]::IsNullOrWhiteSpace($SubmissionId)) {
    Write-Host "Fetching pending creator submissions from $WorkerUrl/api/v1/pending.json..."
    $pending = Invoke-RestMethod -Uri "$WorkerUrl/api/v1/pending.json" -Method Get -Headers $headers
    if (-not $pending -or $pending.Count -eq 0) {
        Write-Host "No pending submissions."
        exit 0
    }
    $pending | Select-Object submissionId, name, author, version, filename, filesize, contact, submittedAtUtc | Format-Table -AutoSize
    Write-Host "Actions: -Action download -SubmissionId <id> | -Action approve -SubmissionId <id> | -Action reject -SubmissionId <id>"
    exit 0
}

if ($Action -eq "download") {
    $pending = Invoke-RestMethod -Uri "$WorkerUrl/api/v1/pending.json" -Method Get -Headers $headers
    $item = $pending | Where-Object { $_.submissionId -eq $SubmissionId } | Select-Object -First 1
    if (-not $item) { throw "Submission not found: $SubmissionId" }
    $outPath = Join-Path $OutDir $item.filename
    Write-Host "Downloading pending map to $outPath..."
    Invoke-WebRequest -Uri "$WorkerUrl/api/v1/pending/download?submissionId=$([Uri]::EscapeDataString($SubmissionId))" -Headers $headers -OutFile $outPath
    Write-Host "Downloaded: $outPath"
    exit 0
}

$body = @{ submissionId = $SubmissionId } | ConvertTo-Json
if ($Action -eq "reject") {
    Write-Host "Rejecting and deleting submission $SubmissionId..."
    $res = Invoke-RestMethod -Uri "$WorkerUrl/api/v1/reject" -Method Post -Headers $headers -ContentType "application/json" -Body $body
    Write-Host "Rejected and deleted: $($res.rejected)"
    exit 0
}

Write-Host "Approving submission $SubmissionId..."
$res = Invoke-RestMethod -Uri "$WorkerUrl/api/v1/approve" -Method Post -Headers $headers -ContentType "application/json" -Body $body
Write-Host "Approved and published: $($res.downloadUrl)"
