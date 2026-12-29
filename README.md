# MY PHARMACY BILLING SYSTEM

**Offline-First Smart Pharmacy POS, Stock & Billing Management System for Nepal** (नेपालका औषधि पसलका लागि पूर्ण स्मार्ट बिलिङ तथा स्टक व्यवस्थापन एप)

## Key Features

- **Pink + White Responsive UI** — Mobile, Tablet, and Full-Screen Desktop with locked anti-auto-zoom inputs (`16px` mobile input floor, zero layout shifting).
- **100% Offline-First Local Database** — Native browser **IndexedDB** with ACID multi-store transactions + PWA Service Worker (`public/sw.js`), plus a zero-dependency **Node.js 22 SQLite WAL Main Server** (`server.js`).
- **Box / Strip / Tablet / Piece Conversion Engine** — Configurable per medicine (Strip optional for Syrups/Injections/Ointments), separate Box/Strip/Piece pricing, and **Mixed Quantity Sales** (`2 Box + 3 Strip + 5 Tablet`) with exact base-piece stock deduction.
- **Bilingual Nepal PAN / VAT Billing (Nepali + English Together)** —
  - **Classic Nepal Pink Bill Pad** (9-box PAN/VAT grid, `क्र.सं. / S.NO.`, `विवरण / Particulars`, `परिमाण / Qty.`, `दर / Rate`, `रकम / Amount (Rs. | Ps.)`, and **Amount in Words in both Nepali & English**).
  - **58mm & 80mm Thermal Receipts** with locked print margins, **Bluetooth ESC/POS**, **WebUSB ESC/POS**, **LAN/Wi-Fi TCP Port 9100**, System Print, and **PDF Download**.
- **Official Nepal Administrative Address System (100% Offline)** — Complete bundled bilingual dataset of all **7 Provinces, 77 Districts, 753 Local Levels, and 6,743 Wards**.
- **Bikram Sambat (BS) & AD Dual Calendar** — Accurate BS 2000–2099 <-> AD conversion and automatic Nepal Fiscal Year (`2083/84`) numbering.
- **POS Calculator with Persistent History** — Standard, Discount %, and VAT modes right inside POS without losing active bill cart data.
- **Bill History, Edit, IRD Credit Note Return & Immutable Audit Log** — Atomic stock recalculation on edits/returns/cancellations and non-deletable audit history.
- **Purchase, Supplier Ledger & Expiry/Stock Alerts** — Auto-stock increment on purchase, hard block on selling expired medicines, near-expiry/low-stock/out-of-stock alerts, stock adjustments, damaged records, and expired returns.
- **14 Complete Reports** — Daily/Monthly/Yearly Sales, Purchase, Profit, Stock Valuation, Medicine-wise Sales, Batch-wise Stock, Expiry, VAT, PAN Sales Register, Customer Due, Supplier Due, and Cash Closing — all exportable to **Excel (`.xlsx`)**, **PDF (`.pdf`)**, and **Print**.
- **Wi-Fi Local Network Sync** — PC as Main Server + Mobile/Tablet as Billing Clients over the same Wi-Fi with **QR Code Pairing**, Local IP connection, duplicate invoice prevention (`transactionId` + `invoiceNumber`), and conflict resolution.
- **Full Backup & Selective Restore** — Export to **ZIP (`.zip`)**, **Excel (`.xlsx`)**, and **JSON (`.json`)**, with dataset-level Selective Restore and mandatory **Automatic Pre-Restore Safety Backup**.
- **Android APK & Windows Desktop Ready** — Includes Capacitor config (`capacitor.config.json`) and Electron Windows builder (`electron/main.cjs`, `electron-builder.json`).

## Quick Start

### Prerequisites
- **Node.js 22+** (uses built-in `node:sqlite`, zero runtime npm dependencies!)
- **Bun** (for bundling TypeScript via `npm run build`)

### Build & Run
```bash
npm run build
npm start
```
The server starts on `http://localhost:8080` and prints your local **Wi-Fi LAN Sync URL** and **6-digit Pairing Code** so mobile/tablet billing terminals on the same Wi-Fi can connect immediately.

### Run Tests
```bash
npm test
```

### Android APK (Capacitor)
```bash
npm install @capacitor/core @capacitor/cli @capacitor/android
npx cap add android
npm run cap:sync
```

### Windows Desktop (.exe via Electron)
```bash
npm run desktop:build
```

### Automatic Windows Updates

In the desktop app, open **Settings → App Updates**:

- **Check online updates** checks the public GitHub Releases page and downloads a newer version automatically. The update installs when the app restarts. This option is for the installed Windows setup; portable builds use the offline ZIP.
- **Install update from ZIP** lets you install an official release ZIP without an internet connection. The ZIP must contain only the official Windows Setup installer; the app asks for confirmation before closing and starting it.

To publish a public desktop release:

1. Commit and push the final code.
2. Create and push a semantic version tag, for example `v1.0.1`.
3. GitHub Actions builds the Windows NSIS and portable installers, creates the offline update ZIP, and publishes them as a public GitHub release.

```bash
git tag v1.0.1
git push origin v1.0.1
```
