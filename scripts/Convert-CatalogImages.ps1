param(
    [Parameter(Mandatory = $true)]
    [string]$InputDir,

    [string]$OutputDir = (Join-Path $PSScriptRoot "..\images"),

    [int]$MaxWidth = 1000,

    [int]$Quality = 84,

    [switch]$Crop4x5
)

$ErrorActionPreference = "Stop"

if (-not (Test-Path -LiteralPath $InputDir)) {
    Write-Error "InputDir not found: $InputDir"
    exit 1
}

if (-not (Test-Path -LiteralPath $OutputDir)) {
    New-Item -ItemType Directory -Path $OutputDir -Force | Out-Null
}

$tool = $null
$pythonExe = $null

if (Get-Command magick -ErrorAction SilentlyContinue) {
    $tool = "magick"
} elseif ((-not $Crop4x5) -and (Get-Command cwebp -ErrorAction SilentlyContinue)) {
    $tool = "cwebp"
} else {
    $pyCandidates = @(
        "P:\03_System_And_Tools\_SYSTEM_DO_NOT_TOUCH\venv\Scripts\python.exe",
        "P:\03_System_And_Tools\.venv\Scripts\python.exe",
        "P:\02_Portable_Apps\_RUNTIME\Python\python.exe",
        "C:\Python315\python.exe"
    )
    $sysPy = Get-Command python -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($sysPy) { $pyCandidates = @($sysPy.Source) + $pyCandidates }

    foreach ($cand in $pyCandidates) {
        if ($cand -and (Test-Path -LiteralPath $cand)) {
            & $cand -c "import PIL" 2>$null
            if ($LASTEXITCODE -eq 0) {
                $tool = "pillow"
                $pythonExe = $cand
                break
            }
        }
    }
}

if (-not $tool) {
    Write-Host "No WebP encoder found. Install one of:" -ForegroundColor Red
    Write-Host "  1) ImageMagick: winget install ImageMagick.ImageMagick"
    Write-Host "  2) Google WebP (cwebp): winget install Google.WebP"
    Write-Host "  3) Python Pillow: pip install pillow"
    exit 1
}

$files = Get-ChildItem -Path $InputDir -File | Where-Object { $_.Extension -match '^\.(png|jpg|jpeg|webp)$' }
if (-not $files) {
    Write-Host "No PNG/JPG/WEBP files found in $InputDir" -ForegroundColor Yellow
    exit 0
}

$results = @()
foreach ($f in $files) {
    $base = [System.IO.Path]::GetFileNameWithoutExtension($f.Name).ToLower()
    $outPath = Join-Path $OutputDir "$base.webp"
    $validName = $base -match '^[a-z0-9-]+-(front|back|detail)$'

    if ($tool -eq "magick") {
        $argsList = @($f.FullName, "-strip", "-resize", "${MaxWidth}x>")
        if ($Crop4x5) {
            $targetH = [int][math]::Round($MaxWidth * 1.25)
            $argsList = @($f.FullName, "-strip", "-background", "none", "-resize", "${MaxWidth}x${targetH}^", "-gravity", "center", "-extent", "${MaxWidth}x${targetH}")
        }
        $argsList += @("-quality", "$Quality", $outPath)
        & magick @argsList
    } elseif ($tool -eq "cwebp") {
        & cwebp -quiet -q $Quality -metadata none -resize $MaxWidth 0 $f.FullName -o $outPath
    } elseif ($tool -eq "pillow") {
        $cropFlag = if ($Crop4x5) { "1" } else { "0" }
        $pyCode = @"
import sys
from PIL import Image, ImageOps

src, dst, max_w, qual, crop_4x5 = sys.argv[1], sys.argv[2], int(sys.argv[3]), int(sys.argv[4]), sys.argv[5] == '1'
raw = ImageOps.exif_transpose(Image.open(src))
has_alpha = ('A' in raw.getbands())
im = raw.convert('RGBA')
w, h = im.size
if crop_4x5:
    tw = min(w, max_w)
    th = int(round(tw * 1.25))
    a = im.getchannel('A')
    corners = [a.getpixel((0, 0)), a.getpixel((w - 1, 0)), a.getpixel((0, h - 1)), a.getpixel((w - 1, h - 1))]
    if has_alpha and min(corners) < 16:
        # Transparent garment cutout: trim to garment silhouette and fit uniformly inside 88% of 4:5 canvas (never crop sleeves)
        bbox = a.point(lambda p: 255 if p > 12 else 0).getbbox()
        if bbox:
            im = im.crop(bbox)
        tw = max_w
        th = int(round(tw * 1.25))
        pad_w = int(round(tw * 0.88))
        pad_h = int(round(th * 0.88))
        im.thumbnail((pad_w, pad_h), Image.Resampling.LANCZOS)
        canvas = Image.new('RGBA', (tw, th), (0, 0, 0, 0))
        ox = (tw - im.width) // 2
        oy = (th - im.height) // 2
        canvas.paste(im, (ox, oy), im)
        im = canvas
    else:
        im = ImageOps.fit(im, (tw, th), method=Image.Resampling.LANCZOS, centering=(0.5, 0.5))
else:
    nw = min(w, max_w)
    nh = max(1, int(round(h * (nw / float(w)))))
    if (nw, nh) != (w, h):
        im = im.resize((nw, nh), Image.Resampling.LANCZOS)
im.save(dst, 'WEBP', quality=qual, method=6)
"@
        & $pythonExe -c $pyCode $f.FullName $outPath "$MaxWidth" "$Quality" $cropFlag
        if ($LASTEXITCODE -ne 0) { throw "Pillow WebP conversion failed on $($f.FullName)" }
    }

    $kb = if (Test-Path -LiteralPath $outPath) { [math]::Round((Get-Item -LiteralPath $outPath).Length / 1KB, 1) } else { 0 }
    $status = if ($validName -and $kb -gt 0) { "PASS" } else { "WARN (Check SKU-angle naming)" }
    $results += [PSCustomObject]@{
        File   = "$base.webp"
        SizeKB = $kb
        Status = $status
    }
}

$results | Format-Table -AutoSize
