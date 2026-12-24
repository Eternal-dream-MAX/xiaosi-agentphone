# Read only current-user Programs and Features UI namespace, not Win32_Product.
# Never output unrelated programs, invoke a verb or access the other user profiles.
param([switch]$SelfTest)
$ErrorActionPreference = 'Stop'

# Only fixed stage markers; never print names of unrelated installed programs.
function Write-ProgramsStage([string]$Stage) {
    if (!$SelfTest) { [Console]::Error.WriteLine('Programs Shell stage: '+$Stage) }
}
function Get-XiaosiProgramRows($folder) {
    Write-ProgramsStage 'enumeration-start'
    $targetItems = @()
    foreach ($item in $folder.Items()) {
        # Enumerate names only, not detailed properties or verbs of other apps.
        if ($item.Name -ceq 'Xiaosi-AgentPhone') { $targetItems += $item }
    }
    Write-ProgramsStage 'enumeration-finished'
    if ($targetItems.Count -eq 0) { return @() }
    $versionIndex = $null
    # Programs and Features usually exposes Version after Name/Publisher/
    # Installed On/Size. Try these small known indexes first.
    $columnOrder = @(4,3,5,0,1,2) + @(6..31)
    Write-ProgramsStage 'version-captions-start'
    foreach ($i in $columnOrder) {
        try { $caption = $folder.GetDetailsOf($null,$i) } catch { continue }
        # Do not use PowerShell's -match; it rewrites the case-insensitive
        # automatic $Matches variable. Regex.IsMatch has no such side effect.
        if ([regex]::IsMatch([string]$caption,'^(Product )?Version$','IgnoreCase')) {
            $versionIndex=$i
            break
        }
    }
    Write-ProgramsStage 'version-captions-finished'
    $productRows = @()
    foreach ($item in $targetItems) {
        Write-ProgramsStage 'exact-product-details-start'
        $shownVersion = $null
        if ($null -ne $versionIndex) {
            $shownVersion = $folder.GetDetailsOf($item,$versionIndex)
        }
        $verbs = @($item.Verbs() | ForEach-Object {$_.Name} | Where-Object {$_})
        $hasUninstall = @($verbs | Where-Object {
            $verb = ([string]$_).Replace('&','').Trim()
            [regex]::IsMatch($verb,'^(Uninstall|Remove)(\s*/\s*Change)?$','IgnoreCase')
        }).Count -gt 0
        Write-ProgramsStage 'exact-product-details-finished'
        $productRows += [PSCustomObject]@{
            name=[string]$item.Name
            version=[string]$shownVersion
            uninstallVerb=[bool]$hasUninstall
        }
    }
    return $productRows
}

if ($SelfTest) {
    # Exercise the exact production row construction with only synthetic objects.
    # No COM startup, Windows account access, installation or registry access.
    function New-FakeProgram([string]$Name,[string]$Version,[string[]]$Commands) {
        $obj = [PSCustomObject]@{Name=$Name;Version=$Version;Commands=$Commands}
        $obj | Add-Member ScriptMethod Verbs {
            foreach ($command in $this.Commands) { [PSCustomObject]@{Name=$command} }
        }
        return $obj
    }
    function New-FakePrograms($Rows,[string[]]$Headers) {
        $obj = [PSCustomObject]@{Rows=@($Rows);Headers=$Headers}
        $obj | Add-Member ScriptMethod Items { return $this.Rows }
        $obj | Add-Member ScriptMethod GetDetailsOf {
            param($item,$col)
            if ($col -ge $this.Headers.Length) { return "" }
            if ($null -eq $item) { return $this.Headers[$col] }
            if ($this.Headers[$col] -eq 'Version' -or $this.Headers[$col] -eq 'Product Version') { return $item.Version }
            return $item.Name
        }
        return $obj
    }
    function Require($Condition,[string]$Label) {
        if (!$Condition) { throw "Programs and Features regression: $Label" }
    }
    $ok = New-FakeProgram 'Xiaosi-AgentPhone' '1.2.0' @('&Uninstall','Repair')
    $other = New-FakeProgram 'Other product' '1.2.0' @('Uninstall')
    $caseWrong = New-FakeProgram 'xiaosi-agentphone' '1.2.0' @('Uninstall')
    $blocked = New-FakeProgram 'Xiaosi-AgentPhone' '9.9.9' @('Repair','Uninstall Updates')
    $combined = New-FakeProgram 'Xiaosi-AgentPhone' '1.2.0' @('Uninstall / Change')
    $one = @(Get-XiaosiProgramRows (New-FakePrograms @($other,$ok,$caseWrong) @('Name','Version')))
    Require ($one.Count -eq 1 -and $one[0].version -ceq '1.2.0' -and $one[0].uninstallVerb) 'exact product/normal uninstall'
    $negative = @(Get-XiaosiProgramRows (New-FakePrograms @($blocked) @('Name','Version')))
    Require ($negative.Count -eq 1 -and $negative[0].version -ceq '9.9.9' -and !$negative[0].uninstallVerb) 'wrong version/verb preserved for rejection'
    $duplicates = @(Get-XiaosiProgramRows (New-FakePrograms @($ok,$combined) @('Name','Product Version')))
    Require ($duplicates.Count -eq 2 -and $duplicates[0].uninstallVerb -and $duplicates[1].uninstallVerb) 'duplicates retained; combined verb supported'
    $empty = @(Get-XiaosiProgramRows (New-FakePrograms @($other,$caseWrong) @('Name','Version')))
    Require ($empty.Count -eq 0 -and (ConvertTo-Json -InputObject @($empty) -Compress) -ceq '[]') 'empty JSON list and unrelated rows excluded'
    $noVersion = @(Get-XiaosiProgramRows (New-FakePrograms @($ok) @('Name','Publisher')))
    Require ($noVersion.Count -eq 1 -and $noVersion[0].version -ceq '') 'missing version retained for rejection'
    Write-Output 'Programs and Features PowerShell regression passed: 5 synthetic scenarios'
    exit 0
}

Write-ProgramsStage 'namespace-start'
$shell = New-Object -ComObject Shell.Application
$folder = $shell.NameSpace('shell:::{7b81be6a-ce2b-4676-a29e-eb907a5126c5}')
if ($null -eq $folder) {
    $folder = $shell.NameSpace(':::{7b81be6a-ce2b-4676-a29e-eb907a5126c5}')
}
if ($null -eq $folder) { throw 'Programs and Features namespace unavailable' }
Write-ProgramsStage 'namespace-finished'
$programRows = @(Get-XiaosiProgramRows $folder)
Write-ProgramsStage 'result-ready'
ConvertTo-Json -InputObject @($programRows) -Compress -Depth 3
