param(
    [Parameter(Mandatory = $true)][string]$Token,
    [string]$SubmissionId = "",
    [string]$WorkerUrl = "https://sker-workshop-api.fuclu-jd.workers.dev"
)

$ErrorActionPreference = "Stop"
$headers = @{ Authorization = "Bearer $Token" }

if ([string]::IsNullOrWhiteSpace($SubmissionId)) {
    Write-Host "Fetching pending creator submissions from $WorkerUrl/api/v1/pending.json..."
    $pending = Invoke-RestMethod -Uri "$WorkerUrl/api/v1/pending.json" -Method Get -Headers $headers
    if (-not $pending -or $pending.Count -eq 0) {
        Write-Host "No pending submissions."
        exit 0
    }
    $pending | Select-Object submissionId, name, author, version, filename, filesize, contact, submittedAtUtc | Format-Table -AutoSize
    Write-Host "Run again with -SubmissionId <id> to approve and publish a map to R2."
    exit 0
}

Write-Host "Approving submission $SubmissionId..."
$body = @{ submissionId = $SubmissionId } | ConvertTo-Json
$res = Invoke-RestMethod -Uri "$WorkerUrl/api/v1/approve" -Method Post -Headers $headers -ContentType "application/json" -Body $body
Write-Host "Approved and published: $($res.downloadUrl)"
