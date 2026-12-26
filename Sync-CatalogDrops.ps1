<#
.SYNOPSIS
    1-Click Web Mockup Sync for the OMERTA 3039 PWA catalog.

.DESCRIPTION
    Scans exported SKU folders under D:\_MOCKUPS\Web_Mockups (or -SourceRoot),
    copies .webp views (front, back, detail) into images\ with lowercase filenames,
    non-destructively merges SKU metadata into catalog.json (UTF-8 without BOM),
    and runs tests\verify_catalog.mjs as an automated release gate.

.PARAMETER SourceRoot
    Root directory containing exported <SKU> folders with product.json manifests.
    Defaults to "D:\_MOCKUPS\Web_Mockups".

.PARAMETER Sku
    Optional single SKU folder to sync (e.g., "OMR-08-TEE"). If omitted, scans all
    immediate subdirectories and skips "_unassigned".

.PARAMETER DryRun
    Preview all image copies and catalog.json updates without writing any files.

.PARAMETER Deploy
    Only after tests\verify_catalog.mjs passes, displays git status and prompts
    explicitly before running git push or Netlify deploy.
#>
[CmdletBinding()]
param(
    [string]$SourceRoot = "D:\_MOCKUPS\Web_Mockups",
    [string]$Sku = "",
    [switch]$DryRun,
    [switch]$Deploy
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$RepoRoot = $PSScriptRoot
$ImagesDir = Join-Path $RepoRoot "images"
$CatalogJsonPath = Join-Path $RepoRoot "catalog.json"
$VerifyScriptPath = Join-Path $RepoRoot "tests\verify_catalog.mjs"
$AllowedViews = @("front", "back", "detail")

function Write-Utf8NoBom {
    param(
        [Parameter(Mandatory = $true)][string]$Path,
        [Parameter(Mandatory = $true)][string]$Content
    )
    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllText($Path, $Content, $utf8NoBom)
}

function Format-CleanJson {
    param(
        [Parameter(Mandatory = $true)]$Data
    )
    $raw = ConvertTo-Json -InputObject $Data -Depth 10
    $lines = $raw -split "`r?`n"
    $formatted = foreach ($line in $lines) {
        if ($line -match '^(\s+)(.*)$') {
            $spaces = $matches[1].Length
            $indent = " " * [int]($spaces / 2)
            $indent + $matches[2]
        } else {
            $line
        }
    }
    return (($formatted -join "`n") + "`n")
}

function Get-GarmentDefaults {
    param([string]$GarmentType)
    $code = if ($GarmentType) { $GarmentType.Trim().ToUpperInvariant() } else { "TEE" }
    switch ($code) {
        "TEE" { return @{ category = "shirts";  preset = "TEE_240";       label = "Tees" } }
        "HDY" { return @{ category = "hoodies"; preset = "HOODIE_400";    label = "Hoodies" } }
        "CRW" { return @{ category = "hoodies"; preset = "HOODIE_400";    label = "Crewnecks" } }
        "SET" { return @{ category = "sets";    preset = "SET_400";       label = "Sets" } }
        "SHT" { return @{ category = "sets";    preset = "CARGO_UTILITY"; label = "Shorts" } }
        "SWP" { return @{ category = "sets";    preset = "CARGO_UTILITY"; label = "Sweatpants" } }
        default { return @{ category = "shirts"; preset = "TEE_240";      label = "Tees" } }
    }
}

function Get-PropValue {
    param(
        $Obj,
        [string]$Name
    )
    if ($null -eq $Obj) { return $null }
    if ($Obj -is [System.Collections.IDictionary]) {
        if ($Obj.Contains($Name)) { return $Obj[$Name] }
        return $null
    }
    $prop = $Obj.PSObject.Properties[$Name]
    if ($null -ne $prop) { return $prop.Value }
    return $null
}

function Resolve-ViewWebpSource {
    param(
        [string]$SkuFolder,
        [string]$SkuCode,
        [string]$ViewName,
        $Manifest
    )
    $candidates = New-Object System.Collections.Generic.List[string]

    $viewsObj = Get-PropValue -Obj $Manifest -Name "views"
    if ($null -ne $viewsObj) {
        $viewRec = Get-PropValue -Obj $viewsObj -Name $ViewName
        if ($null -ne $viewRec) {
            $webpName = Get-PropValue -Obj $viewRec -Name "webp"
            if ($webpName -and $webpName.ToLowerInvariant().EndsWith(".webp")) {
                $candidates.Add((Join-Path $SkuFolder $webpName))
            }
        }
    }

    $imagesObj = Get-PropValue -Obj $Manifest -Name "images"
    if ($null -ne $imagesObj) {
        $imgName = Get-PropValue -Obj $imagesObj -Name $ViewName
        if ($imgName -and $imgName.ToLowerInvariant().EndsWith(".webp")) {
            $candidates.Add((Join-Path $SkuFolder $imgName))
        }
    }

    $candidates.Add((Join-Path $SkuFolder ("{0}-{1}.webp" -f $SkuCode, $ViewName)))
    $candidates.Add((Join-Path $SkuFolder ("{0}-{1}.webp" -f $SkuCode.ToLowerInvariant(), $ViewName)))

    foreach ($cand in $candidates) {
        if ($cand -and (Test-Path -LiteralPath $cand -PathType Leaf)) {
            return (Get-Item -LiteralPath $cand)
        }
    }
    return $null
}

function Convert-CatalogEntryToOrdered {
    param($Entry)
    $ordered = [ordered]@{}
    foreach ($p in $Entry.PSObject.Properties) {
        if ($p.Name -eq "stock" -and $null -ne $p.Value) {
            $stockMap = [ordered]@{}
            foreach ($sp in $p.Value.PSObject.Properties) {
                $stockMap[$sp.Name] = $sp.Value
            }
            $ordered["stock"] = $stockMap
        } elseif ($p.Name -eq "images" -and $null -ne $p.Value) {
            $imgMap = [ordered]@{}
            foreach ($ip in $p.Value.PSObject.Properties) {
                $imgMap[$ip.Name] = $ip.Value
            }
            $ordered["images"] = $imgMap
        } elseif ($p.Name -eq "reviews" -and $null -ne $p.Value) {
            $ordered["reviews"] = @($p.Value)
        } else {
            $ordered[$p.Name] = $p.Value
        }
    }
    return $ordered
}

Write-Host "=== OMERTA 3039 // Sync-CatalogDrops ===" -ForegroundColor Cyan
Write-Host ("SourceRoot : {0}" -f $SourceRoot)
Write-Host ("RepoRoot   : {0}" -f $RepoRoot)
if ($DryRun) {
    Write-Host "Mode       : DRY RUN (no files will be modified)" -ForegroundColor Yellow
}

# 1. Validate SourceRoot
if (-not (Test-Path -LiteralPath $SourceRoot -PathType Container)) {
    Write-Host ""
    Write-Host ("[WARN] SourceRoot not found: {0}" -f $SourceRoot) -ForegroundColor Yellow
    Write-Host "Nothing to sync. Export web mockups first or pass -SourceRoot <path>." -ForegroundColor Yellow
    exit 0
}

# Ensure images directory exists (unless DryRun)
if (-not (Test-Path -LiteralPath $ImagesDir -PathType Container)) {
    if ($DryRun) {
        Write-Host ("[DRY-RUN] Would create images directory: {0}" -f $ImagesDir) -ForegroundColor DarkYellow
    } else {
        New-Item -ItemType Directory -Path $ImagesDir -Force | Out-Null
    }
}

# Discover target SKU folders
$skuFolders = New-Object System.Collections.Generic.List[System.IO.DirectoryInfo]
if ($Sku -and $Sku.Trim().Length -gt 0) {
    $singleDir = Join-Path $SourceRoot $Sku.Trim()
    if (-not (Test-Path -LiteralPath $singleDir -PathType Container)) {
        Write-Host ("[WARN] Requested SKU folder not found: {0}" -f $singleDir) -ForegroundColor Yellow
        exit 0
    }
    $skuFolders.Add((Get-Item -LiteralPath $singleDir))
} else {
    $dirs = Get-ChildItem -LiteralPath $SourceRoot -Directory | Sort-Object Name
    foreach ($d in $dirs) {
        if ($d.Name.Equals("_unassigned", [System.StringComparison]::OrdinalIgnoreCase)) {
            continue
        }
        $manifestPath = Join-Path $d.FullName "product.json"
        if (-not (Test-Path -LiteralPath $manifestPath -PathType Leaf)) {
            Write-Host ("[SKIP] {0} (missing product.json)" -f $d.Name) -ForegroundColor DarkGray
            continue
        }
        $skuFolders.Add($d)
    }
}

if ($skuFolders.Count -eq 0) {
    Write-Host ""
    Write-Host "[INFO] No valid SKU folders with product.json found under SourceRoot." -ForegroundColor Yellow
    exit 0
}

# Load existing catalog.json
$catalogItems = New-Object System.Collections.Generic.List[object]
if (Test-Path -LiteralPath $CatalogJsonPath -PathType Leaf) {
    $rawCatalog = Get-Content -LiteralPath $CatalogJsonPath -Raw -Encoding UTF8
    if ($rawCatalog -and $rawCatalog.Trim().Length -gt 0) {
        $parsedCatalog = ConvertFrom-Json -InputObject $rawCatalog
        foreach ($item in @($parsedCatalog)) {
            if ($null -ne $item) {
                $catalogItems.Add((Convert-CatalogEntryToOrdered -Entry $item))
            }
        }
    }
}

$summaryRows = New-Object System.Collections.Generic.List[object]
$missingPriceSkus = New-Object System.Collections.Generic.List[string]
$catalogModified = $false

foreach ($folder in $skuFolders) {
    $manifestPath = Join-Path $folder.FullName "product.json"
    if (-not (Test-Path -LiteralPath $manifestPath -PathType Leaf)) {
        Write-Host ("[SKIP] {0} (missing product.json)" -f $folder.Name) -ForegroundColor DarkGray
        continue
    }

    try {
        $manifestRaw = Get-Content -LiteralPath $manifestPath -Raw -Encoding UTF8
        $manifest = ConvertFrom-Json -InputObject $manifestRaw
    } catch {
        Write-Host ("[ERROR] Failed to parse {0}: {1}" -f $manifestPath, $_.Exception.Message) -ForegroundColor Red
        exit 1
    }

    $skuCode = (Get-PropValue -Obj $manifest -Name "sku")
    if (-not $skuCode) { $skuCode = $folder.Name }
    $skuCode = $skuCode.Trim().ToUpperInvariant()
    $skuLower = ($skuCode.ToLowerInvariant() -replace '[^a-z0-9-]', '')

    $titleVal = (Get-PropValue -Obj $manifest -Name "title")
    if (-not $titleVal) { $titleVal = $skuCode }
    $titleVal = $titleVal.Trim()

    $garmentType = (Get-PropValue -Obj $manifest -Name "garmentType")
    if (-not $garmentType) { $garmentType = "TEE" }

    # 2. Sync .webp assets only (never copy .png)
    $syncedViews = New-Object System.Collections.Generic.List[string]
    $viewRelPaths = [ordered]@{}

    foreach ($view in $AllowedViews) {
        $srcFile = Resolve-ViewWebpSource -SkuFolder $folder.FullName -SkuCode $skuCode -ViewName $view -Manifest $manifest
        if ($null -eq $srcFile) {
            continue
        }

        $destFileName = "{0}-{1}.webp" -f $skuLower, $view
        $destFullPath = Join-Path $ImagesDir $destFileName
        $relWebPath = "./images/{0}" -f $destFileName
        $viewRelPaths[$view] = $relWebPath

        $needsCopy = $true
        if (Test-Path -LiteralPath $destFullPath -PathType Leaf) {
            $dstFile = Get-Item -LiteralPath $destFullPath
            if (($dstFile.Length -eq $srcFile.Length) -and ($dstFile.LastWriteTimeUtc -ge $srcFile.LastWriteTimeUtc)) {
                $needsCopy = $false
            }
        }

        if ($needsCopy) {
            if ($DryRun) {
                Write-Host ("  [WOULD COPY] {0} -> images\{1}" -f $srcFile.Name, $destFileName) -ForegroundColor Cyan
            } else {
                Copy-Item -LiteralPath $srcFile.FullName -Destination $destFullPath -Force
                Write-Host ("  [COPIED]     {0} -> images\{1}" -f $srcFile.Name, $destFileName) -ForegroundColor Green
            }
            $syncedViews.Add(("{0}*" -f $view))
        } else {
            Write-Host ("  [UNCHANGED]  images\{0}" -f $destFileName) -ForegroundColor DarkGray
            $syncedViews.Add($view)
        }
    }

    # 3. Non-destructive merge into catalog.json
    $existingIdx = -1
    for ($i = 0; $i -lt $catalogItems.Count; $i += 1) {
        $candSku = $catalogItems[$i]["sku"]
        if ($candSku -and $candSku.Equals($skuCode, [System.StringComparison]::OrdinalIgnoreCase)) {
            $existingIdx = $i
            break
        }
    }

    $catStatus = "UPDATED"
    if ($existingIdx -ge 0) {
        $entry = $catalogItems[$existingIdx]
        $entryChanged = $false

        if ($entry["name"] -ne $titleVal) {
            $entry["name"] = $titleVal
            $entryChanged = $true
        }

        if ($viewRelPaths.Count -gt 0) {
            if (-not $entry.Contains("images") -or $null -eq $entry["images"]) {
                $entry["images"] = [ordered]@{}
                $entryChanged = $true
            }
            foreach ($vk in $viewRelPaths.Keys) {
                if (-not $entry["images"].Contains($vk) -or $entry["images"][$vk] -ne $viewRelPaths[$vk]) {
                    $entry["images"][$vk] = $viewRelPaths[$vk]
                    $entryChanged = $true
                }
            }
        }

        if ($entryChanged) {
            $catalogModified = $true
            $catStatus = "UPDATED"
        } else {
            $catStatus = "UNCHANGED"
        }

        if (-not $entry.Contains("price") -or $null -eq $entry["price"] -or ([string]$entry["price"]).Trim().Length -eq 0) {
            $missingPriceSkus.Add($skuCode)
        }
    } else {
        $defaults = Get-GarmentDefaults -GarmentType $garmentType
        $newEntry = [ordered]@{
            sku       = $skuCode
            name      = $titleVal
            category  = $defaults.category
            preset    = $defaults.preset
            colorway  = "Obsidian Black"
            price     = $null
            stock     = [ordered]@{
                S     = 0
                M     = 0
                L     = 0
                XL    = 0
                "2XL" = 0
            }
            placement = "OMERTA 3039 front hit / MMMXXXIX back hit / Zero sleeve hits"
        }
        if ($viewRelPaths.Count -gt 0) {
            $newEntry["images"] = $viewRelPaths
        }
        $catalogItems.Add($newEntry)
        $catalogModified = $true
        $catStatus = "NEW"
        $missingPriceSkus.Add($skuCode)
    }

    $viewsSummary = if ($syncedViews.Count -gt 0) { ($syncedViews -join ", ") } else { "(none)" }
    $summaryRows.Add([PSCustomObject]@{
        SKU            = $skuCode
        Title          = $titleVal
        "Views Synced" = $viewsSummary
        "Catalog Status" = $catStatus
        "Verify Result"  = if ($DryRun) { "SKIPPED (DryRun)" } else { "PENDING" }
    })
}

# Write catalog.json as UTF-8 without BOM
if ($catalogModified) {
    if ($DryRun) {
        Write-Host ""
        Write-Host ("[DRY-RUN] Would update {0} ({1} total SKUs)" -f $CatalogJsonPath, $catalogItems.Count) -ForegroundColor DarkYellow
    } else {
        $jsonOut = Format-CleanJson -Data @($catalogItems.ToArray())
        Write-Utf8NoBom -Path $CatalogJsonPath -Content $jsonOut
        Write-Host ""
        Write-Host ("[SAVED] Updated {0} (UTF-8 without BOM, {1} total SKUs)" -f $CatalogJsonPath, $catalogItems.Count) -ForegroundColor Green
    }
}

# 4. Automated Verification Gate
$verifyResultLabel = "SKIPPED (DryRun)"
if (-not $DryRun) {
    Write-Host ""
    Write-Host "Running verification gate: node tests/verify_catalog.mjs ..." -ForegroundColor Cyan
    if (-not (Test-Path -LiteralPath $VerifyScriptPath -PathType Leaf)) {
        Write-Host ("[FAIL] Verification script not found: {0}" -f $VerifyScriptPath) -ForegroundColor Red
        exit 1
    }

    Push-Location $RepoRoot
    try {
        & node $VerifyScriptPath
        $verifyExit = $LASTEXITCODE
    } finally {
        Pop-Location
    }

    if ($verifyExit -ne 0) {
        $verifyResultLabel = "FAIL (exit $verifyExit)"
        foreach ($row in $summaryRows) { $row."Verify Result" = $verifyResultLabel }
        Write-Host ""
        $summaryRows | Format-Table -AutoSize
        Write-Host "[HALT] verify_catalog.mjs failed. Deploy blocked." -ForegroundColor Red
        exit $verifyExit
    }

    $verifyResultLabel = "PASS"
    foreach ($row in $summaryRows) { $row."Verify Result" = $verifyResultLabel }
}

# Print summary table
Write-Host ""
Write-Host "=== Sync Summary ===" -ForegroundColor Cyan
$summaryRows | Format-Table -AutoSize

if ($missingPriceSkus.Count -gt 0) {
    Write-Host ("[ACTION REQUIRED] Set 'price' in catalog.json before deploying for: {0}" -f ($missingPriceSkus -join ", ")) -ForegroundColor Yellow
}

# 5. Safe-by-Default Deploy (only when -Deploy is explicitly passed and not -DryRun)
if ($Deploy) {
    if ($DryRun) {
        Write-Host "[DRY-RUN] -Deploy ignored during DryRun." -ForegroundColor Yellow
        exit 0
    }

    Write-Host ""
    Write-Host "=== Deploy Pre-Flight (git status) ===" -ForegroundColor Cyan
    Push-Location $RepoRoot
    try {
        & git status --short
        Write-Host ""
        $confirmPush = Read-Host "Commit/push or deploy to Netlify now? Type 'DEPLOY' to proceed, or press Enter to cancel"
        if ($confirmPush -eq "DEPLOY") {
            if (Get-Command netlify -ErrorAction SilentlyContinue) {
                Write-Host "Running: netlify deploy --prod --dir ." -ForegroundColor Cyan
                & netlify deploy --prod --dir .
                if ($LASTEXITCODE -ne 0) {
                    Write-Host "[ERROR] Netlify deploy failed." -ForegroundColor Red
                    exit $LASTEXITCODE
                }
            } else {
                Write-Host "Netlify CLI not installed. Checking git push..." -ForegroundColor Yellow
                & git push
                if ($LASTEXITCODE -ne 0) {
                    Write-Host "[ERROR] git push failed." -ForegroundColor Red
                    exit $LASTEXITCODE
                }
            }
        } else {
            Write-Host "Deploy cancelled by user." -ForegroundColor Yellow
        }
    } finally {
        Pop-Location
    }
}

exit 0
