/* 备忘录 v2 · 数据存储、原生桥接、AES-256 加密与智能文件夹引擎 */
'use strict';

const Bridge = (function () {
  const isWV2 = !!(window.chrome && window.chrome.webview);
  let seq = 1;
  const pending = new Map();

  if (isWV2) {
    window.chrome.webview.addEventListener('message', (ev) => {
      const msg = typeof ev.data === 'string' ? JSON.parse(ev.data) : ev.data;
      if (msg && msg.reqId && pending.has(msg.reqId)) {
        const { resolve, reject } = pending.get(msg.reqId);
        pending.delete(msg.reqId);
        if (msg.ok === false) reject(new Error(msg.error || 'Host error'));
        else resolve(msg.data);
      } else if (msg && msg.event && window.onHostEvent) {
        window.onHostEvent(msg.event, msg.data);
      }
    });
  }

  function call(cmd, payload) {
    if (isWV2) {
      return new Promise((resolve, reject) => {
        const reqId = seq++;
        pending.set(reqId, { resolve, reject });
        window.chrome.webview.postMessage(JSON.stringify({ reqId, cmd, payload: payload || {} }));
      });
    }
    return fallbackCall(cmd, payload || {});
  }

  // 浏览器环境兜底（用于独立调试预览）
  async function fallbackCall(cmd, p) {
    const LS_KEY = 'memo_v2_store';
    const LS_BACKUP = LS_KEY + '_backup';
    if (cmd === 'loadStore') {
      return { storeJson: localStorage.getItem(p.backup ? LS_BACKUP : LS_KEY), migratedNotes: [], dataPath: '浏览器本地存储 (LocalStorage)' };
    }
    if (cmd === 'saveStore') {
      const previous = localStorage.getItem(LS_KEY);
      if (p.secureBackup) localStorage.removeItem(LS_BACKUP);
      try {
        localStorage.setItem(LS_KEY, p.json);
      } catch (e) {
        if (p.preserveBackup || e.name !== 'QuotaExceededError' || localStorage.getItem(LS_BACKUP) === null) throw e;
        localStorage.removeItem(LS_BACKUP);
        localStorage.setItem(LS_KEY, p.json);
      }
      if (!p.preserveBackup && previous !== null) {
        try { localStorage.setItem(LS_BACKUP, p.secureBackup ? p.json : previous); }
        catch (e) { if (e.name !== 'QuotaExceededError') throw e; }
      }
      return { ok: true };
    }
    if (cmd === 'saveMedia') {
      const url = 'data:image/' + (p.ext === 'jpg' ? 'jpeg' : p.ext) + ';base64,' + p.base64;
      return { fileName: uid() + '.' + p.ext, url };
    }
    if (cmd === 'pickImages') {
      return new Promise((resolve) => {
        const inp = h('input', { type: 'file', accept: 'image/*', multiple: true });
        inp.onchange = async () => {
          const out = [];
          for (const f of Array.from(inp.files || [])) {
            const dataUrl = await new Promise(r => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(f); });
            out.push({ fileName: f.name, url: dataUrl });
          }
          resolve(out);
        };
        inp.oncancel = () => resolve([]);
        inp.click();
      });
    }
    if (cmd === 'pickFiles') {
      return new Promise((resolve) => {
        const inp = h('input', { type: 'file', multiple: true });
        inp.onchange = async () => {
          const out = [];
          for (const f of Array.from(inp.files || [])) {
            const dataUrl = await new Promise(r => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(f); });
            const ext = (f.name.split('.').pop() || 'bin').toLowerCase();
            out.push({ fileName: f.name, origName: f.name, size: f.size, ext, url: dataUrl });
          }
          resolve(out);
        };
        inp.oncancel = () => resolve([]);
        inp.click();
      });
    }
    if (cmd === 'saveFile') {
      const ext = ((p.origName || '').split('.').pop() || 'bin').toLowerCase();
      const mime = ext === 'pdf' ? 'application/pdf' : 'application/octet-stream';
      return { fileName: p.origName || ('file.' + ext), origName: p.origName || 'file', size: Math.round((p.base64 || '').length * 0.75), ext, url: 'data:' + mime + ';base64,' + p.base64 };
    }
    if (cmd === 'fetchUrlMeta') {
      let host = p.url || '';
      try { host = new URL(p.url).hostname; } catch (e) { }
      return { url: p.url, title: host, desc: '', host };
    }
    if (cmd === 'importAppleNotes' || cmd === 'importMarkdown') {
      return new Promise((resolve) => {
        const inp = h('input', { type: 'file', accept: '.md,.markdown,.html,.htm,.txt,.rtf', multiple: true });
        inp.onchange = async () => {
          const out = [];
          for (const f of Array.from(inp.files || [])) {
            const ext = (f.name.split('.').pop() || 'txt').toLowerCase();
            const fmt = (ext === 'html' || ext === 'htm') ? 'html' : (ext === 'md' || ext === 'markdown') ? 'md' : 'txt';
            out.push({ name: f.name.replace(/\.[^.]+$/, ''), format: fmt, content: await f.text(), folders: [], created: f.lastModified || Date.now(), modified: f.lastModified || Date.now(), extraAttachments: [] });
          }
          resolve(out);
        };
        inp.oncancel = () => resolve([]);
        inp.click();
      });
    }
    if (cmd === 'openMediaFile' || cmd === 'revealMediaFile') { UI.toast('桌面版可直接打开或定位本地附件'); return {}; }
    if (cmd === 'setTrayConfig') return { hotkeyActive: true };
    if (cmd === 'openQuickNote') return {};
    if (cmd === 'exportFile') {
      const blob = new Blob([p.content], { type: 'text/plain;charset=utf-8' });
      const a = h('a', { href: URL.createObjectURL(blob), download: p.defaultName || '备忘录.md' });
      document.body.appendChild(a); a.click(); a.remove();
      return { saved: true, path: p.defaultName };
    }
    if (cmd === 'openExternal') { window.open(p.url, '_blank', 'noopener'); return {}; }
    if (cmd === 'openDataFolder') { UI.toast('桌面版可打开本地数据目录'); return {}; }
    if (cmd === 'setTheme') return {};
    if (cmd === 'print') { window.print(); return {}; }
    return {};
  }

  return { isWV2, call };
})();

