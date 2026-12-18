# Read local OS counters only. Keep VPN and physical interfaces separate.
[CmdletBinding()]
param(
    [ValidateRange(1, 3600)]
    [int]$Seconds = 10
)

function Get-KonturNetworkSample {
    $result = @{}
    foreach ($adapter in [System.Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces()) {
        if ($adapter.OperationalStatus -ne 'Up' -or $adapter.NetworkInterfaceType -eq 'Loopback') { continue }
        try {
            $stats = $adapter.GetIPStatistics()
            $result[$adapter.Id] = [pscustomobject]@{
                Name = $adapter.Name
                InBytes = $stats.BytesReceived
                OutBytes = $stats.BytesSent
            }
        } catch [System.Net.NetworkInformation.NetworkInformationException] {
            # Skip an adapter disconnected during this sample.
            continue
        }
    }
    return $result
}

$previous = Get-KonturNetworkSample
$timer = [System.Diagnostics.Stopwatch]::StartNew()
$last = 0.0
for ($i = 0; $i -lt $Seconds; $i++) {
    Start-Sleep -Seconds 1
    $current = Get-KonturNetworkSample
    $now = $timer.Elapsed.TotalSeconds
    foreach ($key in $current.Keys) {
        if (-not $previous.ContainsKey($key)) { continue }
        $down = $current[$key].InBytes - $previous[$key].InBytes
        $up = $current[$key].OutBytes - $previous[$key].OutBytes
        if ($down -lt 0 -or $up -lt 0) { continue }
        [pscustomobject]@{
            Second = [Math]::Round($now, 2)
            Adapter = $current[$key].Name
            InKiBps = [Math]::Round($down / ($now - $last) / 1024, 2)
            OutKiBps = [Math]::Round($up / ($now - $last) / 1024, 2)
        }
    }
    $previous = $current
    $last = $now
}
