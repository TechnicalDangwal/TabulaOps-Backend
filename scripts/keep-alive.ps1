param(
    [string]$ApiUrl = "https://tabulaops-api.onrender.com/api/v1/health",
    [int]$IntervalSeconds = 600
)

Write-Host "Keeping alive: $ApiUrl (every ${IntervalSeconds}s). Press Ctrl+C to stop." -ForegroundColor Cyan

while ($true) {
    $timestamp = (Get-Date).ToUniversalTime().ToString("yyyy-MM-dd HH:mm:ss 'UTC'")
    try {
        $response = Invoke-WebRequest -Uri $ApiUrl -Method Get -TimeoutSec 60 -UseBasicParsing
        Write-Host "[$timestamp] GET $ApiUrl -> HTTP $($response.StatusCode)" -ForegroundColor Green
    } catch {
        $status = if ($_.Exception.Response) { [int]$_.Exception.Response.StatusCode } else { "ERR" }
        Write-Host "[$timestamp] GET $ApiUrl -> HTTP $status ($($_.Exception.Message))" -ForegroundColor Yellow
    }
    Start-Sleep -Seconds $IntervalSeconds
}
