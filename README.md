# OMERTA 3039 mobile catalog application

The OMERTA 3039 catalog is a zero-dependency progressive web application (PWA)
for browsing Drop 01 garments (`Shirts`, `Hoodies`, and `Sets`), inspecting
flat-lay measurements, building a Claim List with automatic tee bundle pricing,
and sending pre-formatted SMS or Instagram DM inquiries.

## Architecture and mobile features

This section summarizes the runtime files included in `omerta-3039-catalog/`.

- `index.html`: Single-file catalog UI, Fit Finder, split-size Set selector,
  Tee Bundle engine (`1/$40`, `2/$70`, `3/$99`), touch swipe gestures across
  `FRONT / BACK / DETAIL` views, and Owner Ops Console (triple-click the footer
  `MMMXXXIX` mark or append `?owner=1`).
- `manifest.webmanifest` and `sw.js`: Standalone mobile install manifest and
  offline service worker with network-first Google Sheets CSV sync and cached
  WebP assets.
- `images/`: PWA icons (`icon-192.png`, `icon-512.png`, `apple-touch-icon.png`),
  OpenGraph preview (`og-preview.jpg`), and garment `.webp` slots. When a `.webp`
  photo is absent, the catalog renders an inline Studio SVG garment silhouette.
- `scripts/Convert-CatalogImages.ps1`: Batch WebP converter (supports
  ImageMagick, `cwebp`, or Python Pillow) with exact `4:5` center-crop framing.
- `tests/verify_catalog.mjs`: Automated Node.js verification suite covering QR
  ISO/IEC 18004 round-trip decoding, bundle pricing, CSV parsing, XSS escaping,
  PWA asset integrity, and `4:5` image conversion.

## Update configuration and live inventory

Follow these steps to connect your live contact channels and Google Sheet.

1. Open `index.html` and locate `const CONFIG` inside `<script>`.
2. Set `smsPhone`, `instagramHandle`, `siteUrl`, and `googleSheetCsvUrl`.
3. Import `inventory-template.csv` into Google Sheets, select **File > Share >
   Publish to web > Comma-separated values (.csv)**, and paste the URL into
   `CONFIG.googleSheetCsvUrl`.
4. Edit `INVENTORY` in `index.html` to update the offline fallback stock table.

## Convert garment photos to 4:5 WebP

Drop raw PNG or JPG photos named `[sku]-front`, `[sku]-back`, and `[sku]-detail`
(for example, `omr-01-set-front.jpg`) into a source folder, then run:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\Convert-CatalogImages.ps1 -InputDir "C:\path\to\raw-photos" -Crop4x5
```

## Run automated verification

Run the verification suite with Node.js to validate every catalog subsystem:

```powershell
node .\tests\verify_catalog.mjs
```

## Complete the Fit affiliate links

The catalog includes a data-driven **Complete the Fit** strip backed by
`COMPLETE_THE_FIT_LINKS` in `index.html`. Leave the array empty until CJ
Affiliate advertisers approve your account; the **Zero-Dead-Links Guard** keeps
the entire section hidden whenever zero valid entries exist.

Each entry uses the shape:

```js
{
  title: "Heavyweight Crew Socks",
  retailer: "Approved Retailer",
  url: "https://www.anrdoezrs.net/click-PID-AID",
  note: "Optional fit note (no discounts, prices, or promo claims)"
}
```

Every entry must have a valid `https://` deep link URL (non-placeholder,
non-local, non-`omerta3039.shop`, no credentials) plus non-empty `title` and
`retailer` fields. Rendered links use `target="_blank"` and
`rel="sponsored noopener noreferrer"` alongside an inline FTC disclosure.

## Cloudflare Pages routing and offline support

- `404.html`: Root 404 page with root-absolute links so Cloudflare Pages returns
  HTTP 404 for unknown URLs instead of serving `index.html`.
- `offline.html` and `sw.js` (`v15`): Pre-caches extensionless `/privacy` and
  `/offline` routes, avoids caching redirected responses, and serves `/offline`
  when a navigation request is uncached and offline.

## Deploy to static hosting

Drag and drop the `omerta-3039-catalog/` directory onto **Netlify Drop**
(`https://app.netlify.com/drop`) or **Cloudflare Pages** to publish over HTTPS
with full PWA install and offline support.
