#Requires -Version 5.1
Set-StrictMode -Version 2.0
$ErrorActionPreference = "Stop"

$repositoryRoot = $PSScriptRoot
$logFile = Join-Path $repositoryRoot "pipeline.log"

function Write-PipelineLog {
    param([string]$Message)
    $timestamp = [DateTimeOffset]::Now.ToString("o")
    Add-Content -LiteralPath $logFile -Encoding UTF8 -Value "$timestamp $Message"
}

function Invoke-LocalPipelineStep {
    param([string]$Name, [string[]]$Arguments)
    Write-PipelineLog "$Name START"

    $startInfo = New-Object System.Diagnostics.ProcessStartInfo
    $startInfo.FileName = $nodeExe
    # All arguments are fixed flags and script basenames defined below.
    $startInfo.Arguments = $Arguments -join " "
    $startInfo.WorkingDirectory = $repositoryRoot
    $startInfo.UseShellExecute = $false
    $startInfo.CreateNoWindow = $true
    $startInfo.RedirectStandardOutput = $true
    $startInfo.RedirectStandardError = $true

    $stepProcess = New-Object System.Diagnostics.Process
    $stepProcess.StartInfo = $startInfo
    try {
        if (-not $stepProcess.Start()) {
            throw "NATIVE_PROCESS_NOT_STARTED"
        }
        # Drain both pipes concurrently, without logging process output.
        $stdoutDrain = $stepProcess.StandardOutput.BaseStream.CopyToAsync([System.IO.Stream]::Null)
        $stderrDrain = $stepProcess.StandardError.BaseStream.CopyToAsync([System.IO.Stream]::Null)
        $stepProcess.WaitForExit()
        [void]$stdoutDrain.GetAwaiter().GetResult()
        [void]$stderrDrain.GetAwaiter().GetResult()
        $exitCode = $stepProcess.ExitCode
        Write-PipelineLog "$Name EXIT_CODE=$exitCode"
        return $exitCode
    }
    finally {
        $stepProcess.Dispose()
    }
}

try {
    $nodeExe = Get-Command node.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1 -ExpandProperty Source
    $steps = @(
        @{ Name = "SELECT_PRODUCTS"; Arguments = @("--env-file-if-exists=.env", "select-products.js") }
        @{ Name = "GENERATE_SITE"; Arguments = @("--env-file-if-exists=.env", "generate-site.js") }
        @{ Name = "BUILD_SOCIAL_DRAFT"; Arguments = @("generate-social-posts.js") }
    )

    foreach ($step in $steps) {
        $exitCode = Invoke-LocalPipelineStep -Name $step.Name -Arguments $step.Arguments
        if ($exitCode -ne 0) {
            [Console]::Error.WriteLine("$($step.Name) FAILED ($exitCode)")
            exit $exitCode
        }
    }

    Write-PipelineLog "LOCAL_PREPARATION_COMPLETE"
}
catch {
    [Console]::Error.WriteLine("LOCAL_PREPARATION_FAILED")
    exit 1
}
exit 0
