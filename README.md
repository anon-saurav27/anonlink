# AnonLink v1.2

**AnonLink** is a private, LAN-first **group chat, notes, date-organized photo/video gallery, and unlimited-size file & folder transfer** app. One device acts as the **Server** (e.g., your Windows PC at `192.168.1.68:8787`), sets the **Group Name & Password**, and stores everything inside **one single folder (`AnonLink-Data/`)** organized into clean subfolders. Other phones/PCs on the same Wi-Fi join as **Clients**.

---

## Features (v1.2)

- **Android "Share to AnonLink":** Share photos, videos, links, text, or any file directly from Gallery, Chrome, WhatsApp, or Files → **Share → AnonLink** straight to your active server.
- **True Resumable Uploads (No Size Limit):** Multi-GB uploads resume automatically from the last saved 8 MB chunk after Wi-Fi drops, refreshes, or server restarts.
- **1-Tap Copy, Clickable Links & Clipboard Sync:** Always-visible **Copy** button on every message, auto-linkified clickable URLs in chat & notes, and 1-tap **Paste & Send Clipboard** button (desktop toolbar & mobile `+` sheet).
- **Multi-Select Batch Actions:** Tap **Select** to pick multiple photos, files, folders, or messages and **Download Selected as ZIP** (streaming, zero RAM bloat) or **Delete Selected** in one tap.
- **Fast Cached Thumbnails & Inline PDF Preview:** Lightweight 420px cached JPEG thumbnails keep Gallery scrolling instant on Wi-Fi, plus inline PDF and text previews in the swipeable Lightbox.
- **Server vs Client Group Auth:** Clearly shows **`SERVER`** vs **`CLIENT`** badges and LAN IPs. Only the Server device can create/change/remove the Group Password, edit the Group Name, or kick clients.
- **Universal Offline UI:** Zero external CDN links, compatible with desktop browsers and Android WebView API 26–36, with full light/dark/system theme support.

---

## Single Server Folder Structure (`AnonLink-Data/`)

```text
AnonLink-Data/
├── index.json      # Group config, password hash, metadata index
├── chats/          # Daily chat logs (YYYY-MM-DD.json & readable .txt)
├── notes/          # Real Markdown notes (YYYY-MM-DD/*.md)
├── images/         # Photos organized by date (YYYY-MM-DD/*)
├── videos/         # Videos organized by date (YYYY-MM-DD/*)
├── audio/          # Audio files organized by date (YYYY-MM-DD/*)
├── files/          # All other file types, no size limit (YYYY-MM-DD/*)
├── folders/        # Uploaded folders keeping nested subfolders (YYYY-MM-DD/*)
├── .thumbs/        # Cached 420px JPEG thumbnails for fast Gallery loading
└── .tmp/           # Resumable chunk upload staging (.part + .meta.json)
```

---

## Quick Start

### Windows PC Desktop App (`dist/AnonLink.exe`)
Run **[dist/AnonLink.exe](dist/AnonLink.exe)** for a **native Windows desktop app** (WinForms + embedded WebView2) owned directly by `AnonLink.exe`:
- **Pin to Taskbar keeps the AnonLink Cobalt-Blue icon permanently** (does not depend on or switch to Microsoft Edge!)
- Auto-starts the AnonLink LAN server silently in the background (or attaches if already running)
- Closing the window minimizes to the **Windows System Tray** so LAN clients stay connected
- Right-click the tray icon to **Open AnonLink**, **Copy LAN URL**, **Open Storage Folder (`AnonLink-Data`)**, toggle **Start with Windows**, **Create Desktop & Start Menu Shortcuts**, **Restart Server**, or **Quit**

Or launch via script:
Double-click **`start-anonlink.bat`** or run:
```sh
npm start
```
Open `http://localhost:8787` on the Server PC (Admin), or `http://<LAN-IP>:8787` (or scan the QR code) on phones/PCs on the same Wi-Fi.

### macOS / Linux
```sh
chmod +x start-anonlink.sh
./start-anonlink.sh
```

### Android APK
Install **[dist/AnonLink.apk](dist/AnonLink.apk)** on your Android phone. Tap **Switch** in the top bar to auto-discover Wi-Fi servers (or type `192.168.1.68`). You can also use **Host as Server** to turn your phone itself into the LAN server.

---

## Developer Scripts

```sh
npm start             # Start the Node.js LAN Group Server (port 8787)
npm test              # End-to-end tests: subfolders, auth, resumable upload, thumbs, ZIP & batch
npm run sync-android  # Copy webapp/ into android/app/src/main/assets/webapp/
```
