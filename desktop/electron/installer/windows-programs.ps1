# Read only current-user Programs and Features UI namespace, not Win32_Product.
# Never output unrelated programs, invoke a verb or access the other user profiles.
$ErrorActionPreference = 'Stop'
$shell = New-Object -ComObject Shell.Application
$folder = $shell.NameSpace('shell:::{7b81be6a-ce2b-4676-a29e-eb907a5126c5}')
if ($null -eq $folder) {
    $folder = $shell.NameSpace(':::{7b81be6a-ce2b-4676-a29e-eb907a5126c5}')
}
if ($null -eq $folder) { throw 'Programs and Features namespace unavailable' }
$versionIndex = $null
for ($i=0; $i -lt 32; $i++) {
    try { $caption = $folder.GetDetailsOf($null,$i) } catch { continue }
    if ($caption -match '^(Product )?Version$') { $versionIndex=$i; break }
}
$matches = @()
foreach ($item in $folder.Items()) {
    if ($item.Name -cne 'Xiaosi-AgentPhone') { continue }
    $shownVersion = $null
    if ($null -ne $versionIndex) {
        $shownVersion = $folder.GetDetailsOf($item,$versionIndex)
    }
    $verbs = @($item.Verbs() | ForEach-Object {$_.Name} | Where-Object {$_})
    $hasUninstall = @($verbs | Where-Object {($_ -replace '&','') -match '^(Uninstall|Remove)(/Change)?$'}).Count -gt 0
    $matches += [PSCustomObject]@{
        name=[string]$item.Name
        version=[string]$shownVersion
        uninstallVerb=[bool]$hasUninstall
    }
}
ConvertTo-Json -InputObject @($matches) -Compress -Depth 3
