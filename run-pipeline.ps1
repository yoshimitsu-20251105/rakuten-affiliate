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

    # Keep native output separate from stage status. Windows PowerShell 5.1 can
    # treat redirected native stderr as a PowerShell error.
    $stdoutPath = $null
    $stderrPath = $null
    try {
        $stdoutPath = [System.IO.Path]::GetTempFileName()
        $stderrPath = [System.IO.Path]::GetTempFileName()
        $stepProcess = Start-Process -FilePath $nodeExe -ArgumentList $Arguments -WorkingDirectory $repositoryRoot -NoNewWindow -Wait -PassThru -RedirectStandardOutput $stdoutPath -RedirectStandardError $stderrPath
        $exitCode = $stepProcess.ExitCode
        if ($null -eq $exitCode) {
            throw "NATIVE_EXIT_CODE_UNAVAILABLE"
        }
        Write-PipelineLog "$Name EXIT_CODE=$exitCode"
        return $exitCode
    }
    finally {
        foreach ($path in @($stdoutPath, $stderrPath)) {
            if ($null -ne $path) {
                Remove-Item -LiteralPath $path -Force -ErrorAction SilentlyContinue
            }
        }
    }
}

try {
    $nodeExe = (Get-Command node.exe -CommandType Application -ErrorAction Stop).Source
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