/* ---------------- AES-256-GCM 密码学模块 ---------------- */
const CryptoBox = (function () {
  function b64(buf) {
    const bytes = new Uint8Array(buf);
    const parts = [];
    for (let i = 0; i < bytes.length; i += 32768) {
      parts.push(String.fromCharCode(...bytes.subarray(i, i + 32768)));
    }
    return btoa(parts.join(''));
  }
  const unb64 = str => Uint8Array.from(atob(str), c => c.charCodeAt(0));
  const enc = new TextEncoder(), dec = new TextDecoder();

  async function deriveWrappingKey(password, saltBytes) {
    const keyMat = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey(
      { name: 'PBKDF2', salt: saltBytes, iterations: 120000, hash: 'SHA-256' },
      keyMat,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt']
    );
  }

  async function createVault(password, hint) {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const rawVault = crypto.getRandomValues(new Uint8Array(32));
    const wrapKey = await deriveWrappingKey(password, salt);
    const wrapped = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, wrapKey, rawVault);
    const vaultKey = await crypto.subtle.importKey('raw', rawVault, { name: 'AES-GCM' }, true, ['encrypt', 'decrypt']);
    return {
      config: { salt: b64(salt), iv: b64(iv), wrapped: b64(wrapped), hint: hint || '' },
      vaultKey,
    };
  }

  async function unlockVault(password, config) {
    const wrapKey = await deriveWrappingKey(password, unb64(config.salt));
    const rawVault = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(config.iv) }, wrapKey, unb64(config.wrapped));
    return crypto.subtle.importKey('raw', rawVault, { name: 'AES-GCM' }, true, ['encrypt', 'decrypt']);
  }

  async function rewrapVault(vaultKey, newPassword, newHint) {
    const rawVault = await crypto.subtle.exportKey('raw', vaultKey);
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const wrapKey = await deriveWrappingKey(newPassword, salt);
    const wrapped = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, wrapKey, rawVault);
    return { salt: b64(salt), iv: b64(iv), wrapped: b64(wrapped), hint: newHint || '' };
  }

  async function encryptText(vaultKey, plainStr) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, vaultKey, enc.encode(plainStr));
    return { iv: b64(iv), ct: b64(ct) };
  }

  async function decryptText(vaultKey, pack) {
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(pack.iv) }, vaultKey, unb64(pack.ct));
    return dec.decode(pt);
  }

  return { createVault, unlockVault, rewrapVault, encryptText, decryptText };
})();

