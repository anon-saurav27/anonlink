/* AnonLink SPA — Group Server/Client Auth, Single-Folder Subfolders, Mobile-First LAN UI */
(() => {
  'use strict';

  const DEFAULT_CHUNK_SIZE = 8 * 1024 * 1024;
  const MAX_CHUNK_RETRIES = 3;
  const FOLDER_CONCURRENCY = 2;
  const TOKEN_KEY = `anonlink_token_${location.origin}`;

  const state = {
    info: null,
    items: [],
    dates: [],
    storageBytes: 0,
    subfolders: null,
    view: 'chat', // 'chat' | 'gallery' | 'notes' | 'files'
    mediaFilter: 'all',
    fileFilter: 'all',
    activeDate: '',
    search: '',
    pinnedOnly: false,
    replyTo: null,
    editingNoteId: null,
    token: loadToken(),
    deviceId: loadOrCreateDeviceId(),
    deviceName: loadOrCreateDeviceName(),
    connectedDevices: [],
    transfers: new Map(),
    lightboxList: [],
    lightboxIndex: -1,
    activeFolderItem: null,
    eventSource: null,
    reconnectTimer: null,
    reconnectDelay: 1000,
    bannerDismissed: false,
    isLive: false,
    selectMode: false,
    selectedIds: new Set(),
  };

  function syncAndroidSession() {
    if (window.AnonLinkAndroid && typeof window.AnonLinkAndroid.syncSession === 'function') {
      try {
        window.AnonLinkAndroid.syncSession(location.origin, state.token || '', state.deviceName || 'Android Phone');
      } catch {}
    }
  }

  function loadToken() {
    try { return localStorage.getItem(TOKEN_KEY) || ''; } catch { return ''; }
  }
  function saveToken(tok) {
    state.token = tok || '';
    try {
      if (tok) localStorage.setItem(TOKEN_KEY, tok);
      else localStorage.removeItem(TOKEN_KEY);
    } catch {}
    syncAndroidSession();
  }

  function loadOrCreateDeviceId() {
    try {
      let id = localStorage.getItem('anonlink_device_id');
      if (!id) {
        id = (crypto.randomUUID ? crypto.randomUUID() : `dev-${Date.now()}-${Math.random().toString(16).slice(2)}`);
        localStorage.setItem('anonlink_device_id', id);
      }
      return id;
    } catch {
      return `dev-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    }
  }

  function detectDefaultDeviceName() {
    const ua = navigator.userAgent || '';
    if (/Android/i.test(ua)) return 'Android Phone';
    if (/iPhone/i.test(ua)) return 'iPhone';
    if (/iPad/i.test(ua)) return 'iPad';
    if (/Windows/i.test(ua)) return 'Windows PC';
    if (/Macintosh|Mac OS X/i.test(ua)) return 'Mac';
    if (/Linux/i.test(ua)) return 'Linux PC';
    return 'Browser Device';
  }

  function loadOrCreateDeviceName() {
    try {
      const saved = localStorage.getItem('anonlink_device_name');
      if (saved && saved.trim()) return saved.trim();
      const name = detectDefaultDeviceName();
      localStorage.setItem('anonlink_device_name', name);
      return name;
    } catch {
      return detectDefaultDeviceName();
    }
  }

  const $ = (sel) => document.querySelector(sel);
  const els = {
    workspace: $('.workspace'),
    sidebarGroupName: $('#sidebar-group-name'),
    sidebarStatusText: $('#sidebar-status-text'),
    sidebarStatusDot: $('#sidebar-status .status-dot'),
    sidebarLockPill: $('#sidebar-lock-pill'),
    sidebarHostName: $('#sidebar-host-name'),
    sidebarServerIp: $('#sidebar-server-ip'),
    sidebarYourRole: $('#sidebar-your-role'),
    sidebarQr: $('#sidebar-qr'),
    sidebarUrl: $('#sidebar-url'),
    sidebarDevices: $('#sidebar-devices'),
    onlineCount: $('#online-count'),
    storageUsed: $('#storage-used'),
    itemTotal: $('#item-total'),
    mobileGroupName: $('#mobile-group-name'),
    mobileStatusDot: $('#mobile-status-dot'),
    mobileRoleBadge: $('#mobile-role-badge'),
    mobileServerIp: $('#mobile-server-ip'),
    mobileSearchBar: $('#mobile-search-bar'),
    mobileSearchInput: $('#mobile-search-input'),
    mobileFab: $('#btn-mobile-fab'),
    serverOpenBanner: $('#server-open-banner'),
    feedScroll: $('#feed-scroll'),
    feedInner: $('#feed-inner'),
    dateRailList: $('#date-rail-list'),
    mobileDateList: $('#mobile-date-list'),
    subbar: $('#subbar'),
    subbarFilters: $('#subbar-filters'),
    activeDateChip: $('#active-date-chip'),
    searchInput: $('#search-input'),
    btnTogglePinned: $('#btn-toggle-pinned'),
    btnToggleSelect: $('#btn-toggle-select'),
    batchBar: $('#batch-bar'),
    batchCount: $('#batch-count'),
    composerInput: $('#composer-input'),
    replyBanner: $('#reply-banner'),
    replyBannerText: $('#reply-banner-text'),
    transferBar: $('#transfer-bar'),
    transferSummary: $('#transfer-summary'),
    transferList: $('#transfer-list'),
    btnClearTransfers: $('#btn-clear-transfers'),
    dropOverlay: $('#drop-overlay'),
    toast: $('#toast'),
    inputMedia: $('#input-media'),
    inputFiles: $('#input-files'),
    inputFolder: $('#input-folder'),
    // Dialogs
    dialogAttach: $('#dialog-attach'),
    dialogLightbox: $('#dialog-lightbox'),
    lightboxStage: $('#lightbox-stage'),
    lightboxTitle: $('#lightbox-title'),
    lightboxSub: $('#lightbox-sub'),
    lightboxMedia: $('#lightbox-media'),
    lightboxDownload: $('#lightbox-download'),
    lightboxDelete: $('#lightbox-delete'),
    lightboxPrev: $('#lightbox-prev'),
    lightboxNext: $('#lightbox-next'),
    dialogFolder: $('#dialog-folder'),
    folderDialogTitle: $('#folder-dialog-title'),
    folderDialogSub: $('#folder-dialog-sub'),
    folderDownloadZip: $('#folder-download-zip'),
    folderSearch: $('#folder-search'),
    folderTree: $('#folder-tree'),
    dialogNote: $('#dialog-note'),
    noteForm: $('#note-form'),
    noteDialogTitle: $('#note-dialog-title'),
    noteTitleInput: $('#note-title-input'),
    noteBodyInput: $('#note-body-input'),
    dialogSettings: $('#dialog-settings'),
    settingsRoleSubtitle: $('#settings-role-subtitle'),
    settingsGroupName: $('#settings-group-name'),
    settingsHostName: $('#settings-host-name'),
    settingsServerIp: $('#settings-server-ip'),
    settingsAuthStatus: $('#settings-auth-status'),
    settingsQr: $('#settings-qr'),
    settingsUrlList: $('#settings-url-list'),
    serverAdminSection: $('#server-admin-section'),
    clientAuthNotice: $('#client-auth-notice'),
    groupNameInput: $('#group-name-input'),
    groupPasswordInput: $('#group-password-input'),
    btnClearGroupPw: $('#btn-clear-group-pw'),
    storageRootPath: $('#storage-root-path'),
    subfolderGrid: $('#subfolder-grid'),
    settingsDeviceName: $('#settings-device-name'),
    settingsDevices: $('#settings-devices'),
    dialogDates: $('#dialog-dates'),
    dialogConfirm: $('#dialog-confirm'),
    confirmTitle: $('#confirm-title'),
    confirmCopy: $('#confirm-copy'),
    dialogJoin: $('#dialog-join'),
    joinForm: $('#join-form'),
    joinServerMeta: $('#join-server-meta'),
    joinReasonCopy: $('#join-reason-copy'),
    joinDeviceInput: $('#join-device-input'),
    joinPasswordInput: $('#join-password-input'),
    joinError: $('#join-error'),
  };

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function linkifyText(raw) {
    const escaped = escapeHtml(raw);
    return escaped.replace(/(https?:\/\/[^\s<]+|www\.[^\s<]+)/gi, (match) => {
      const cleaned = match.replace(/[.,;:!?)]+$/, '');
      const tail = match.slice(cleaned.length);
      const href = cleaned.startsWith('http') ? cleaned : `http://${cleaned}`;
      return `<a class="msg-link" href="${href}" target="_blank" rel="noopener noreferrer">${cleaned}</a>${tail}`;
    });
  }

  function thumbUrl(id) {
    return `/api/thumb/${encodeURIComponent(id)}${tokenQuery('?')}`;
  }

  function isPdfFile(item) {
    return item.kind === 'file' && /\.pdf$/i.test(item.fileName || '');
  }

  function isTextPreviewFile(item) {
    return item.kind === 'file' && /\.(txt|md|json|csv|log|js|ts|py|java|kt|html|css|xml|yml|yaml|sh|bat)$/i.test(item.fileName || '') && item.size < 2 * 1024 * 1024;
  }

  function canSelectItem(item) {
    return item && item.id && ['image', 'video', 'audio', 'file', 'folder', 'chat', 'note'].includes(item.kind);
  }

  function updateBatchBar() {
    if (!els.batchBar || !els.btnToggleSelect) return;
    els.btnToggleSelect.classList.toggle('is-active', state.selectMode);
    els.btnToggleSelect.setAttribute('aria-pressed', String(state.selectMode));
    els.btnToggleSelect.textContent = state.selectMode ? 'Cancel' : 'Select';
    els.batchBar.hidden = !state.selectMode;
    const count = state.selectedIds.size;
    els.batchCount.textContent = `${count} selected`;
    const zipBtn = $('#btn-batch-zip');
    const delBtn = $('#btn-batch-delete');
    const hasDownloadable = [...state.selectedIds].some((id) => {
      const it = state.items.find((x) => x.id === id);
      return it && ['image', 'video', 'audio', 'file', 'folder'].includes(it.kind);
    });
    if (zipBtn) zipBtn.disabled = !hasDownloadable;
    if (delBtn) delBtn.disabled = count === 0;
  }

  function toggleSelection(id) {
    if (!id) return;
    if (state.selectedIds.has(id)) state.selectedIds.delete(id);
    else state.selectedIds.add(id);
    updateBatchBar();
    renderFeed();
  }

  function exitSelectMode() {
    state.selectMode = false;
    state.selectedIds.clear();
    updateBatchBar();
    renderFeed();
  }

  async function generateAndUploadThumb(item) {
    if (!item || (item.kind !== 'image' && item.kind !== 'video')) return;
    try {
      const MAX = 420;
      const canvas = document.createElement('canvas');
      let w = 0, h = 0;

      if (item.kind === 'image') {
        const res = await fetch(mediaUrl(item.id));
        if (!res.ok) return;
        const blob = await res.blob();
        const bmp = await createImageBitmap(blob);
        const scale = Math.min(1, MAX / Math.max(bmp.width, bmp.height));
        w = Math.max(1, Math.round(bmp.width * scale));
        h = Math.max(1, Math.round(bmp.height * scale));
        canvas.width = w; canvas.height = h;
        canvas.getContext('2d').drawImage(bmp, 0, 0, w, h);
        bmp.close?.();
      } else {
        const video = document.createElement('video');
        video.muted = true;
        video.playsInline = true;
        video.preload = 'metadata';
        video.src = mediaUrl(item.id);
        await new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('timeout')), 8000);
          video.onloadeddata = () => {
            video.currentTime = Math.min(0.4, (video.duration || 1) / 3);
          };
          video.onseeked = () => { clearTimeout(timer); resolve(); };
          video.onerror = () => { clearTimeout(timer); reject(new Error('video err')); };
        });
        if (!video.videoWidth || !video.videoHeight) return;
        const scale = Math.min(1, MAX / Math.max(video.videoWidth, video.videoHeight));
        w = Math.max(1, Math.round(video.videoWidth * scale));
        h = Math.max(1, Math.round(video.videoHeight * scale));
        canvas.width = w; canvas.height = h;
        canvas.getContext('2d').drawImage(video, 0, 0, w, h);
      }

      const jpegBlob = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', 0.78));
      if (!jpegBlob || jpegBlob.size === 0 || jpegBlob.size > 500 * 1024) return;
      const headers = { 'Content-Type': 'image/jpeg' };
      if (state.token) headers['X-AnonLink-Token'] = state.token;
      await fetch(`/api/thumb/${encodeURIComponent(item.id)}`, {
        method: 'PUT',
        headers,
        body: jpegBlob,
      });
    } catch {}
  }

  async function pasteAndSendClipboard() {
    let text = '';
    try {
      if (window.AnonLinkAndroid && typeof window.AnonLinkAndroid.readClipboard === 'function') {
        text = String(window.AnonLinkAndroid.readClipboard() || '');
      } else if (navigator.clipboard && typeof navigator.clipboard.readText === 'function') {
        text = String(await navigator.clipboard.readText() || '');
      }
    } catch {
      els.composerInput.focus();
      showToast('Long-press & Paste in the message box');
      return;
    }
    text = text.trim();
    if (!text) {
      showToast('Clipboard is empty');
      return;
    }
    try {
      await apiFetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: 'chat', text, deviceName: state.deviceName }),
      });
      if (state.view !== 'chat') switchView('chat');
      scrollFeedToBottom(true);
      showToast('Sent from clipboard');
    } catch (err) {
      showToast(err.message);
    }
  }

  function formatBytes(bytes) {
    const n = Number(bytes || 0);
    if (n <= 0) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    const i = Math.min(units.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
    const val = n / Math.pow(1024, i);
    return `${val >= 10 || i === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[i]}`;
  }

  function formatEta(seconds) {
    if (!Number.isFinite(seconds) || seconds <= 0) return '';
    if (seconds < 60) return `${Math.ceil(seconds)}s left`;
    const m = Math.floor(seconds / 60);
    const s = Math.floor(seconds % 60);
    if (m < 60) return `${m}m ${s}s left`;
    const h = Math.floor(m / 60);
    return `${h}h ${m % 60}m left`;
  }

  function formatTime(ms) {
    try {
      return new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' }).format(new Date(ms));
    } catch {
      const d = new Date(ms);
      return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    }
  }

  function getLocalDateKey(d = new Date()) {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function formatDateHeading(dateKey) {
    const today = getLocalDateKey();
    const yd = new Date();
    yd.setDate(yd.getDate() - 1);
    const yesterday = getLocalDateKey(yd);

    const [y, m, d] = dateKey.split('-').map(Number);
    const dt = new Date(y, (m || 1) - 1, d || 1);
    const full = new Intl.DateTimeFormat(undefined, {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      year: dt.getFullYear() !== new Date().getFullYear() ? 'numeric' : undefined,
    }).format(dt);

    if (dateKey === today) return { label: 'Today', sub: full };
    if (dateKey === yesterday) return { label: 'Yesterday', sub: full };
    return { label: full, sub: dateKey };
  }

  function fileExt(name) {
    const s = String(name || '');
    const i = s.lastIndexOf('.');
    if (i < 0 || i === s.length - 1) return 'FILE';
    return s.slice(i + 1).toUpperCase().slice(0, 5);
  }

  function categorizeFileExt(name) {
    const ext = String(name || '').split('.').pop().toLowerCase();
    if (['pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'txt', 'md', 'csv', 'rtf', 'odt', 'json', 'xml'].includes(ext)) return 'doc';
    if (['zip', 'rar', '7z', 'tar', 'gz', 'bz2', 'xz', 'iso'].includes(ext)) return 'archive';
    if (['apk', 'exe', 'msi', 'dmg', 'pkg', 'deb', 'rpm', 'appimage'].includes(ext)) return 'installer';
    return 'other';
  }

  function tokenQuery(prefix = '?') {
    if (!state.token) return '';
    return `${prefix}token=${encodeURIComponent(state.token)}`;
  }

  function mediaUrl(id, download = false) {
    const parts = [];
    if (download) parts.push('download=1');
    if (state.token) parts.push(`token=${encodeURIComponent(state.token)}`);
    return `/api/files/${encodeURIComponent(id)}${parts.length ? `?${parts.join('&')}` : ''}`;
  }

  function folderFileUrl(folderId, relPath, download = false) {
    const qs = new URLSearchParams({ path: relPath });
    if (download) qs.set('download', '1');
    if (state.token) qs.set('token', state.token);
    return `/api/folders/${encodeURIComponent(folderId)}/file?${qs.toString()}`;
  }

  function folderZipUrl(folderId) {
    return `/api/folders/${encodeURIComponent(folderId)}/zip${tokenQuery('?')}`;
  }

  async function apiFetch(url, opts = {}) {
    const headers = Object.assign({}, opts.headers || {});
    if (state.token) headers['X-AnonLink-Token'] = state.token;
    const res = await fetch(url, Object.assign({}, opts, { headers }));
    if (res.status === 401 && !url.includes('/api/auth/')) {
      saveToken('');
      promptJoin('Enter the group password to continue.');
      throw new Error('Password required');
    }
    if (!res.ok) {
      let msg = `Request failed (${res.status})`;
      try {
        const j = await res.json();
        if (j.error) msg = j.error;
      } catch {}
      throw new Error(msg);
    }
    return res.json();
  }

  let toastTimer = null;
  function showToast(msg, duration = 2400) {
    els.toast.textContent = msg;
    els.toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { els.toast.hidden = true; }, duration);
  }

  async function copyText(text, label = 'Copied') {
    try {
      await navigator.clipboard.writeText(text);
      showToast(label);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); showToast(label); } catch { showToast('Copy failed'); }
      ta.remove();
    }
  }

  function installDialogLightDismissFallback() {
    if ('closedBy' in HTMLDialogElement.prototype) return;
    const outside = (e, dialog) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    for (const dialog of document.querySelectorAll('dialog[closedby="any"]')) {
      let pressedOutside = false;
      dialog.addEventListener('pointerdown', (e) => { pressedOutside = outside(e, dialog); });
      dialog.addEventListener('pointerup', (e) => {
        if (pressedOutside && outside(e, dialog)) dialog.close();
      });
    }
  }

  function confirmDelete(title, copy) {
    return new Promise((resolve) => {
      els.confirmTitle.textContent = title;
      els.confirmCopy.textContent = copy;
      const onClose = () => {
        const val = els.dialogConfirm.returnValue;
        els.dialogConfirm.returnValue = '';
        els.dialogConfirm.removeEventListener('close', onClose);
        resolve(val === 'delete');
      };
      els.dialogConfirm.addEventListener('close', onClose);
      els.dialogConfirm.showModal();
    });
  }

  function getStoredTheme() {
    try {
      const v = localStorage.getItem('color-scheme');
      return (v === 'light' || v === 'dark') ? v : 'system';
    } catch { return 'system'; }
  }

  function applyTheme(mode) {
    const meta = document.querySelector('meta[name="color-scheme"]');
    if (mode === 'light' || mode === 'dark') {
      meta.content = mode;
      document.documentElement.dataset.theme = mode;
      try { localStorage.setItem('color-scheme', mode); } catch {}
    } else {
      meta.content = 'light dark';
      delete document.documentElement.dataset.theme;
      try { localStorage.removeItem('color-scheme'); } catch {}
    }
    syncThemeButtons();
  }

  function syncThemeButtons() {
    const cur = getStoredTheme();
    document.querySelectorAll('.seg-btn[data-theme]').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.theme === cur);
    });
  }

  function promptJoin(reason = 'Enter the password created on the server to join this group.', errorText = '') {
    const info = state.info;
    const label = info ? `${info.groupName || 'AnonLink'} • ${info.hostName || 'Server'} (${info.serverIp || ''})` : 'LAN Server';
    els.joinServerMeta.textContent = label;
    els.joinReasonCopy.textContent = reason;
    els.joinDeviceInput.value = state.deviceName;
    els.joinPasswordInput.value = '';
    els.joinError.textContent = errorText;
    els.joinError.hidden = !errorText;
    if (els.dialogSettings.open) els.dialogSettings.close();
    if (!els.dialogJoin.open) els.dialogJoin.showModal();
  }

  async function init() {
    installDialogLightDismissFallback();
    syncThemeButtons();
    els.workspace.dataset.activeView = state.view;
    els.settingsDeviceName.value = state.deviceName;

    bindEvents();

    if (window.AnonLinkAndroid) {
      document.documentElement.classList.add('is-android-app');
      const swSec = $('#android-switch-section');
      if (swSec) swSec.hidden = false;
      const swBtn = $('#btn-android-switch');
      if (swBtn) swBtn.addEventListener('click', () => {
        if (typeof window.AnonLinkAndroid.openServerSwitcher === 'function') {
          window.AnonLinkAndroid.openServerSwitcher();
        }
      });
    }

    if ('serviceWorker' in navigator && !window.AnonLinkAndroid) {
      navigator.serviceWorker.register('/sw.js').catch(() => {});
    }

    try {
      await loadInfo();
      if (state.info.passwordRequired && !state.info.isServer && !state.info.authenticated) {
        promptJoin('Enter the password created on the server to join this group.');
        return;
      }
      await loadItems();
      connectEvents();
      syncAndroidSession();
      scrollFeedToBottom(false);
    } catch (err) {
      els.sidebarStatusText.textContent = 'Offline';
      els.feedInner.innerHTML = `
        <div class="empty-state">
          <div class="empty-title">Cannot reach AnonLink server</div>
          <p class="empty-copy">${escapeHtml(err.message || 'Check that the server is running on the same Wi-Fi network.')}</p>
        </div>`;
    }
  }

  async function loadInfo() {
    const headers = state.token ? { 'X-AnonLink-Token': state.token } : {};
    const info = await fetch('/api/info', { headers }).then((r) => r.json());
    state.info = info;
    if (Array.isArray(info.connectedDevices)) state.connectedDevices = info.connectedDevices;
    if (typeof info.storageBytes === 'number') state.storageBytes = info.storageBytes;
    if (info.subfolders) state.subfolders = info.subfolders;
    renderServerIdentity();
  }

  function renderServerIdentity() {
    const info = state.info;
    if (!info) return;
    const isServer = Boolean(info.isServer);
    const pwReq = Boolean(info.passwordRequired);
    const serverIp = info.serverIp || location.hostname;
    const serverAddr = `${serverIp}:${info.port || 8787}`;
    const groupName = info.groupName || 'AnonLink Group';
    const primaryUrl = info.primaryUrl || location.origin;

    // Desktop sidebar
    els.sidebarGroupName.textContent = groupName;
    els.sidebarHostName.textContent = info.hostName || 'Server';
    els.sidebarServerIp.textContent = serverAddr;
    els.sidebarUrl.textContent = primaryUrl.replace(/^https?:\/\//, '');
    els.sidebarUrl.title = primaryUrl;
    els.sidebarLockPill.textContent = pwReq ? 'Password locked' : 'Open';
    els.sidebarLockPill.classList.toggle('is-locked', pwReq);
    els.sidebarYourRole.textContent = isServer
      ? 'This device is the Server (admin)'
      : `Joined as Client (${info.clientIp || 'LAN'})`;

    // Mobile topbar
    els.mobileGroupName.textContent = groupName;
    els.mobileRoleBadge.textContent = isServer ? 'SERVER' : 'CLIENT';
    els.mobileRoleBadge.className = `role-badge ${isServer ? 'is-server' : 'is-client'}`;
    els.mobileServerIp.textContent = serverIp;

    // Open-server warning banner (server machine only, when no password set)
    els.serverOpenBanner.hidden = !(isServer && !pwReq && !state.bannerDismissed);

    // Settings dialog
    els.settingsRoleSubtitle.textContent = isServer
      ? `You are the Server • Hosting at ${serverAddr}`
      : `Joined as Client to ${info.hostName || 'Server'} (${serverAddr})`;
    els.settingsGroupName.textContent = groupName;
    els.settingsHostName.textContent = `${info.hostName || 'Server'} (${info.platform || 'LAN'})`;
    els.settingsServerIp.textContent = serverAddr;
    els.settingsAuthStatus.textContent = pwReq ? 'Password required' : 'Open (no password)';

    els.serverAdminSection.hidden = !isServer;
    els.clientAuthNotice.hidden = isServer;
    if (isServer) {
      els.groupNameInput.value = groupName;
      els.btnClearGroupPw.hidden = !pwReq;
    }

    if (info.storageRoot) {
      els.storageRootPath.textContent = info.storagePath || `${info.storageRoot}/`;
    }

    if (window.AnonLinkQR) {
      els.sidebarQr.innerHTML = window.AnonLinkQR.renderSvg(primaryUrl, 148);
      els.settingsQr.innerHTML = window.AnonLinkQR.renderSvg(primaryUrl, 168);
    }

    const urls = Array.isArray(info.urls) && info.urls.length ? info.urls : [primaryUrl];
    els.settingsUrlList.innerHTML = urls.map((u) => `
      <div class="url-copy-row">
        <code class="lan-url-text">${escapeHtml(u)}</code>
        <button type="button" class="btn btn-secondary btn-xs" data-copy-url="${escapeHtml(u)}">Copy</button>
      </div>
    `).join('');

    renderDevices();
    renderSubfolders();
    renderStorageSummary();
  }

  function renderSubfolders() {
    const subs = state.subfolders;
    if (!subs) return;
    const order = ['chats', 'notes', 'images', 'videos', 'audio', 'files', 'folders'];
    els.subfolderGrid.innerHTML = order.map((name) => {
      const s = subs[name] || { count: 0, bytes: 0 };
      return `<div class="subfolder-chip">
        <div class="subfolder-chip-name">${name}/</div>
        <div class="subfolder-chip-meta">${s.count} • ${formatBytes(s.bytes)}</div>
      </div>`;
    }).join('');
  }

  function renderDevices() {
    const list = state.connectedDevices || [];
    const isLocalServer = Boolean(state.info?.isServer);
    els.onlineCount.textContent = String(list.length);
    const html = list.length === 0
      ? '<li class="device-item-empty">No active connections yet</li>'
      : list.map((d) => {
          const isSelf = d.deviceId === state.deviceId;
          const isSrv = d.role === 'server';
          const canKick = isLocalServer && !isSrv && !isSelf;
          return `<li class="device-item">
            <div class="device-item-main">
              <span class="status-dot is-live" aria-hidden="true"></span>
              <div class="device-item-text">
                <div class="device-item-name">${escapeHtml(d.deviceName)}${isSelf ? ' (you)' : ''}</div>
                ${d.ip ? `<div class="device-item-ip">${escapeHtml(d.ip)}</div>` : ''}
              </div>
            </div>
            <div class="device-item-right">
              <span class="role-badge ${isSrv ? 'is-server' : 'is-client'}">${isSrv ? 'SERVER' : 'CLIENT'}</span>
              ${canKick ? `<button type="button" class="mini-btn is-danger" data-kick-id="${escapeHtml(d.deviceId)}" data-kick-name="${escapeHtml(d.deviceName)}">Kick</button>` : ''}
            </div>
          </li>`;
        }).join('');
    els.sidebarDevices.innerHTML = html;
    els.settingsDevices.innerHTML = html;
  }

  function renderStorageSummary() {
    els.storageUsed.textContent = `${formatBytes(state.storageBytes)} stored`;
    const count = state.items.length;
    els.itemTotal.textContent = `${count} ${count === 1 ? 'item' : 'items'}`;
  }

  async function loadItems() {
    const qs = new URLSearchParams();
    if (state.search.trim()) qs.set('q', state.search.trim());
    if (state.pinnedOnly) qs.set('pinned', '1');
    const data = await apiFetch(`/api/items?${qs.toString()}`);
    state.items = data.items || [];
    state.dates = data.dates || [];
    state.storageBytes = data.storageBytes || 0;
    if (data.subfolders) {
      state.subfolders = data.subfolders;
      renderSubfolders();
    }
    renderAll();
  }

  function connectEvents() {
    if (state.eventSource) {
      try { state.eventSource.close(); } catch {}
    }
    clearTimeout(state.reconnectTimer);
    const qs = new URLSearchParams({
      deviceId: state.deviceId,
      deviceName: state.deviceName,
    });
    if (state.token) qs.set('token', state.token);

    const es = new EventSource(`/api/events?${qs.toString()}`);
    state.eventSource = es;

    const setLive = (live) => {
      state.isLive = live;
      els.sidebarStatusDot.classList.toggle('is-live', live);
      els.mobileStatusDot.classList.toggle('is-live', live);
      els.sidebarStatusText.textContent = live ? 'Group live' : 'Reconnecting…';
    };

    es.addEventListener('connected', () => {
      state.reconnectDelay = 1000;
      setLive(true);
    });

    es.addEventListener('devices', (e) => {
      try {
        const data = JSON.parse(e.data);
        state.connectedDevices = data.connectedDevices || [];
        renderDevices();
      } catch {}
    });

    es.addEventListener('server:config', (e) => {
      try {
        const data = JSON.parse(e.data);
        if (state.info) {
          state.info.groupName = data.groupName;
          state.info.passwordRequired = data.passwordRequired;
        }
        renderServerIdentity();
      } catch {}
    });

    es.addEventListener('auth:reset', (e) => {
      try {
        const data = JSON.parse(e.data);
        if (state.info?.isServer) return;
        saveToken('');
        es.close();
        loadInfo().then(() => promptJoin(data.reason || 'Server updated group access. Re-join to continue.'));
      } catch {}
    });

    es.addEventListener('item:add', (e) => {
      try {
        const data = JSON.parse(e.data);
        if (typeof data.storageBytes === 'number') state.storageBytes = data.storageBytes;
        if (data.subfolders) { state.subfolders = data.subfolders; renderSubfolders(); }
        const item = data.item;
        if (!item) return;
        const wasNearBottom = isNearBottom();
        if (!state.items.some((x) => x.id === item.id)) state.items.push(item);
        recomputeDatesFromItems();
        renderAll();
        if (state.activeFolderItem && state.activeFolderItem.id === item.id) {
          state.activeFolderItem = item;
          renderFolderDialogTree();
        }
        if (state.view === 'chat' && wasNearBottom) scrollFeedToBottom(true);
      } catch {}
    });

    es.addEventListener('item:update', (e) => {
      try {
        const data = JSON.parse(e.data);
        if (typeof data.storageBytes === 'number') state.storageBytes = data.storageBytes;
        if (data.subfolders) { state.subfolders = data.subfolders; renderSubfolders(); }
        const item = data.item;
        if (!item) return;
        const idx = state.items.findIndex((x) => x.id === item.id);
        if (idx >= 0) state.items[idx] = item;
        else state.items.push(item);
        recomputeDatesFromItems();
        renderAll();
        if (state.activeFolderItem && state.activeFolderItem.id === item.id) {
          state.activeFolderItem = item;
          renderFolderDialogTree();
        }
      } catch {}
    });

    es.addEventListener('item:delete', (e) => {
      try {
        const data = JSON.parse(e.data);
        if (typeof data.storageBytes === 'number') state.storageBytes = data.storageBytes;
        if (data.subfolders) { state.subfolders = data.subfolders; renderSubfolders(); }
        state.items = state.items.filter((x) => x.id !== data.id);
        recomputeDatesFromItems();
        renderAll();
      } catch {}
    });

    es.onerror = () => {
      setLive(false);
      es.close();
      state.reconnectTimer = setTimeout(() => {
        state.reconnectDelay = Math.min(10000, state.reconnectDelay * 1.5);
        connectEvents();
      }, state.reconnectDelay);
    };
  }

  function recomputeDatesFromItems() {
    if (state.search.trim() || state.pinnedOnly) return;
    const map = new Map();
    for (const item of state.items) map.set(item.dateKey, (map.get(item.dateKey) || 0) + 1);
    state.dates = [...map.entries()].sort((a, b) => b[0].localeCompare(a[0])).map(([date, count]) => ({ date, count }));
  }

  function isNearBottom() {
    const el = els.feedScroll;
    return el.scrollHeight - el.scrollTop - el.clientHeight < 140;
  }

  function scrollFeedToBottom(smooth = false) {
    requestAnimationFrame(() => {
      els.feedScroll.scrollTo({ top: els.feedScroll.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
    });
  }

  function getFilteredItems() {
    const q = state.search.trim().toLowerCase();
    return state.items.filter((item) => {
      if (state.activeDate && item.dateKey !== state.activeDate) return false;
      if (state.pinnedOnly && !item.pinned) return false;
      if (state.view === 'gallery') {
        if (!['image', 'video', 'audio'].includes(item.kind)) return false;
        if (state.mediaFilter !== 'all' && item.kind !== state.mediaFilter) return false;
      } else if (state.view === 'notes') {
        if (item.kind !== 'note') return false;
      } else if (state.view === 'files') {
        if (!['file', 'folder'].includes(item.kind)) return false;
        if (state.fileFilter === 'folder' && item.kind !== 'folder') return false;
        if (['doc', 'archive', 'installer', 'other'].includes(state.fileFilter)) {
          if (item.kind !== 'file' || categorizeFileExt(item.fileName) !== state.fileFilter) return false;
        }
      }
      if (q) {
        const hay = [item.text, item.title, item.caption, item.fileName, item.folderName, item.deviceName, item.dateKey]
          .filter(Boolean).join(' ').toLowerCase();
        const inFolder = item.kind === 'folder' && Array.isArray(item.files)
          ? item.files.some((f) => String(f.relativePath || '').toLowerCase().includes(q))
          : false;
        if (!hay.includes(q) && !inFolder) return false;
      }
      return true;
    });
  }

  function getFilteredItemsWithoutDateFilter() {
    const prev = state.activeDate;
    state.activeDate = '';
    const res = getFilteredItems();
    state.activeDate = prev;
    return res;
  }

  function groupByDate(items, newestFirst = false) {
    const map = new Map();
    for (const item of items) {
      if (!map.has(item.dateKey)) map.set(item.dateKey, []);
      map.get(item.dateKey).push(item);
    }
    const keys = [...map.keys()].sort((a, b) => newestFirst ? b.localeCompare(a) : a.localeCompare(b));
    return keys.map((date) => ({
      date,
      items: map.get(date).sort((a, b) => newestFirst ? b.createdAt - a.createdAt : a.createdAt - b.createdAt),
    }));
  }

  function renderAll() {
    renderStorageSummary();
    renderSubbar();
    renderDateRails();
    renderFeed();
    els.mobileFab.hidden = state.view === 'chat';
  }

  function renderSubbar() {
    let html = '';
    if (state.view === 'gallery') {
      html = [['all', 'All media'], ['image', 'Images'], ['video', 'Videos'], ['audio', 'Audio']]
        .map(([v, l]) => `<button type="button" class="chip-btn ${state.mediaFilter === v ? 'is-active' : ''}" data-media-filter="${v}">${l}</button>`).join('');
    } else if (state.view === 'files') {
      html = [['all', 'All'], ['folder', 'Folders'], ['doc', 'Documents'], ['archive', 'Archives'], ['installer', 'Installers'], ['other', 'Other']]
        .map(([v, l]) => `<button type="button" class="chip-btn ${state.fileFilter === v ? 'is-active' : ''}" data-file-filter="${v}">${l}</button>`).join('');
    }
    els.subbarFilters.innerHTML = html;
    if (state.activeDate) {
      els.activeDateChip.textContent = `${formatDateHeading(state.activeDate).label} ✕`;
      els.activeDateChip.hidden = false;
    } else {
      els.activeDateChip.hidden = true;
    }
    els.subbar.hidden = !html && !state.activeDate;
  }

  function renderDateRails() {
    const viewItems = getFilteredItemsWithoutDateFilter();
    const map = new Map();
    for (const item of viewItems) map.set(item.dateKey, (map.get(item.dateKey) || 0) + 1);
    const entries = [...map.entries()].sort((a, b) => b[0].localeCompare(a[0]));
    const html = entries.length === 0
      ? '<li class="device-item-empty">No dates yet</li>'
      : `<li><button type="button" class="date-rail-btn ${!state.activeDate ? 'is-active' : ''}" data-jump-date=""><span>All dates</span><span class="date-rail-count">${viewItems.length}</span></button></li>` +
        entries.map(([d, count]) =>
          `<li><button type="button" class="date-rail-btn ${state.activeDate === d ? 'is-active' : ''}" data-jump-date="${d}"><span>${escapeHtml(formatDateHeading(d).label)}</span><span class="date-rail-count">${count}</span></button></li>`
        ).join('');
    els.dateRailList.innerHTML = html;
    els.mobileDateList.innerHTML = html;
  }

  function renderFeed() {
    const items = getFilteredItems();
    if (items.length === 0) {
      const msg = {
        chat: ['Start your LAN group chat', 'Send a message, paste an image, drop any file (no size limit), or share a whole folder.'],
        gallery: ['No photos, videos, or audio yet', 'Media is stored in images/, videos/, and audio/ on the server by date.'],
        notes: ['No notes yet', 'Tap + to save notes or checklists (stored as real .md files on the server).'],
        files: ['No files or folders yet', 'Every file type and size is stored safely inside the server folder.'],
      }[state.view];
      els.feedInner.innerHTML = `<div class="empty-state"><div class="empty-title">${msg[0]}</div><p class="empty-copy">${msg[1]}</p></div>`;
      return;
    }

    const newestFirst = state.view !== 'chat';
    const groups = groupByDate(items, newestFirst);
    const totalGroups = groups.length;

    els.feedInner.innerHTML = groups.map((group, idx) => {
      const fmt = formatDateHeading(group.date);
      const isDeferred = newestFirst ? idx >= 2 : idx < totalGroups - 2;
      let bodyHtml = '';
      if (state.view === 'chat') bodyHtml = renderChatGroup(group.items);
      else if (state.view === 'gallery') bodyHtml = renderGalleryGroup(group.items);
      else if (state.view === 'notes') bodyHtml = renderNotesGroup(group.items);
      else bodyHtml = renderFilesGroup(group.items);

      return `<section class="date-section ${isDeferred ? 'is-deferred' : ''}" data-date-section="${group.date}">
        <div class="date-header"><span class="date-pill">${escapeHtml(fmt.label)} <span class="date-pill-sub">${escapeHtml(fmt.sub)}</span></span></div>
        ${bodyHtml}
      </section>`;
    }).join('');
  }

  function renderNoteBodyHtml(item) {
    const lines = String(item.text || '').split('\n');
    if (!lines.some((l) => /^\s*-\s\[([ xX])\]\s/.test(l))) {
      return `<p class="note-body">${linkifyText(item.text || '')}</p>`;
    }
    return `<div class="note-checklist">${lines.map((line, i) => {
      const m = line.match(/^\s*-\s\[([ xX])\]\s(.*)$/);
      if (!m) return line.trim() ? `<div>${linkifyText(line)}</div>` : '<div style="height:6px"></div>';
      const checked = m[1].toLowerCase() === 'x';
      return `<label class="note-check-row ${checked ? 'is-done' : ''}"><input type="checkbox" data-check-item="${escapeHtml(item.id)}" data-check-line="${i}" ${checked ? 'checked' : ''}><span>${linkifyText(m[2])}</span></label>`;
    }).join('')}</div>`;
  }

  function roleBadgeHtml(role) {
    if (role !== 'server') return '';
    return '<span class="role-badge is-server">SERVER</span>';
  }

  function renderCopyBtnHtml(itemId) {
    return `<button type="button" class="msg-copy-btn" data-copy-item="${escapeHtml(itemId)}" aria-label="Copy message" title="Copy">
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>
      <span>Copy</span>
    </button>`;
  }

  function renderChatGroup(items) {
    const blocks = [];
    for (const item of items) {
      const prev = blocks[blocks.length - 1];
      if (
        prev && prev.type === 'image-cluster' && item.kind === 'image' &&
        prev.deviceName === item.deviceName && !item.caption &&
        Math.abs(item.createdAt - prev.lastTs) < 5 * 60 * 1000 && prev.items.length < 9
      ) {
        prev.items.push(item);
        prev.lastTs = item.createdAt;
      } else if (item.kind === 'image' && !item.caption) {
        blocks.push({ type: 'image-cluster', deviceName: item.deviceName, lastTs: item.createdAt, items: [item] });
      } else {
        blocks.push({ type: 'single', item });
      }
    }

    return `<div class="chat-list">${blocks.map((block) => {
      if (block.type === 'image-cluster') {
        const first = block.items[0];
        const isSelf = first.deviceName === state.deviceName;
        const single = block.items.length === 1;
        const thumbs = block.items.map((img) =>
          `<button type="button" class="chat-thumb-btn" data-open-lightbox="${escapeHtml(img.id)}" aria-label="View ${escapeHtml(img.fileName)}">
            <img class="chat-thumb" src="${mediaUrl(img.id)}" alt="${escapeHtml(img.fileName)}" loading="lazy">
          </button>`
        ).join('');
        return `<article class="msg-row ${isSelf ? 'is-self' : ''} ${first.pinned ? 'is-pinned' : ''}" data-item-id="${escapeHtml(first.id)}">
          <div class="msg-card">
            <div class="msg-meta">
              <span class="msg-sender">${escapeHtml(first.deviceName)}</span>
              ${roleBadgeHtml(first.senderRole)}
              <span>${formatTime(first.createdAt)}</span>
              ${single ? `<span>${formatBytes(first.size)}</span>` : `<span>${block.items.length} photos</span>`}
              <span class="msg-meta-right">
                ${renderCopyBtnHtml(first.id)}
                <button type="button" class="msg-more-btn" data-toggle-msg-menu aria-label="Message actions">⋯</button>
              </span>
            </div>
            <div class="media-cluster ${single ? 'is-single' : ''}">${thumbs}</div>
          </div>
          ${renderActionBar(first)}
        </article>`;
      }

      const item = block.item;
      const isSelf = item.deviceName === state.deviceName;
      const replyTarget = item.replyToId ? state.items.find((x) => x.id === item.replyToId) : null;
      const replyHtml = replyTarget
        ? `<div class="msg-reply-ref">${escapeHtml(replyTarget.deviceName)}: ${escapeHtml((replyTarget.text || replyTarget.title || replyTarget.fileName || replyTarget.folderName || '').slice(0, 80))}</div>`
        : '';

      let contentHtml = '';
      if (item.kind === 'chat') {
        contentHtml = `<p class="msg-text">${linkifyText(item.text)}</p>`;
      } else if (item.kind === 'note') {
        contentHtml = `<div class="note-card-inline">${item.title ? `<h3 class="note-title">${escapeHtml(item.title)}</h3>` : ''}${renderNoteBodyHtml(item)}</div>`;
      } else if (item.kind === 'image') {
        contentHtml = `<button type="button" class="chat-thumb-btn" data-open-lightbox="${escapeHtml(item.id)}"><img class="chat-thumb" src="${thumbUrl(item.id)}" onerror="this.onerror=null;this.src='${mediaUrl(item.id)}'" alt="${escapeHtml(item.fileName)}" loading="lazy"></button>${item.caption ? `<p class="msg-text" style="margin-top:6px">${linkifyText(item.caption)}</p>` : ''}`;
      } else if (item.kind === 'video') {
        const posterAttr = item.hasThumb ? ` poster="${thumbUrl(item.id)}"` : '';
        contentHtml = `<video class="chat-video" src="${mediaUrl(item.id)}"${posterAttr} controls preload="metadata"></video><div class="file-meta" style="margin-top:5px">${escapeHtml(item.fileName)} • ${formatBytes(item.size)}</div>`;
      } else if (item.kind === 'audio') {
        contentHtml = `<div class="file-name">${escapeHtml(item.fileName)}</div><audio class="chat-audio" src="${mediaUrl(item.id)}" controls preload="metadata"></audio><div class="file-meta">${formatBytes(item.size)}</div>`;
      } else if (item.kind === 'folder') {
        contentHtml = renderFolderCardHtml(item);
      } else {
        contentHtml = renderFileCardHtml(item);
      }

      return `<article class="msg-row ${isSelf ? 'is-self' : ''} ${item.pinned ? 'is-pinned' : ''}" data-item-id="${escapeHtml(item.id)}">
        <div class="msg-card">
          <div class="msg-meta">
            <span class="msg-sender">${escapeHtml(item.deviceName)}</span>
            ${roleBadgeHtml(item.senderRole)}
            <span>${formatTime(item.createdAt)}</span>
            ${item.pinned ? '<span>Pinned</span>' : ''}
            <span class="msg-meta-right">
              ${renderCopyBtnHtml(item.id)}
              <button type="button" class="msg-more-btn" data-toggle-msg-menu aria-label="Message actions">⋯</button>
            </span>
          </div>
          ${replyHtml}
          ${contentHtml}
        </div>
        ${renderActionBar(item)}
      </article>`;
    }).join('')}</div>`;
  }

  function renderFileCardHtml(item) {
    const ext = fileExt(item.fileName);
    const canPreview = isTextPreviewFile(item) || isPdfFile(item);
    return `<div class="file-card">
      <div class="ext-badge">${escapeHtml(ext)}</div>
      <div class="file-info">
        <div class="file-name" title="${escapeHtml(item.fileName)}">${escapeHtml(item.fileName)}</div>
        <div class="file-meta">${formatBytes(item.size)}</div>
      </div>
      <div class="file-actions">
        ${canPreview ? `<button type="button" class="btn btn-secondary btn-xs" data-open-lightbox="${escapeHtml(item.id)}">Preview</button>` : ''}
        <a class="btn btn-primary btn-xs" href="${mediaUrl(item.id, true)}" download>Download</a>
      </div>
    </div>`;
  }

  function renderFolderCardHtml(item) {
    const ready = item.status === 'ready';
    const fileCount = item.uploadedFiles ?? (item.files ? item.files.length : 0);
    const sizeLabel = formatBytes(item.uploadedSize || item.totalSize || 0);
    const statusLabel = ready
      ? `${fileCount} ${fileCount === 1 ? 'file' : 'files'} • ${sizeLabel}`
      : `Uploading ${fileCount} / ${item.totalFiles || '?'} • ${sizeLabel}`;
    return `<div class="file-card">
      <div class="ext-badge is-folder" aria-hidden="true">
        <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.93a2 2 0 0 1-1.66-.9l-.82-1.2A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/></svg>
      </div>
      <div class="file-info">
        <div class="file-name" title="${escapeHtml(item.folderName)}">${escapeHtml(item.folderName)}</div>
        <div class="file-meta">${statusLabel}</div>
      </div>
      <div class="file-actions">
        <button type="button" class="btn btn-secondary btn-xs" data-open-folder="${escapeHtml(item.id)}">Browse</button>
        ${ready ? `<a class="btn btn-primary btn-xs" href="${folderZipUrl(item.id)}" download>ZIP</a>` : ''}
      </div>
    </div>`;
  }

  function renderActionBar(item) {
    const parts = [];
    parts.push(`<button type="button" class="mini-btn" data-reply-id="${escapeHtml(item.id)}">Reply</button>`);
    if (item.kind === 'chat' || item.kind === 'note') parts.push(`<button type="button" class="mini-btn" data-copy-item="${escapeHtml(item.id)}">Copy</button>`);
    if (item.kind === 'note') parts.push(`<button type="button" class="mini-btn" data-edit-note="${escapeHtml(item.id)}">Edit</button>`);
    if (['image', 'video', 'audio'].includes(item.kind)) parts.push(`<a class="mini-btn" href="${mediaUrl(item.id, true)}" download style="text-decoration:none">Save</a>`);
    parts.push(`<button type="button" class="mini-btn" data-pin-id="${escapeHtml(item.id)}">${item.pinned ? 'Unpin' : 'Pin'}</button>`);
    parts.push(`<button type="button" class="mini-btn is-danger" data-delete-id="${escapeHtml(item.id)}">Delete</button>`);
    return `<div class="msg-actions">${parts.join('')}</div>`;
  }

  function renderGalleryGroup(items) {
    return `<div class="gallery-grid">${items.map((item) => {
      const sel = state.selectedIds.has(item.id);
      const badge = state.selectMode ? `<span class="select-check-badge">${sel ? '✓' : ''}</span>` : '';
      const attr = state.selectMode
        ? `data-select-toggle="${escapeHtml(item.id)}"`
        : `data-open-lightbox="${escapeHtml(item.id)}"`;
      const cls = `gallery-tile${state.selectMode ? ' is-selectable' : ''}${sel ? ' is-selected' : ''}`;
      if (item.kind === 'image') {
        return `<button type="button" class="${cls}" ${attr} aria-label="${escapeHtml(item.fileName)}">${badge}<img src="${thumbUrl(item.id)}" onerror="this.onerror=null;this.src='${mediaUrl(item.id)}'" alt="${escapeHtml(item.fileName)}" loading="lazy"></button>`;
      }
      if (item.kind === 'video') {
        const posterImg = item.hasThumb
          ? `<img src="${thumbUrl(item.id)}" alt="${escapeHtml(item.fileName)}" loading="lazy">`
          : `<video src="${mediaUrl(item.id)}#t=0.1" muted preload="metadata"></video>`;
        return `<button type="button" class="${cls}" ${attr} aria-label="Video ${escapeHtml(item.fileName)}">${badge}${posterImg}<span class="gallery-tile-badge">Video</span></button>`;
      }
      return `<button type="button" class="${cls}" ${attr} aria-label="Audio ${escapeHtml(item.fileName)}">${badge}<div class="gallery-tile-audio"><div class="ext-badge">AUDIO</div><div class="gallery-tile-audio-name">${escapeHtml(item.fileName)}</div></div></button>`;
    }).join('')}</div>`;
  }

  function renderNotesGroup(items) {
    return `<div class="notes-grid">${items.map((item) => `
      <article class="note-tile ${item.pinned ? 'is-pinned' : ''}">
        ${item.title ? `<h3 class="note-title">${escapeHtml(item.title)}</h3>` : ''}
        ${renderNoteBodyHtml(item)}
        <div class="note-tile-footer">
          <span>${escapeHtml(item.deviceName)} • ${formatTime(item.createdAt)}</span>
          <div class="file-actions">
            <button type="button" class="mini-btn" data-copy-item="${escapeHtml(item.id)}">Copy</button>
            <button type="button" class="mini-btn" data-edit-note="${escapeHtml(item.id)}">Edit</button>
            <button type="button" class="mini-btn" data-pin-id="${escapeHtml(item.id)}">${item.pinned ? 'Unpin' : 'Pin'}</button>
            <button type="button" class="mini-btn is-danger" data-delete-id="${escapeHtml(item.id)}">Delete</button>
          </div>
        </div>
      </article>
    `).join('')}</div>`;
  }

  function renderFilesGroup(items) {
    return `<div class="files-list">${items.map((item) => {
      const sel = state.selectedIds.has(item.id);
      const badge = state.selectMode ? `<span class="select-check-badge">${sel ? '✓' : ''}</span>` : '';
      const attr = state.selectMode ? `data-select-toggle="${escapeHtml(item.id)}"` : '';
      const cls = `file-row${state.selectMode ? ' is-selectable' : ''}${sel ? ' is-selected' : ''}`;
      return `
      <div class="${cls}" ${attr}>
        ${badge}
        ${item.kind === 'folder' ? renderFolderCardHtml(item) : renderFileCardHtml(item)}
        <div class="file-meta" style="margin-top:6px;display:flex;justify-content:space-between;align-items:center;gap:8px">
          <span>${escapeHtml(item.deviceName)} • ${formatTime(item.createdAt)}</span>
          <div style="display:flex;gap:4px">
            <button type="button" class="mini-btn" data-pin-id="${escapeHtml(item.id)}">${item.pinned ? 'Unpin' : 'Pin'}</button>
            <button type="button" class="mini-btn is-danger" data-delete-id="${escapeHtml(item.id)}">Delete</button>
          </div>
        </div>
      </div>`;
    }).join('')}</div>`;
  }

  // Lightbox
  function openLightbox(itemId) {
    const candidates = state.items.filter((x) =>
      ['image', 'video', 'audio'].includes(x.kind) || isTextPreviewFile(x) || isPdfFile(x)
    );
    const idx = candidates.findIndex((x) => x.id === itemId);
    if (idx < 0) return;
    state.lightboxList = candidates;
    state.lightboxIndex = idx;
    renderLightboxItem();
    if (!els.dialogLightbox.open) els.dialogLightbox.showModal();
  }

  async function renderLightboxItem() {
    const item = state.lightboxList[state.lightboxIndex];
    if (!item) return;
    els.lightboxTitle.textContent = item.fileName || 'Preview';
    els.lightboxSub.textContent = `${formatDateHeading(item.dateKey).label} ${formatTime(item.createdAt)} • ${item.deviceName} • ${formatBytes(item.size)}`;
    els.lightboxDownload.href = mediaUrl(item.id, true);
    els.lightboxDownload.download = item.fileName || 'download';
    els.lightboxPrev.disabled = state.lightboxIndex <= 0;
    els.lightboxNext.disabled = state.lightboxIndex >= state.lightboxList.length - 1;

    if (item.kind === 'image') {
      els.lightboxMedia.innerHTML = `<img src="${mediaUrl(item.id)}" alt="${escapeHtml(item.fileName)}">`;
    } else if (item.kind === 'video') {
      els.lightboxMedia.innerHTML = `<video src="${mediaUrl(item.id)}" controls autoplay></video>`;
    } else if (item.kind === 'audio') {
      els.lightboxMedia.innerHTML = `<audio src="${mediaUrl(item.id)}" controls autoplay style="width:min(420px,82vw)"></audio>`;
    } else if (isPdfFile(item)) {
      els.lightboxMedia.innerHTML = `<iframe class="lightbox-pdf" src="${mediaUrl(item.id)}" title="${escapeHtml(item.fileName)}"></iframe>`;
    } else {
      els.lightboxMedia.innerHTML = '<pre class="lightbox-text-preview">Loading…</pre>';
      try {
        const text = await fetch(mediaUrl(item.id)).then((r) => r.text());
        els.lightboxMedia.innerHTML = `<pre class="lightbox-text-preview">${escapeHtml(text)}</pre>`;
      } catch {
        els.lightboxMedia.innerHTML = '<pre class="lightbox-text-preview">Could not load preview.</pre>';
      }
    }
  }

  // Folder Browser
  function openFolderDialog(folderId) {
    const item = state.items.find((x) => x.id === folderId && x.kind === 'folder');
    if (!item) return;
    state.activeFolderItem = item;
    els.folderSearch.value = '';
    renderFolderDialogTree();
    if (!els.dialogFolder.open) els.dialogFolder.showModal();
  }

  function renderFolderDialogTree() {
    const item = state.activeFolderItem;
    if (!item) return;
    els.folderDialogTitle.textContent = item.folderName;
    const files = Array.isArray(item.files) ? item.files : [];
    els.folderDialogSub.textContent = `${files.length} files • ${formatBytes(item.uploadedSize || item.totalSize || 0)}${item.status === 'uploading' ? ' • Uploading…' : ''}`;
    els.folderDownloadZip.href = folderZipUrl(item.id);
    els.folderDownloadZip.download = `${item.folderName}.zip`;

    const filter = els.folderSearch.value.trim().toLowerCase();
    const visible = filter ? files.filter((f) => String(f.relativePath || '').toLowerCase().includes(filter)) : files;
    if (visible.length === 0) {
      els.folderTree.innerHTML = `<div class="empty-copy" style="padding:20px;text-align:center">${filter ? 'No matching files.' : 'Waiting for files…'}</div>`;
      return;
    }
    const root = { dirs: new Map(), files: [] };
    for (const f of visible) {
      const parts = String(f.relativePath || '').split('/').filter(Boolean);
      let node = root;
      for (let i = 0; i < parts.length - 1; i++) {
        if (!node.dirs.has(parts[i])) node.dirs.set(parts[i], { dirs: new Map(), files: [] });
        node = node.dirs.get(parts[i]);
      }
      node.files.push({ name: parts[parts.length - 1] || f.relativePath, file: f });
    }
    function renderNode(node) {
      let out = '';
      for (const dirName of [...node.dirs.keys()].sort((a, b) => a.localeCompare(b))) {
        out += `<details open><summary class="tree-dir-btn">📁 <span>${escapeHtml(dirName)}</span></summary><div class="tree-dir">${renderNode(node.dirs.get(dirName))}</div></details>`;
      }
      for (const entry of node.files.sort((a, b) => a.name.localeCompare(b.name))) {
        out += `<div class="tree-file-row">
          <span class="tree-file-name" title="${escapeHtml(entry.file.relativePath)}">${escapeHtml(entry.name)}</span>
          <span class="tree-file-size">${formatBytes(entry.file.size)}</span>
          <a class="btn btn-secondary btn-xs" href="${folderFileUrl(item.id, entry.file.relativePath, true)}" download>Save</a>
        </div>`;
      }
      return out;
    }
    els.folderTree.innerHTML = renderNode(root);
  }

  function openNoteDialog(editItem = null) {
    if (editItem) {
      state.editingNoteId = editItem.id;
      els.noteDialogTitle.textContent = 'Edit note';
      els.noteTitleInput.value = editItem.title || '';
      els.noteBodyInput.value = editItem.text || '';
    } else {
      state.editingNoteId = null;
      els.noteDialogTitle.textContent = 'New note';
      els.noteTitleInput.value = '';
      els.noteBodyInput.value = '';
    }
    els.dialogNote.showModal();
  }

  function renderTransfers() {
    const entries = [...state.transfers.values()];
    if (entries.length === 0) { els.transferBar.hidden = true; return; }
    els.transferBar.hidden = false;
    const active = entries.filter((t) => t.status === 'uploading').length;
    els.transferSummary.textContent = active > 0 ? `Sending ${active} ${active === 1 ? 'transfer' : 'transfers'}…` : 'Transfers finished';
    els.btnClearTransfers.hidden = active > 0;
    els.transferList.innerHTML = entries.map((t) => {
      const pct = t.total > 0 ? Math.min(100, (t.loaded / t.total) * 100) : (t.status === 'done' ? 100 : 0);
      let statText = '';
      if (t.status === 'done') statText = 'Done';
      else if (t.status === 'error') statText = t.error || 'Failed';
      else if (t.status === 'cancelled') statText = 'Cancelled';
      else {
        const speed = t.speed > 0 ? `${formatBytes(t.speed)}/s` : '';
        const eta = t.speed > 0 && t.total > t.loaded ? formatEta((t.total - t.loaded) / t.speed) : '';
        statText = [`${pct.toFixed(1)}%`, speed, eta].filter(Boolean).join(' • ');
      }
      return `<div class="transfer-item">
        <div class="transfer-name">${escapeHtml(t.name)}</div>
        <div class="transfer-stats">
          <span>${escapeHtml(statText)}</span>
          ${t.status === 'uploading' ? `<button type="button" class="mini-btn" data-cancel-transfer="${escapeHtml(t.id)}">Cancel</button>` : ''}
        </div>
        <div class="progress-track"><div class="progress-fill ${t.status === 'done' ? 'is-done' : t.status === 'error' ? 'is-error' : ''}" style="width:${pct}%"></div></div>
      </div>`;
    }).join('');
  }

  function putChunk(url, blob, onProgress, onXhr) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      onXhr?.(xhr);
      xhr.open('PUT', url, true);
      if (state.token) xhr.setRequestHeader('X-AnonLink-Token', state.token);
      xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress?.(e.loaded); };
      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300) resolve(JSON.parse(xhr.responseText || '{}'));
        else reject(new Error(`Chunk upload failed (${xhr.status})`));
      };
      xhr.onerror = () => reject(new Error('Network error'));
      xhr.onabort = () => reject(new Error('Upload cancelled'));
      xhr.send(blob);
    });
  }

  async function uploadFileChunked(file, { folderId = null, relativePath = '', tracker = null, onBytes = null } = {}) {
    const tId = tracker ? null : `t-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const activeTracker = tracker || {
      id: tId, name: file.name, total: file.size, loaded: 0, speed: 0,
      status: 'uploading', startedAt: Date.now(), cancelled: false, uploadIds: new Set(), xhrs: new Set(),
    };
    if (!tracker) { state.transfers.set(tId, activeTracker); renderTransfers(); }

    const fingerprint = (!folderId && file.size > 0)
      ? `${file.name}:${file.size}:${file.lastModified || 0}`
      : '';

    const init = await apiFetch('/api/upload/init', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fileName: file.name, fileSize: file.size,
        mimeType: file.type || 'application/octet-stream',
        deviceName: state.deviceName, folderId, relativePath, fingerprint,
      }),
    });
    const uploadId = init.uploadId;
    const chunkSize = Number(init.chunkSize || DEFAULT_CHUNK_SIZE);
    const resumedFrom = Math.min(file.size, Number(init.receivedBytes || 0));
    activeTracker.uploadIds.add(uploadId);

    let offset = init.resumed && resumedFrom > 0 ? resumedFrom : 0;
    let fileLoaded = offset;
    if (offset > 0 && !onBytes) {
      activeTracker.loaded = offset;
      renderTransfers();
      const pct = file.size > 0 ? Math.round((offset / file.size) * 100) : 0;
      showToast(`Resuming ${file.name} from ${pct}%`);
    } else if (offset > 0 && onBytes) {
      onBytes(offset);
    }
    try {
      if (file.size === 0) {
        await putChunk(`/api/upload/chunk/${encodeURIComponent(uploadId)}?offset=0`, new Blob([]), null, (xhr) => activeTracker.xhrs.add(xhr));
      } else {
        while (offset < file.size) {
          if (activeTracker.cancelled) throw new Error('Upload cancelled');
          const end = Math.min(file.size, offset + chunkSize);
          const slice = file.slice(offset, end);
          let attempt = 0;
          while (true) {
            try {
              let lastChunkLoaded = 0;
              await putChunk(
                `/api/upload/chunk/${encodeURIComponent(uploadId)}?offset=${offset}`,
                slice,
                (chunkLoaded) => {
                  const delta = chunkLoaded - lastChunkLoaded;
                  lastChunkLoaded = chunkLoaded;
                  fileLoaded += delta;
                  if (onBytes) onBytes(delta);
                  else {
                    activeTracker.loaded = Math.min(activeTracker.total, fileLoaded);
                    const elapsed = (Date.now() - activeTracker.startedAt) / 1000;
                    if (elapsed > 0.2) activeTracker.speed = activeTracker.loaded / elapsed;
                    renderTransfers();
                  }
                },
                (xhr) => activeTracker.xhrs.add(xhr)
              );
              break;
            } catch (err) {
              if (activeTracker.cancelled) throw err;
              attempt++;
              if (attempt >= MAX_CHUNK_RETRIES) throw err;
              await new Promise((r) => setTimeout(r, 600 * attempt));
            }
          }
          offset = end;
        }
      }
      if (activeTracker.cancelled) throw new Error('Upload cancelled');
      const res = await apiFetch(`/api/upload/complete/${encodeURIComponent(uploadId)}`, { method: 'POST' });
      activeTracker.uploadIds.delete(uploadId);
      if (!tracker) { activeTracker.loaded = activeTracker.total; activeTracker.status = 'done'; renderTransfers(); }
      if (!folderId && res.item && (res.item.kind === 'image' || res.item.kind === 'video')) {
        generateAndUploadThumb(res.item);
      }
      return res.item;
    } catch (err) {
      activeTracker.uploadIds.delete(uploadId);
      fetch(`/api/upload/${encodeURIComponent(uploadId)}`, {
        method: 'DELETE',
        headers: state.token ? { 'X-AnonLink-Token': state.token } : {},
      }).catch(() => {});
      if (!tracker) { activeTracker.status = activeTracker.cancelled ? 'cancelled' : 'error'; activeTracker.error = err.message; renderTransfers(); }
      throw err;
    }
  }

  async function uploadMultipleFiles(fileList) {
    for (const f of [...fileList]) {
      try { await uploadFileChunked(f); } catch (err) {
        if (err.message !== 'Upload cancelled') showToast(`Failed: ${f.name}`);
      }
    }
  }

  async function uploadFolderBundle(folderName, fileEntries) {
    if (!fileEntries.length) return;
    const totalSize = fileEntries.reduce((acc, e) => acc + e.file.size, 0);
    const tId = `f-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const tracker = {
      id: tId, name: `📁 ${folderName} (${fileEntries.length} files)`, total: totalSize, loaded: 0, speed: 0,
      status: 'uploading', startedAt: Date.now(), cancelled: false, uploadIds: new Set(), xhrs: new Set(),
    };
    state.transfers.set(tId, tracker);
    renderTransfers();
    try {
      const init = await apiFetch('/api/folders/init', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ folderName, totalFiles: fileEntries.length, totalSize, deviceName: state.deviceName }),
      });
      const folderId = init.folderId;
      let idx = 0;
      const onBytes = (delta) => {
        tracker.loaded = Math.min(tracker.total, tracker.loaded + delta);
        const elapsed = (Date.now() - tracker.startedAt) / 1000;
        if (elapsed > 0.2) tracker.speed = tracker.loaded / elapsed;
        renderTransfers();
      };
      const workers = Array.from({ length: Math.min(FOLDER_CONCURRENCY, fileEntries.length) }, async () => {
        while (idx < fileEntries.length) {
          if (tracker.cancelled) return;
          const entry = fileEntries[idx++];
          await uploadFileChunked(entry.file, { folderId, relativePath: entry.relativePath, tracker, onBytes });
        }
      });
      await Promise.all(workers);
      if (tracker.cancelled) { tracker.status = 'cancelled'; renderTransfers(); return; }
      await apiFetch(`/api/folders/complete/${encodeURIComponent(folderId)}`, { method: 'POST' });
      tracker.loaded = tracker.total;
      tracker.status = 'done';
      renderTransfers();
      showToast(`Folder "${folderName}" sent`);
    } catch (err) {
      tracker.status = tracker.cancelled ? 'cancelled' : 'error';
      tracker.error = err.message;
      renderTransfers();
      if (!tracker.cancelled) showToast(`Folder failed: ${err.message}`);
    }
  }

  async function readAllDirectoryEntries(dirReader) {
    const all = [];
    while (true) {
      const batch = await new Promise((resolve, reject) => dirReader.readEntries(resolve, reject));
      if (!batch || batch.length === 0) break;
      all.push(...batch);
    }
    return all;
  }

  async function walkEntry(entry, prefix = '') {
    if (entry.isFile) {
      const file = await new Promise((resolve, reject) => entry.file(resolve, reject));
      return [{ file, relativePath: prefix ? `${prefix}/${entry.name}` : entry.name }];
    }
    if (entry.isDirectory) {
      const children = await readAllDirectoryEntries(entry.createReader());
      const out = [];
      for (const child of children) {
        out.push(...(await walkEntry(child, prefix ? `${prefix}/${entry.name}` : entry.name)));
      }
      return out;
    }
    return [];
  }

  window.__anonlinkRefresh = async (msg) => {
    if (msg) showToast(msg);
    await loadItems().catch(() => {});
  };

  async function sendChatMessage() {
    const text = els.composerInput.value.trim();
    if (!text) return;
    els.composerInput.value = '';
    els.composerInput.style.height = 'auto';
    const replyToId = state.replyTo ? state.replyTo.id : null;
    clearReply();
    try {
      await apiFetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: 'chat', text, deviceName: state.deviceName, replyToId }),
      });
      if (state.view !== 'chat') switchView('chat');
      scrollFeedToBottom(true);
    } catch (err) {
      showToast(err.message);
      els.composerInput.value = text;
    }
  }

  function clearReply() {
    state.replyTo = null;
    els.replyBanner.hidden = true;
  }

  function switchView(view) {
    state.view = view;
    els.workspace.dataset.activeView = view;
    document.querySelectorAll('.tab-btn[data-view], .bnav-btn[data-view]').forEach((b) => {
      b.classList.toggle('is-active', b.dataset.view === view);
    });
    renderAll();
    if (view === 'chat') scrollFeedToBottom(false);
    else els.feedScroll.scrollTop = 0;
  }

  function triggerAttachAction(kind) {
    if (els.dialogAttach.open) els.dialogAttach.close();
    if (kind === 'media') els.inputMedia.click();
    else if (kind === 'file') els.inputFiles.click();
    else if (kind === 'folder') {
      if (window.AnonLinkAndroid && typeof window.AnonLinkAndroid.pickFolder === 'function') {
        window.AnonLinkAndroid.pickFolder(location.origin, state.deviceName, state.token || '');
        return;
      }
      els.inputFolder.click();
    } else if (kind === 'note') {
      openNoteDialog(null);
    } else if (kind === 'clipboard') {
      pasteAndSendClipboard();
    }
  }

  function bindEvents() {
    document.querySelectorAll('.tab-btn[data-view], .bnav-btn[data-view]').forEach((btn) => {
      btn.addEventListener('click', () => switchView(btn.dataset.view));
    });

    // Search (desktop + mobile synced)
    let searchTimer = null;
    const onSearch = (val) => {
      state.search = val;
      if (els.searchInput.value !== val) els.searchInput.value = val;
      if (els.mobileSearchInput.value !== val) els.mobileSearchInput.value = val;
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => loadItems().catch(() => {}), 180);
    };
    els.searchInput.addEventListener('input', () => onSearch(els.searchInput.value));
    els.mobileSearchInput.addEventListener('input', () => onSearch(els.mobileSearchInput.value));
    $('#btn-mobile-search').addEventListener('click', () => {
      els.mobileSearchBar.hidden = false;
      els.mobileSearchInput.focus();
    });
    $('#btn-close-mobile-search').addEventListener('click', () => {
      els.mobileSearchBar.hidden = true;
      onSearch('');
    });

    // Open-server notice banner
    $('#btn-banner-set-pw').addEventListener('click', () => {
      els.dialogSettings.showModal();
      setTimeout(() => els.groupPasswordInput.focus(), 60);
    });
    $('#btn-banner-dismiss').addEventListener('click', () => {
      state.bannerDismissed = true;
      els.serverOpenBanner.hidden = true;
    });

    // Pinned, Multi-Select & Date clear
    els.btnToggleSelect.addEventListener('click', () => {
      if (state.selectMode) exitSelectMode();
      else {
        state.selectMode = true;
        updateBatchBar();
        renderFeed();
      }
    });
    $('#btn-batch-done').addEventListener('click', exitSelectMode);
    $('#btn-batch-all').addEventListener('click', () => {
      const visible = getFilteredItems().filter(canSelectItem);
      const allSelected = visible.length > 0 && visible.every((i) => state.selectedIds.has(i.id));
      if (allSelected) state.selectedIds.clear();
      else visible.forEach((i) => state.selectedIds.add(i.id));
      updateBatchBar();
      renderFeed();
    });
    $('#btn-batch-zip').addEventListener('click', () => {
      const ids = [...state.selectedIds].filter((id) => {
        const it = state.items.find((x) => x.id === id);
        return it && ['image', 'video', 'audio', 'file', 'folder'].includes(it.kind);
      });
      if (!ids.length) return showToast('Select files or folders to download');
      const qs = new URLSearchParams({ ids: ids.join(',') });
      if (state.token) qs.set('token', state.token);
      const a = document.createElement('a');
      a.href = `/api/batch/zip?${qs.toString()}`;
      a.download = `AnonLink-Batch.zip`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      showToast(`Downloading ${ids.length} items as ZIP`);
    });
    $('#btn-batch-delete').addEventListener('click', async () => {
      const ids = [...state.selectedIds];
      if (!ids.length) return;
      const yes = await confirmDelete(`Delete ${ids.length} items?`, 'Selected items will be removed permanently from the server folder.');
      if (!yes) return;
      try {
        await apiFetch('/api/batch/delete', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ itemIds: ids }),
        });
        exitSelectMode();
        showToast(`Deleted ${ids.length} items`);
      } catch (err) {
        showToast(err.message);
      }
    });

    els.btnTogglePinned.addEventListener('click', () => {
      state.pinnedOnly = !state.pinnedOnly;
      els.btnTogglePinned.classList.toggle('is-active', state.pinnedOnly);
      els.btnTogglePinned.setAttribute('aria-pressed', String(state.pinnedOnly));
      loadItems().catch(() => {});
    });
    els.activeDateChip.addEventListener('click', () => { state.activeDate = ''; renderAll(); });

    // Attach triggers
    $('#btn-open-attach').addEventListener('click', () => els.dialogAttach.showModal());
    els.mobileFab.addEventListener('click', () => els.dialogAttach.showModal());
    $('#btn-pick-media').addEventListener('click', () => triggerAttachAction('media'));
    $('#btn-pick-file').addEventListener('click', () => triggerAttachAction('file'));
    $('#btn-pick-folder').addEventListener('click', () => triggerAttachAction('folder'));
    $('#btn-new-note').addEventListener('click', () => triggerAttachAction('note'));
    $('#btn-send-clipboard').addEventListener('click', () => triggerAttachAction('clipboard'));

    // Global delegated clicks
    document.addEventListener('click', (e) => {
      const selToggle = e.target.closest('[data-select-toggle]');
      if (selToggle && state.selectMode) {
        if (e.target.closest('a, button.mini-btn, button.btn')) return;
        e.preventDefault();
        toggleSelection(selToggle.dataset.selectToggle);
        return;
      }

      const att = e.target.closest('[data-attach]');
      if (att) { triggerAttachAction(att.dataset.attach); return; }

      const togglePw = e.target.closest('[data-toggle-pw]');
      if (togglePw) {
        const inp = document.getElementById(togglePw.dataset.togglePw);
        if (inp) {
          const show = inp.type === 'password';
          inp.type = show ? 'text' : 'password';
          togglePw.textContent = show ? 'Hide' : 'Show';
        }
        return;
      }

      const more = e.target.closest('[data-toggle-msg-menu]');
      if (more) {
        const row = more.closest('.msg-row');
        if (row) {
          const wasOpen = row.classList.contains('is-menu-open');
          document.querySelectorAll('.msg-row.is-menu-open').forEach((r) => r.classList.remove('is-menu-open'));
          if (!wasOpen) row.classList.add('is-menu-open');
        }
        return;
      }

      const kick = e.target.closest('[data-kick-id]');
      if (kick) {
        const id = kick.dataset.kickId;
        const name = kick.dataset.kickName;
        confirmDelete('Remove member?', `Disconnect "${name}" from this group?`).then((yes) => {
          if (!yes) return;
          apiFetch('/api/server/kick', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ deviceId: id }),
          }).then(() => showToast(`Removed ${name}`)).catch((err) => showToast(err.message));
        });
        return;
      }

      const jump = e.target.closest('[data-jump-date]');
      if (jump) {
        state.activeDate = jump.dataset.jumpDate;
        renderAll();
        if (els.dialogDates.open) els.dialogDates.close();
        els.feedScroll.scrollTop = 0;
        return;
      }

      const mf = e.target.closest('[data-media-filter]');
      if (mf) { state.mediaFilter = mf.dataset.mediaFilter; renderAll(); return; }

      const ff = e.target.closest('[data-file-filter]');
      if (ff) { state.fileFilter = ff.dataset.fileFilter; renderAll(); return; }

      const copyUrlBtn = e.target.closest('[data-copy-url]');
      if (copyUrlBtn) { copyText(copyUrlBtn.dataset.copyUrl, 'Server link copied'); return; }

      const lb = e.target.closest('[data-open-lightbox]');
      if (lb) { openLightbox(lb.dataset.openLightbox); return; }

      const folderBtn = e.target.closest('[data-open-folder]');
      if (folderBtn) { openFolderDialog(folderBtn.dataset.openFolder); return; }

      const replyBtn = e.target.closest('[data-reply-id]');
      if (replyBtn) {
        const item = state.items.find((x) => x.id === replyBtn.dataset.replyId);
        if (item) {
          state.replyTo = item;
          els.replyBannerText.textContent = `Replying to ${item.deviceName}: ${(item.text || item.title || item.fileName || item.folderName || '').slice(0, 60)}`;
          els.replyBanner.hidden = false;
          els.composerInput.focus();
        }
        return;
      }

      const copyItemBtn = e.target.closest('[data-copy-item]');
      if (copyItemBtn) {
        const item = state.items.find((x) => x.id === copyItemBtn.dataset.copyItem);
        if (!item) return;
        let payload = '';
        let toastLabel = 'Copied';
        if (item.kind === 'chat') {
          payload = item.text || '';
          toastLabel = 'Message copied';
        } else if (item.kind === 'note') {
          payload = item.title ? `${item.title}\n${item.text || ''}` : (item.text || '');
          toastLabel = 'Note copied';
        } else if (item.kind === 'folder') {
          payload = `${location.origin}${folderZipUrl(item.id)}`;
          toastLabel = 'Folder link copied';
        } else {
          payload = `${location.origin}${mediaUrl(item.id)}`;
          toastLabel = 'File link copied';
        }
        copyText(payload, toastLabel);
        const labelEl = copyItemBtn.querySelector('span');
        copyItemBtn.classList.add('is-copied');
        if (labelEl) labelEl.textContent = 'Copied';
        clearTimeout(copyItemBtn._copyTimer);
        copyItemBtn._copyTimer = setTimeout(() => {
          copyItemBtn.classList.remove('is-copied');
          if (labelEl) labelEl.textContent = 'Copy';
        }, 1400);
        return;
      }

      const editNoteBtn = e.target.closest('[data-edit-note]');
      if (editNoteBtn) {
        const item = state.items.find((x) => x.id === editNoteBtn.dataset.editNote);
        if (item) openNoteDialog(item);
        return;
      }

      const pinBtn = e.target.closest('[data-pin-id]');
      if (pinBtn) {
        const item = state.items.find((x) => x.id === pinBtn.dataset.pinId);
        if (item) {
          apiFetch(`/api/items/${encodeURIComponent(item.id)}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ pinned: !item.pinned }),
          }).catch((err) => showToast(err.message));
        }
        return;
      }

      const delBtn = e.target.closest('[data-delete-id]');
      if (delBtn) {
        const id = delBtn.dataset.deleteId;
        const item = state.items.find((x) => x.id === id);
        if (!item) return;
        const label = item.fileName || item.folderName || item.title || 'this message';
        confirmDelete('Delete item?', `Remove "${label}" permanently from the server folder?`).then((yes) => {
          if (!yes) return;
          apiFetch(`/api/items/${encodeURIComponent(id)}`, { method: 'DELETE' })
            .then(() => showToast('Deleted'))
            .catch((err) => showToast(err.message));
        });
        return;
      }

      const cancelTransfer = e.target.closest('[data-cancel-transfer]');
      if (cancelTransfer) {
        const t = state.transfers.get(cancelTransfer.dataset.cancelTransfer);
        if (t) {
          t.cancelled = true;
          t.status = 'cancelled';
          for (const xhr of t.xhrs) try { xhr.abort(); } catch {}
          renderTransfers();
        }
      }
    });

    // Checklist toggles
    els.feedInner.addEventListener('change', (e) => {
      const cb = e.target.closest('[data-check-item]');
      if (!cb) return;
      const item = state.items.find((x) => x.id === cb.dataset.checkItem);
      if (!item) return;
      const lineIdx = Number(cb.dataset.checkLine);
      const lines = String(item.text || '').split('\n');
      if (lines[lineIdx] === undefined) return;
      lines[lineIdx] = cb.checked ? lines[lineIdx].replace(/\[ \]/, '[x]') : lines[lineIdx].replace(/\[[xX]\]/, '[ ]');
      apiFetch(`/api/items/${encodeURIComponent(item.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: lines.join('\n') }),
      }).catch((err) => showToast(err.message));
    });

    // Composer
    $('#btn-send').addEventListener('click', sendChatMessage);
    els.composerInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && window.innerWidth > 820) {
        e.preventDefault();
        sendChatMessage();
      }
    });
    els.composerInput.addEventListener('input', () => {
      els.composerInput.style.height = 'auto';
      els.composerInput.style.height = Math.min(132, els.composerInput.scrollHeight) + 'px';
    });
    $('#btn-cancel-reply').addEventListener('click', clearReply);

    els.composerInput.addEventListener('paste', (e) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      const files = [];
      for (const it of items) {
        if (it.kind === 'file') {
          const f = it.getAsFile();
          if (f) files.push(f);
        }
      }
      if (files.length > 0) { e.preventDefault(); uploadMultipleFiles(files); }
    });

    els.inputMedia.addEventListener('change', () => {
      if (els.inputMedia.files?.length) uploadMultipleFiles(els.inputMedia.files);
      els.inputMedia.value = '';
    });
    els.inputFiles.addEventListener('change', () => {
      if (els.inputFiles.files?.length) uploadMultipleFiles(els.inputFiles.files);
      els.inputFiles.value = '';
    });
    els.inputFolder.addEventListener('change', () => {
      const files = [...(els.inputFolder.files || [])];
      if (!files.length) return;
      const firstRel = files[0].webkitRelativePath || files[0].name;
      const folderName = firstRel.includes('/') ? firstRel.split('/')[0] : 'Folder';
      uploadFolderBundle(folderName, files.map((file) => {
        const rel = file.webkitRelativePath || file.name;
        return { file, relativePath: rel.includes('/') ? rel.split('/').slice(1).join('/') : rel };
      }));
      els.inputFolder.value = '';
    });

    els.btnClearTransfers.addEventListener('click', () => {
      for (const [k, v] of state.transfers.entries()) if (v.status !== 'uploading') state.transfers.delete(k);
      renderTransfers();
    });

    // Global Drag & Drop
    let dragDepth = 0;
    window.addEventListener('dragenter', (e) => {
      if (!e.dataTransfer?.types?.includes('Files')) return;
      e.preventDefault(); dragDepth++; els.dropOverlay.hidden = false;
    });
    window.addEventListener('dragover', (e) => {
      if (!e.dataTransfer?.types?.includes('Files')) return;
      e.preventDefault();
    });
    window.addEventListener('dragleave', () => {
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) els.dropOverlay.hidden = true;
    });
    window.addEventListener('drop', async (e) => {
      e.preventDefault(); dragDepth = 0; els.dropOverlay.hidden = true;
      const dtItems = e.dataTransfer?.items;
      if (dtItems && dtItems.length && dtItems[0].webkitGetAsEntry) {
        const looseFiles = [];
        for (const it of dtItems) {
          const entry = it.webkitGetAsEntry();
          if (!entry) continue;
          if (entry.isDirectory) {
            const walked = await walkEntry(entry, '');
            uploadFolderBundle(entry.name, walked.map((w) => ({
              file: w.file,
              relativePath: w.relativePath.includes('/') ? w.relativePath.split('/').slice(1).join('/') : w.relativePath,
            })));
          } else if (entry.isFile) {
            looseFiles.push(await new Promise((res, rej) => entry.file(res, rej)));
          }
        }
        if (looseFiles.length) uploadMultipleFiles(looseFiles);
      } else if (e.dataTransfer?.files?.length) {
        uploadMultipleFiles(e.dataTransfer.files);
      }
    });

    // Settings & Hub buttons
    $('#btn-copy-url').addEventListener('click', () => copyText(state.info?.primaryUrl || location.origin, 'Server link copied'));
    $('#btn-open-settings').addEventListener('click', () => els.dialogSettings.showModal());
    $('#btn-mobile-hub').addEventListener('click', () => els.dialogSettings.showModal());
    $('#btn-mobile-dates').addEventListener('click', () => els.dialogDates.showModal());

    // Save server group name & password (Server only)
    $('#btn-save-server-config').addEventListener('click', async () => {
      const groupName = els.groupNameInput.value.trim();
      const newPassword = els.groupPasswordInput.value;
      try {
        const res = await apiFetch('/api/server/config', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ groupName, newPassword }),
        });
        els.groupPasswordInput.value = '';
        if (state.info) {
          state.info.groupName = res.groupName;
          state.info.passwordRequired = res.passwordRequired;
        }
        renderServerIdentity();
        showToast(res.passwordChanged ? 'Group password updated' : 'Group settings saved');
      } catch (err) {
        showToast(err.message);
      }
    });

    $('#btn-clear-group-pw').addEventListener('click', async () => {
      const yes = await confirmDelete('Remove group password?', 'Anyone on your Wi-Fi will be able to join without a password.');
      if (!yes) return;
      try {
        const res = await apiFetch('/api/server/config', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ clearPassword: true }),
        });
        if (state.info) state.info.passwordRequired = res.passwordRequired;
        renderServerIdentity();
        showToast('Group password removed');
      } catch (err) {
        showToast(err.message);
      }
    });

    $('#btn-leave-group').addEventListener('click', () => {
      saveToken('');
      if (state.eventSource) try { state.eventSource.close(); } catch {}
      if (state.info?.passwordRequired) promptJoin('Enter the group password to re-join.');
      else showToast('Disconnected from group session');
    });

    $('#btn-save-device').addEventListener('click', () => {
      const next = els.settingsDeviceName.value.trim().slice(0, 40);
      if (!next) return;
      state.deviceName = next;
      try { localStorage.setItem('anonlink_device_name', next); } catch {}
      syncAndroidSession();
      connectEvents();
      renderAll();
      showToast('Device renamed');
    });

    document.querySelectorAll('.seg-btn[data-theme]').forEach((btn) => {
      btn.addEventListener('click', () => applyTheme(btn.dataset.theme));
    });

    // Join Group form (Client password auth)
    els.joinForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const devName = els.joinDeviceInput.value.trim().slice(0, 40) || state.deviceName;
      const password = els.joinPasswordInput.value;
      try {
        const res = await fetch('/api/auth/join', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ password, deviceId: state.deviceId, deviceName: devName }),
        });
        const j = await res.json().catch(() => ({}));
        if (!res.ok || !j.ok) {
          els.joinError.textContent = j.error || 'Incorrect password. Try again.';
          els.joinError.hidden = false;
          return;
        }
        state.deviceName = devName;
        try { localStorage.setItem('anonlink_device_name', devName); } catch {}
        els.settingsDeviceName.value = devName;
        saveToken(j.token);
        els.dialogJoin.close();
        await loadInfo();
        await loadItems();
        connectEvents();
        scrollFeedToBottom(false);
        showToast(`Joined ${j.groupName || 'group'}`);
      } catch {
        els.joinError.textContent = 'Could not reach server. Try again.';
        els.joinError.hidden = false;
      }
    });

    // Note dialog
    $('#btn-close-note').addEventListener('click', () => els.dialogNote.close());
    $('#btn-cancel-note').addEventListener('click', () => els.dialogNote.close());
    els.noteForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const title = els.noteTitleInput.value.trim();
      const text = els.noteBodyInput.value;
      if (!text.trim() && !title) return;
      try {
        if (state.editingNoteId) {
          await apiFetch(`/api/items/${encodeURIComponent(state.editingNoteId)}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ title, text }),
          });
          showToast('Note updated');
        } else {
          await apiFetch('/api/chat', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ kind: 'note', title, text, deviceName: state.deviceName }),
          });
          showToast('Note saved');
        }
        els.dialogNote.close();
      } catch (err) {
        showToast(err.message);
      }
    });

    // Lightbox nav + mobile swipe
    els.lightboxPrev.addEventListener('click', () => {
      if (state.lightboxIndex > 0) { state.lightboxIndex--; renderLightboxItem(); }
    });
    els.lightboxNext.addEventListener('click', () => {
      if (state.lightboxIndex < state.lightboxList.length - 1) { state.lightboxIndex++; renderLightboxItem(); }
    });
    let touchStartX = 0;
    els.lightboxStage.addEventListener('touchstart', (e) => { touchStartX = e.changedTouches[0].clientX; }, { passive: true });
    els.lightboxStage.addEventListener('touchend', (e) => {
      const dx = e.changedTouches[0].clientX - touchStartX;
      if (dx > 50 && state.lightboxIndex > 0) { state.lightboxIndex--; renderLightboxItem(); }
      else if (dx < -50 && state.lightboxIndex < state.lightboxList.length - 1) { state.lightboxIndex++; renderLightboxItem(); }
    }, { passive: true });

    els.lightboxDelete.addEventListener('click', async () => {
      const item = state.lightboxList[state.lightboxIndex];
      if (!item) return;
      const yes = await confirmDelete('Delete file?', `Remove "${item.fileName}" permanently?`);
      if (!yes) return;
      try {
        await apiFetch(`/api/items/${encodeURIComponent(item.id)}`, { method: 'DELETE' });
        els.dialogLightbox.close();
        showToast('Deleted');
      } catch (err) {
        showToast(err.message);
      }
    });
    els.dialogLightbox.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowLeft' && state.lightboxIndex > 0) { state.lightboxIndex--; renderLightboxItem(); }
      else if (e.key === 'ArrowRight' && state.lightboxIndex < state.lightboxList.length - 1) { state.lightboxIndex++; renderLightboxItem(); }
    });
    els.dialogLightbox.addEventListener('close', () => { els.lightboxMedia.innerHTML = ''; });

    els.folderSearch.addEventListener('input', () => renderFolderDialogTree());
    window.addEventListener('storage', (e) => { if (e.key === 'color-scheme') applyTheme(getStoredTheme()); });
  }

  init();
})();