/* ---------------- Store ---------------- */
const Store = (function () {
  const TRASH_TTL = 30 * 86400 * 1000;

  let data = null;
  let dataPath = '';
  let appVersion = '';
  let sessionVaultKey = null;
  const sessionHtml = new Map(); // noteId -> decrypted html in RAM
  const pendingEncryptedEdits = new Map(); // noteId -> latest encryption completion
  let saveQueue = Promise.resolve();
  let privacyRevision = 0;
  let savedPrivacyRevision = 0;
  let locking = null;
  let idleTimer = null;

  const DEFAULT_SETTINGS = {
    theme: 'system',
    sortBy: 'edited',
    sortDir: 'desc',
    groupByDate: true,
    newNoteStart: 'h1',
    autoSortChecklist: true,
    defaultPaper: 'none',
    mathMode: 'suggest',
    autoLockMinutes: 15,
    sidebarWidth: 224,
    listWidth: 296,
    sidebarCollapsed: false,
    viewMode: 'list',
    closeToTray: true,
    quickNoteHotkey: 'ctrl+alt+n',
    desktopNoteEnabled: true,
    desktopNoteId: null,
    desktopStickyIds: [],
    desktopStickyPinned: false,
    desktopPendingColor: 'butter',
  };

  function makeInitialStore() {
    const now = Date.now();
    const welcomeHtml = [
      '<h1>欢迎使用备忘录</h1>',
      '<div>这是一份完全保存在本机的 iOS 风格备忘录，支持富文本、清单、折叠章节、数学计算与密码锁定。 #使用指南</div>',
      '<h2>常用功能速览</h2>',
      '<ul class="checklist">',
      '<li data-checked="true">点击圆圈勾选待办事项（已勾选项可自动沉底）</li>',
      '<li data-checked="false">选中文字点击上方 <b>Aa</b> 试试五色双色调高亮：<mark class="hl-orange">重点账号</mark>、<mark class="hl-mint">灵感闪现</mark>、<mark class="hl-purple">待跟进</mark></li>',
      '<li data-checked="false">把鼠标移到标题左侧箭头，可一键折叠或展开整个章节</li>',
      '<li data-checked="false">输入 <b>&gt;&gt;</b> 可快速链接到其他备忘录或本篇章节</li>',
      '<li data-checked="false">需要存敏感账号时，点右上角锁图标开启 AES-256 加密锁定</li>',
      '</ul>',
      '<h2>数学备忘录示例</h2>',
      '<div>月费 = 28</div>',
      '<div>年付参考：月费 * 12 * 0.85 = <span class="math-res">285.6</span></div>',
    ].join('');
    const note = buildNoteFromHtml({
      id: uid(),
      folderId: 'notes',
      html: welcomeHtml,
      created: now,
      modified: now,
    });
    return {
      version: 2,
      folders: [
        { id: 'notes', name: '备忘录', parentId: null, system: true, sortBy: null, sortDir: null, collapsed: false },
      ],
      smartFolders: [],
      notes: [note],
      lockConfig: null,
      settings: Object.assign({}, DEFAULT_SETTINGS),
    };
  }

  function analyzeHtml(html) {
    const t = document.createElement('template');
    t.innerHTML = html || '';
    const text = htmlToText(html || '');
    const tp = titleAndPreview(text);
    const tags = extractTags(text);
    const checkItems = $$('ul.checklist > li', t.content);
    const hasChecklist = checkItems.length > 0;
    const todoTotal = checkItems.length;
    const todoDone = checkItems.filter(li => li.getAttribute('data-checked') === 'true').length;
    const hasUnchecked = todoDone < todoTotal;

    const attachments = [];
    $$('img', t.content).forEach(im => {
      const src = im.getAttribute('src') || '';
      const fn = im.getAttribute('data-file') || src.split('/').pop() || '图片';
      const isSketch = im.hasAttribute('data-sketch') || fn.startsWith('sketch_');
      attachments.push({ kind: isSketch ? 'sketch' : 'image', url: src, fileName: fn, name: isSketch ? '手绘涂鸦' : fn });
    });
    $$('.att-card', t.content).forEach(card => {
      const ext = (card.getAttribute('data-ext') || '').toLowerCase();
      attachments.push({
        kind: ext === 'pdf' ? 'pdf' : 'file',
        url: card.getAttribute('data-url') || '',
        fileName: card.getAttribute('data-file') || '',
        name: card.getAttribute('data-name') || '附件',
        size: Number(card.getAttribute('data-size')) || 0,
        ext,
      });
    });
    $$('.link-card', t.content).forEach(lc => {
      const u = lc.getAttribute('data-url') || '';
      if (u) attachments.push({
        kind: 'link',
        url: u,
        name: lc.getAttribute('data-title') || u,
        desc: lc.getAttribute('data-desc') || '',
        host: lc.getAttribute('data-host') || '',
      });
    });
    $$('a[href]', t.content).forEach(a => {
      const href = a.getAttribute('href') || '';
      if (/^https?:\/\//i.test(href)) {
        attachments.push({ kind: 'link', url: href, name: a.textContent.trim() || href, desc: '', host: '' });
      }
    });

    const firstImg = $('img', t.content);
    const hasAttachment = attachments.length > 0 || !!$('table', t.content);
    const thumb = firstImg ? (firstImg.getAttribute('src') || null) : null;
    return {
      title: tp.title || '新备忘录',
      preview: tp.preview || '无附加文本',
      plain: text,
      tags,
      attachments,
      hasChecklist,
      hasUnchecked,
      todoTotal,
      todoDone,
      hasAttachment,
      thumb,
    };
  }

  function buildNoteFromHtml(base) {
    const meta = analyzeHtml(base.html || '');
    return Object.assign({
      id: uid(),
      folderId: 'notes',
      html: '',
      paper: 'none',
      pinned: false,
      locked: false,
      enc: null,
      created: Date.now(),
      modified: Date.now(),
      deletedAt: null,
    }, base, meta);
  }

  const saveDebounced = debounce(() => persistNow(), 350);

  function protectionRoot(folderId, folders) {
    let root = null;
    let folder = folders.get(folderId);
    const visited = new Set();
    while (folder && !visited.has(folder.id)) {
      if (folder.protected) root = folder;
      visited.add(folder.id);
      folder = folders.get(folder.parentId);
    }
    return root;
  }

  function folderProtection(id) {
    return protectionRoot(id, new Map(data.folders.map(f => [f.id, f])));
  }
  function isFolderProtected(id) { return !!folderProtection(id); }
  function isFolderSealed(id) {
    const root = folderProtection(id);
    return !!(root && root.vault);
  }
  function requireOpenFolder(id) {
    if (isFolderSealed(id)) throw new Error('请先解锁文件夹。');
  }

  // Only the outermost protected folder is visible on disk. A separately protected
  // child keeps its flag inside the parent's ciphertext when the parent is opened.
  async function writeSnapshot() {
    if (!data) return;
    const revision = privacyRevision;
    const disk = JSON.parse(JSON.stringify(data));
    const folders = new Map(disk.folders.map(f => [f.id, f]));
    const owners = new Map();
    const groups = new Map();
    for (const folder of disk.folders) {
      const owner = protectionRoot(folder.id, folders);
      if (!owner) continue;
      owners.set(folder.id, owner);
      if (owner.vault) continue; // ciphertext loaded from disk and still closed
      if (!groups.has(owner.id)) groups.set(owner.id, { rootId: owner.id, folders: [], notes: [] });
      groups.get(owner.id).folders.push(folder);
    }
    disk.notes = disk.notes.filter(note => {
      const owner = owners.get(note.folderId);
      if (!owner) return true;
      if (owner.vault) throw new Error('文件夹已锁定，无法写入新内容。');
      groups.get(owner.id).notes.push(note);
      return false;
    });
    disk.folders = disk.folders.filter(f => !owners.has(f.id) || owners.get(f.id) === f);
    const key = sessionVaultKey;
    for (const [id, group] of groups) {
      if (!key) throw new Error('请先解锁文件夹。');
      const root = folders.get(id);
      const vault = await CryptoBox.encryptText(key, JSON.stringify(group));
      const shell = { id: root.id, name: root.name, parentId: root.parentId, system: !!root.system, protected: true, vault };
      disk.folders[disk.folders.indexOf(root)] = shell;
    }
    const finalizeMedia = key && await FolderMedia.prepare(
      Array.from(groups.values()).flatMap(group => group.notes), disk.notes, key);
    await Bridge.call('saveStore', { json: JSON.stringify(disk), secureBackup: revision > savedPrivacyRevision });
    savedPrivacyRevision = revision;
    if (finalizeMedia) await finalizeMedia();
    return disk;
  }

  function persistNow(requireSuccess = false) {
    const saving = saveQueue.then(writeSnapshot);
    // Preserve save order even when an earlier write failed.
    saveQueue = saving.catch(e => console.error('Save failed:', e));
    return requireSuccess ? saving : saveQueue;
  }

  async function finishEncryptedEdits() {
    while (pendingEncryptedEdits.size) {
      const [id, pending] = pendingEncryptedEdits.entries().next().value;
      try {
        await pending;
      } catch (e) {
        if (pendingEncryptedEdits.get(id) !== pending) continue;
        if (!sessionVaultKey || !sessionHtml.has(id)) throw new Error('加锁笔记有未保存的修改，请先检查该笔记。');
        await encryptEdit(getNote(id), sessionHtml.get(id));
      }
    }
  }

  async function flushForUpdate() {
    if (!data) throw new Error('笔记仍在加载，请稍后再试。');
    await finishEncryptedEdits();
    saveDebounced.cancel();
    return persistNow(true);
  }

  async function loadLibrary() {
    let readError = null;
    for (const backup of [false, true]) {
      let res, parsed;
      try {
        res = await Bridge.call('loadStore', { backup });
        if (res.storeJson === null) {
          if (backup && !readError) return { res, parsed: null };
          continue;
        }
        parsed = JSON.parse(res.storeJson);
        const records = list => Array.isArray(list) && list.every(item => item && typeof item.id === 'string');
        if (!parsed || !records(parsed.notes) || (parsed.folders != null && !records(parsed.folders)) ||
            (parsed.smartFolders != null && !records(parsed.smartFolders))) {
          throw new Error('笔记库格式无效。');
        }
      } catch (e) {
        readError = e;
        continue;
      }
      if (backup) {
        await Bridge.call('saveStore', { json: res.storeJson, preserveBackup: true });
        UI.toast('已从上次备份恢复笔记库');
      }
      return { res, parsed };
    }
    throw new Error('无法读取笔记库及其备份。请检查存储权限，或恢复可用的备份后重试。');
  }

  async function init() {
    const { res, parsed } = await loadLibrary();
    dataPath = res.dataPath || '';
    if (res.appVersion) appVersion = res.appVersion;
    data = parsed;
    if (!data) {
      data = makeInitialStore();
      if (Array.isArray(res.migratedNotes) && res.migratedNotes.length > 0) {
        const migrated = res.migratedNotes.map(m => buildNoteFromHtml({
          id: uid(),
          folderId: 'notes',
          html: textToHtml(m.content || ''),
          created: m.modified || Date.now(),
          modified: m.modified || Date.now(),
          deletedAt: m.trashed ? (m.modified || Date.now()) : null,
        }));
        const hasActiveMigrated = migrated.some(n => !n.deletedAt);
        data.notes = hasActiveMigrated ? migrated : data.notes.concat(migrated);
      }
      await persistNow(true);
    } else {
      data.settings = Object.assign({}, DEFAULT_SETTINGS, data.settings || {});
      if (!data.folders || !data.folders.find(f => f.id === 'notes')) {
        data.folders = [{ id: 'notes', name: '备忘录', parentId: null, system: true }].concat(data.folders || []);
      }
      data.smartFolders = data.smartFolders || [];
    }
    purgeExpiredTrash();
    resetIdleLockTimer();
    ['mousedown', 'keydown', 'mousemove', 'touchstart'].forEach(ev =>
      window.addEventListener(ev, () => { if (sessionVaultKey) resetIdleLockTimer(); }, { passive: true })
    );
    return data;
  }

  function purgeExpiredTrash() {
    const cutoff = Date.now() - TRASH_TTL;
    const before = data.notes.length;
    data.notes = data.notes.filter(n => !n.deletedAt || n.deletedAt > cutoff);
    if (data.notes.length !== before) saveDebounced();
  }

  function resetIdleLockTimer() {
    clearTimeout(idleTimer);
    const mins = Number(data && data.settings && data.settings.autoLockMinutes) || 0;
    if (mins > 0 && sessionVaultKey) {
      idleTimer = setTimeout(async () => {
        try {
          await lockSessionNow();
          if (window.App && App.onSessionLocked) App.onSessionLocked();
        } catch (e) {
          UI.toast('自动上锁失败：' + e.message);
          resetIdleLockTimer();
        }
      }, mins * 60 * 1000);
    }
  }

  /* ---------------- 锁定 / 解锁逻辑 ---------------- */
  function hasPassword() { return !!(data && data.lockConfig); }
  function isUnlockedSession() { return !!sessionVaultKey; }
  function getPasswordHint() { return (data && data.lockConfig && data.lockConfig.hint) || ''; }

  async function setupPassword(password, hint) {
    const res = await CryptoBox.createVault(password, hint);
    await FolderMedia.unlock(res.vaultKey);
    data.lockConfig = res.config;
    sessionVaultKey = res.vaultKey;
    resetIdleLockTimer();
    await persistNow(true);
  }

  async function openFolderVaults(key) {
    if (locking) await locking;
    const shells = data.folders.filter(f => f.vault);
    const contents = [];
    for (const shell of shells) {
      const group = JSON.parse(await CryptoBox.decryptText(key, shell.vault));
      if (group.rootId !== shell.id || !group.folders.some(f => f.id === shell.id) || !Array.isArray(group.notes)) {
        throw new Error('加密文件夹数据不完整。');
      }
      contents.push(group);
    }
    await FolderMedia.unlock(key);
    for (const group of contents) {
      const root = getFolder(group.rootId);
      if (!root.vault) continue;
      delete root.vault;
      for (const folder of group.folders) {
        if (folder.id === root.id) Object.assign(root, folder);
        else data.folders.push(folder);
      }
      for (const note of group.notes) data.notes.push(note);
    }
    sessionVaultKey = key;
    resetIdleLockTimer();
    purgeExpiredTrash();
    // Retry any interrupted media conversion after unlocking.
    if (shells.length) await persistNow(true);
  }

  async function unlockWithPassword(password) {
    if (!data.lockConfig) return false;
    let key;
    try {
      key = await CryptoBox.unlockVault(password, data.lockConfig);
    } catch (e) {
      return false;
    }
    await openFolderVaults(key);
    return true;
  }

  async function changePassword(oldPw, newPw, newHint) {
    const vk = await CryptoBox.unlockVault(oldPw, data.lockConfig);
    await openFolderVaults(vk);
    data.lockConfig = await CryptoBox.rewrapVault(vk, newPw, newHint);
    await persistNow(true);
  }

  function lockSessionNow() {
    if (!locking) locking = sealSession().finally(() => { locking = null; });
    return locking;
  }

  async function sealSession() {
    if (!sessionVaultKey) return;
    if (typeof Editor !== 'undefined') await Editor.finishTransfers();
    let disk;
    let before;
    do {
      await finishEncryptedEdits();
      before = JSON.stringify(data);
      disk = await flushForUpdate();
    } while (before !== JSON.stringify(data));
    const visible = new Map(disk.folders.map(f => [f.id, f]));
    data.folders = data.folders.filter(f => visible.has(f.id)).map(f => visible.get(f.id).vault ? visible.get(f.id) : f);
    const publicNotes = new Set(disk.notes.map(n => n.id));
    data.notes = data.notes.filter(n => publicNotes.has(n.id));
    sessionVaultKey = null;
    sessionHtml.clear();
    clearTimeout(idleTimer);
    await FolderMedia.lock();
  }

  async function protectFolder(folderId) {
    if (locking) await locking;
    const folder = getFolder(folderId);
    if (!folder || !sessionVaultKey) throw new Error('请先输入备忘录密码。');
    const wasProtected = !!folder.protected;
    folder.protected = true;
    const revision = ++privacyRevision;
    try {
      await flushForUpdate();
    } catch (e) {
      if (!wasProtected && savedPrivacyRevision < revision) delete folder.protected;
      throw e;
    }
  }

  async function unprotectFolder(folderId) {
    if (locking) await locking;
    const folder = getFolder(folderId);
    if (!folder || !sessionVaultKey || folder.vault) throw new Error('请先解锁文件夹。');
    if (!folder.protected) throw new Error('此文件夹继承上级文件夹的保护。');
    delete folder.protected;
    const revision = ++privacyRevision;
    try {
      await flushForUpdate();
    } catch (e) {
      if (savedPrivacyRevision < revision) folder.protected = true;
      throw e;
    }
  }

  async function getNoteHtml(note) {
    if (getNote(note.id) !== note) return null;
    if (!note.locked) return note.html || '';
    const key = sessionVaultKey;
    if (!key) return null;
    if (sessionHtml.has(note.id)) return sessionHtml.get(note.id);
    if (!note.enc) return '';
    const html = await CryptoBox.decryptText(key, note.enc);
    if (sessionVaultKey !== key || getNote(note.id) !== note) return null;
    sessionHtml.set(note.id, html);
    return html;
  }

  async function lockNote(note) {
    if (!sessionVaultKey) throw new Error('未解锁会话');
    const html = note.locked ? (await getNoteHtml(note)) : (note.html || '');
    const meta = analyzeHtml(html);
    note.enc = await CryptoBox.encryptText(sessionVaultKey, html);
    note.locked = true;
    note.title = meta.title;
    // 锁定备忘录不将正文、预览、标签、缩略图落盘
    note.html = '';
    note.preview = '已锁定';
    note.plain = note.title;
    note.hasChecklist = false;
    note.hasUnchecked = false;
    note.hasAttachment = false;
    note.tags = [];
    note.attachments = [];
    note.history = [];
    note.thumb = null;
    sessionHtml.set(note.id, html);
    await persistNow();
  }

  async function unlockRemoveNoteLock(note) {
    const html = await getNoteHtml(note);
    if (html == null) throw new Error('请先输入密码解锁');
    note.locked = false;
    note.enc = null;
    note.html = html;
    Object.assign(note, analyzeHtml(html));
    pendingEncryptedEdits.delete(note.id);
    sessionHtml.delete(note.id);
    await persistNow();
  }

  const MAX_HISTORY = 10;
  const SNAPSHOT_INTERVAL = 3 * 60 * 1000; // 3 分钟自动记录一个历史版本点

  function maybePushHistory(note, prevHtml, newHtml, force) {
    if (!note || note.locked || !prevHtml || prevHtml === newHtml) return;
    const prevTxt = htmlToText(prevHtml).trim();
    if (!prevTxt) return;
    note.history = Array.isArray(note.history) ? note.history : [];
    const last = note.history[0];
    if (last && last.html === prevHtml) return;
    const now = Date.now();
    const diffLen = Math.abs((newHtml || '').length - prevHtml.length);
    if (!force && last && (now - last.ts) < SNAPSHOT_INTERVAL && diffLen < 120) return;
    note.history.unshift({
      ts: note.modified || now,
      html: prevHtml,
      chars: prevTxt.replace(/\s/g, '').length,
    });
    if (note.history.length > MAX_HISTORY) note.history.length = MAX_HISTORY;
  }

  function encryptEdit(note, html) {
    const pending = CryptoBox.encryptText(sessionVaultKey, html).then(ciphertext => {
      // 连续输入时，较早的加密任务可能最后返回。
      if (pendingEncryptedEdits.get(note.id) === pending) {
        note.enc = ciphertext;
        pendingEncryptedEdits.delete(note.id);
      }
    });
    pendingEncryptedEdits.set(note.id, pending);
    return pending;
  }

  async function updateNoteHtml(note, html, touchTime) {
    if (getNote(note.id) !== note) return; // an editor callback from a folder that has just sealed
    const meta = analyzeHtml(html);
    if (!note.locked && note.html) {
      maybePushHistory(note, note.html, html, false);
    }
    if (touchTime !== false) note.modified = Date.now();
    if (note.locked) {
      note.title = meta.title;
      note.preview = '已锁定';
      note.plain = meta.title;
      note.tags = [];
      note.attachments = [];
      note.history = [];
      note.thumb = null;
      note.hasChecklist = false;
      note.hasUnchecked = false;
      note.hasAttachment = false;
      sessionHtml.set(note.id, html);
      await encryptEdit(note, html);
    } else {
      note.html = html;
      Object.assign(note, meta);
    }
    saveDebounced();
  }

  function restoreNoteHistory(note, snapHtml) {
    if (!note || note.locked || !snapHtml) return;
    maybePushHistory(note, note.html, snapHtml, true);
    note.html = snapHtml;
    note.modified = Date.now();
    Object.assign(note, analyzeHtml(snapHtml));
    saveDebounced();
  }

  function attachmentCount() {
    let count = 0;
    for (const note of data.notes) {
      if (note.deletedAt || note.locked) continue;
      if (!Array.isArray(note.attachments)) note.attachments = analyzeHtml(note.html || '').attachments;
      count += note.attachments.length;
    }
    return count;
  }

  function allAttachments() {
    const list = [];
    for (const n of data.notes) {
      if (n.deletedAt || n.locked) continue;
      const atts = Array.isArray(n.attachments) ? n.attachments : analyzeHtml(n.html || '').attachments;
      n.attachments = atts;
      for (const a of atts) {
        list.push(Object.assign({ noteId: n.id, noteTitle: n.title || '新备忘录', modified: n.modified }, a));
      }
    }
    return list;
  }

  function ensureFolderPath(chain, fallbackFolderId) {
    if (!Array.isArray(chain) || !chain.length) {
      const dest = getFolder(fallbackFolderId) ? fallbackFolderId : 'notes';
      requireOpenFolder(dest);
      return dest;
    }
    // Preserve imported folder hierarchies inside the selected private destination.
    let parentId = fallbackFolderId && isFolderProtected(fallbackFolderId) ? fallbackFolderId : null;
    requireOpenFolder(parentId);
    for (const rawName of chain) {
      const name = String(rawName || '').trim();
      if (!name) continue;
      let existing = data.folders.find(f => !f.system && f.parentId === parentId && f.name.toLowerCase() === name.toLowerCase());
      if (!existing) {
        existing = { id: 'f_' + uid(), name, parentId, system: false, sortBy: null, sortDir: null, collapsed: false };
        data.folders.push(existing);
      }
      requireOpenFolder(existing.id);
      parentId = existing.id;
    }
    const dest = parentId || 'notes';
    requireOpenFolder(dest);
    return dest;
  }

  function buildAttachmentCardHtml(att) {
    const ext = String(att.ext || '').toLowerCase();
    const isImg = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp'].includes(ext);
    if (isImg) {
      return '<div><img src="' + esc(att.url) + '" data-file="' + esc(att.fileName) + '" class="img-md"></div>';
    }
    return '<div class="att-card" contenteditable="false" data-file="' + esc(att.fileName) + '" data-url="' + esc(att.url) + '" data-name="' + esc(att.origName || att.fileName) + '" data-size="' + esc(att.size || 0) + '" data-ext="' + esc(ext) + '"></div>';
  }

  function importParsedNotes(items, defaultFolderId) {
    if (!Array.isArray(items) || !items.length) return [];
    const created = [];
    for (const it of items) {
      const folderId = ensureFolderPath(it.folders, defaultFolderId);
      let html = '';
      if (it.format === 'html') html = sanitizeHtml(it.content || '');
      else if (it.format === 'md') html = markdownToHtml(it.content || '');
      else html = textToHtml(it.content || '');

      if (!html.trim() && it.name) {
        html = '<h1>' + esc(it.name) + '</h1>';
      } else if (it.name && htmlToText(html).trim().split('\n')[0] !== it.name && it.format === 'html' && !/^<h[1-3]/i.test(html.trim())) {
        html = '<h1>' + esc(it.name) + '</h1>' + html;
      }

      if (Array.isArray(it.extraAttachments) && it.extraAttachments.length) {
        html += it.extraAttachments.map(buildAttachmentCardHtml).join('');
      }

      const n = buildNoteFromHtml({
        id: uid(),
        folderId,
        html: html || '<h1>' + esc(it.name || '导入备忘录') + '</h1>',
        paper: data.settings.defaultPaper || 'none',
        created: Number(it.created) || Date.now(),
        modified: Number(it.modified) || Date.now(),
      });
      data.notes.unshift(n);
      created.push(n);
    }
    saveDebounced();
    return created;
  }

  /* ---------------- 笔记与文件夹操作 ---------------- */
  function createNote(folderId, initialHtml) {
    const tag = data.settings.newNoteStart || 'h1';
    const html = initialHtml != null ? initialHtml : ('<' + tag + '><br></' + tag + '>');
    const validFolder = (folderId && data.folders.some(f => f.id === folderId)) ? folderId : 'notes';
    requireOpenFolder(validFolder);
    const n = buildNoteFromHtml({
      id: uid(),
      folderId: validFolder,
      html,
      paper: data.settings.defaultPaper || 'none',
      created: Date.now(),
      modified: Date.now(),
    });
    data.notes.unshift(n);
    saveDebounced();
    return n;
  }

  function isNoteEmpty(note) {
    if (!note || note.locked) return false;
    const txt = (note.plain || '').trim();
    return !txt && !note.hasAttachment;
  }

  function trashNotes(ids) {
    const now = Date.now();
    const cleanDesktopRefs = (removedSet) => {
      if (Array.isArray(data.settings.desktopStickyIds)) {
        data.settings.desktopStickyIds = data.settings.desktopStickyIds.filter(id => !removedSet.has(id));
      }
      if (removedSet.has(data.settings.desktopNoteId)) {
        data.settings.desktopNoteId = (data.settings.desktopStickyIds && data.settings.desktopStickyIds[0]) || null;
      }
    };
    const trashedSet = new Set();
    ids.forEach(id => {
      const n = getNote(id);
      if (!n) return;
      trashedSet.add(id);
      if (isNoteEmpty(n)) {
        data.notes = data.notes.filter(x => x.id !== id);
      } else {
        n.deletedAt = now;
        n.pinned = false;
      }
    });
    cleanDesktopRefs(trashedSet);
    saveDebounced();
  }

  function recoverNotes(ids, toFolderId) {
    if (toFolderId && (!getFolder(toFolderId) || isFolderSealed(toFolderId))) return false;
    ids.forEach(id => {
      const n = getNote(id);
      if (!n) return;
      if (toFolderId && !isFolderProtected(n.folderId) && isFolderProtected(toFolderId)) privacyRevision++;
      n.deletedAt = null;
      if (toFolderId) n.folderId = toFolderId;
      else if (!data.folders.some(f => f.id === n.folderId)) n.folderId = 'notes';
    });
    saveDebounced();
    return true;
  }

  function purgeNotes(ids) {
    const set = new Set(ids);
    data.notes = data.notes.filter(n => !set.has(n.id));
    if (Array.isArray(data.settings.desktopStickyIds)) {
      data.settings.desktopStickyIds = data.settings.desktopStickyIds.filter(id => !set.has(id));
    }
    if (set.has(data.settings.desktopNoteId)) {
      data.settings.desktopNoteId = (data.settings.desktopStickyIds && data.settings.desktopStickyIds[0]) || null;
    }
    ids.forEach(id => {
      sessionHtml.delete(id);
      pendingEncryptedEdits.delete(id);
    });
    saveDebounced();
  }

  function moveNotes(ids, folderId) {
    if (!getFolder(folderId) || isFolderSealed(folderId)) return false;
    if (isFolderProtected(folderId) && ids.some(id => getNote(id) && !isFolderProtected(getNote(id).folderId))) privacyRevision++;
    ids.forEach(id => {
      const n = getNote(id);
      if (n) { n.folderId = folderId; n.deletedAt = null; }
    });
    saveDebounced();
    return true;
  }

  function getNote(id) { return data.notes.find(n => n.id === id) || null; }
  function getFolder(id) { return data.folders.find(f => f.id === id) || null; }
  function getSmartFolder(id) { return data.smartFolders.find(f => f.id === id) || null; }

  function createFolder(name, parentId) {
    requireOpenFolder(parentId);
    const f = { id: 'f_' + uid(), name, parentId: parentId || null, system: false, sortBy: null, sortDir: null, collapsed: false };
    data.folders.push(f);
    saveDebounced();
    return f;
  }

  function descendantFolderIds(folderId) {
    const out = [folderId];
    for (let i = 0; i < out.length; i++) {
      data.folders.filter(f => f.parentId === out[i]).forEach(c => out.push(c.id));
    }
    return out;
  }

  function moveFolder(folderId, newParentId) {
    const f = getFolder(folderId);
    if (!f || f.system || isFolderSealed(folderId) || isFolderSealed(newParentId)) return false;
    if (newParentId) {
      const desc = descendantFolderIds(folderId);
      if (desc.includes(newParentId)) return false;
      const pf = getFolder(newParentId);
      if (!pf || pf.system) return false;
    }
    if (!isFolderProtected(folderId) && isFolderProtected(newParentId)) privacyRevision++;
    f.parentId = newParentId || null;
    saveDebounced();
    return true;
  }

  function deleteFolder(folderId) {
    const f = getFolder(folderId);
    if (!f || f.system) return false;
    const ids = new Set(descendantFolderIds(folderId));
    if (data.folders.some(folder => ids.has(folder.id) && folder.protected)) return false;
    const trashFolder = isFolderProtected(f.id) ? f.parentId : 'notes';
    if (isFolderSealed(trashFolder)) return false;
    if (isFolderProtected(trashFolder)) privacyRevision++;
    const now = Date.now();
    data.notes.forEach(n => {
      if (ids.has(n.folderId)) { n.deletedAt = n.deletedAt || now; n.folderId = trashFolder; n.pinned = false; }
    });
    data.folders = data.folders.filter(x => !ids.has(x.id));
    saveDebounced();
    return true;
  }

  /* ---------------- 智能文件夹规则匹配 ---------------- */
  function matchRule(note, r) {
    const now = Date.now();
    switch (r.field) {
      case 'tag':
        if (note.locked) return false;
        if (r.op === 'any_tag') return note.tags && note.tags.length > 0;
        if (r.op === 'no_tag') return !note.tags || note.tags.length === 0;
        if (r.op === 'is') return (note.tags || []).includes(String(r.value || '').toLowerCase().replace(/^#/, ''));
        if (r.op === 'not') return !(note.tags || []).includes(String(r.value || '').toLowerCase().replace(/^#/, ''));
        return true;
      case 'edited': {
        const days = Math.max(1, Number(r.value) || 7);
        const within = (now - note.modified) <= days * 86400000;
        return r.op === 'older' ? !within : within;
      }
      case 'created': {
        const days = Math.max(1, Number(r.value) || 7);
        const within = (now - note.created) <= days * 86400000;
        return r.op === 'older' ? !within : within;
      }
      case 'checklist':
        if (note.locked) return false;
        if (r.op === 'has') return !!note.hasChecklist;
        if (r.op === 'unchecked') return !!note.hasChecklist && !!note.hasUnchecked;
        if (r.op === 'checked_only') return !!note.hasChecklist && !note.hasUnchecked;
        if (r.op === 'none') return !note.hasChecklist;
        return true;
      case 'attachment':
        if (note.locked) return false;
        return r.op === 'none' ? !note.hasAttachment : !!note.hasAttachment;
      case 'pinned':
        return r.op === 'no' ? !note.pinned : !!note.pinned;
      case 'locked':
        return r.op === 'no' ? !note.locked : !!note.locked;
      case 'folder':
        return r.op === 'not' ? note.folderId !== r.value : note.folderId === r.value;
      case 'text': {
        const kw = String(r.value || '').trim().toLowerCase();
        if (!kw) return true;
        const has = ((note.locked ? note.title : note.plain) || '').toLowerCase().includes(kw);
        return r.op === 'not' ? !has : has;
      }
      default: return true;
    }
  }

  function matchSmartFolder(note, sf) {
    if (note.deletedAt) return false;
    const rules = sf.rules || [];
    if (!rules.length) return true;
    return sf.mode === 'any' ? rules.some(r => matchRule(note, r)) : rules.every(r => matchRule(note, r));
  }

  function saveSmartFolder(sf) {
    const idx = data.smartFolders.findIndex(x => x.id === sf.id);
    if (idx >= 0) data.smartFolders[idx] = sf;
    else data.smartFolders.push(sf);
    saveDebounced();
  }

  function deleteSmartFolder(id) {
    data.smartFolders = data.smartFolders.filter(x => x.id !== id);
    saveDebounced();
  }

  /* ---------------- 标签统计与批量重命名/删除 ---------------- */
  function allTags() {
    const map = new Map();
    for (const n of data.notes) {
      if (n.deletedAt || n.locked) continue;
      for (const t of (n.tags || [])) map.set(t, (map.get(t) || 0) + 1);
    }
    return Array.from(map.entries()).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh-CN'));
  }

  function replaceTagInHtml(html, oldTag, newTagOrEmpty) {
    const t = document.createElement('template');
    t.innerHTML = html;
    const escRe = oldTag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp('(^|[\\s(（,，。;；:：])#' + escRe + '(?![\\p{L}\\p{N}_\\-\\/])', 'giu');
    (function walk(node) {
      for (let c = node.firstChild; c; c = c.nextSibling) {
        if (c.nodeType === 3) {
          c.nodeValue = c.nodeValue.replace(re, (m, p1) => newTagOrEmpty ? (p1 + '#' + newTagOrEmpty) : p1);
        } else if (c.nodeType === 1) walk(c);
      }
    })(t.content);
    return t.innerHTML;
  }

  function renameTagEverywhere(oldTag, newTag) {
    const clean = newTag.replace(/^#+/, '').trim();
    if (!clean) return 0;
    let count = 0;
    for (const n of data.notes) {
      if (n.deletedAt || n.locked) continue;
      if ((n.tags || []).includes(oldTag.toLowerCase())) {
        n.html = replaceTagInHtml(n.html, oldTag, clean);
        Object.assign(n, analyzeHtml(n.html));
        count++;
      }
    }
    if (count) saveDebounced();
    return count;
  }

  function removeTagEverywhere(oldTag) {
    let count = 0;
    for (const n of data.notes) {
      if (n.deletedAt || n.locked) continue;
      if ((n.tags || []).includes(oldTag.toLowerCase())) {
        n.html = replaceTagInHtml(n.html, oldTag, '');
        Object.assign(n, analyzeHtml(n.html));
        count++;
      }
    }
    if (count) saveDebounced();
    return count;
  }

  return {
    init,
    get data() { return data; },
    get settings() { return data.settings; },
    get dataPath() { return dataPath; },
    get appVersion() { return appVersion; },
    setDataPath(p) { if (p) dataPath = p; },
    save: saveDebounced,
    flush: persistNow,
    flushForUpdate,
    analyzeHtml,
    buildNoteFromHtml,
    createNote,
    isNoteEmpty,
    getNote,
    getFolder,
    getSmartFolder,
    updateNoteHtml,
    trashNotes,
    recoverNotes,
    purgeNotes,
    moveNotes,
    createFolder,
    descendantFolderIds,
    moveFolder,
    deleteFolder,
    matchSmartFolder,
    saveSmartFolder,
    deleteSmartFolder,
    allTags,
    renameTagEverywhere,
    removeTagEverywhere,
    restoreNoteHistory,
    allAttachments,
    attachmentCount,
    buildAttachmentCardHtml,
    importParsedNotes,
    // Lock APIs
    hasPassword,
    isFolderProtected,
    isFolderSealed,
    protectFolder,
    unprotectFolder,
    isUnlockedSession,
    getPasswordHint,
    setupPassword,
    unlockWithPassword,
    changePassword,
    lockSessionNow,
    getNoteHtml,
    lockNote,
    unlockRemoveNoteLock,
  };
})();
