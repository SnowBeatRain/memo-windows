/* 备忘录 v2 · 主控制器（三栏导航、智能文件夹、画廊、密码锁、导入导出、设置） */
'use strict';

const App = (function () {
  // 当前筛选视图：
  // { kind: 'all' | 'folder' | 'smart' | 'trash' | 'tags', id?: string, tags?: string[] }
  let nav = { kind: 'all' };
  let selectedIds = new Set();
  let activeNoteId = null;
  let lastClickedId = null;
  let rangeEndId = null;
  let galleryEditing = false; // 画廊视图下是否正在打开某篇编辑
  let searchQuery = '';
  let searchQuickFilter = null; // 'pinned' | 'locked' | 'checklist' | 'attachment'
  let resultWindow = null;
  let showCreatedDate = false;
  let dragPayload = null; // { type: 'notes'|'folder', ids?: string[], folderId?: string }
  let attTab = 'media';
  let attQuery = '';
  let quickNoteSequence = 0;
  let desktopNoteRequest = 0;
  let editorSelectionGeneration = 0;
  let folderBeforeLock = null;
  const softwareUpdate = { version: '', downloaded: false, busy: false, status: '', refresh: null };

  const PAPER_OPTIONS = [
    { id: 'none',    label: '空白',   cls: '' },
    { id: 'lines-s', label: '窄横线', cls: 'bg-lines-s' },
    { id: 'lines-m', label: '中横线', cls: 'bg-lines-m' },
    { id: 'lines-l', label: '宽横线', cls: 'bg-lines-l' },
    { id: 'grid-s',  label: '小方格', cls: 'bg-grid-s' },
    { id: 'grid-m',  label: '中方格', cls: 'bg-grid-m' },
    { id: 'grid-l',  label: '大方格', cls: 'bg-grid-l' },
  ];

  async function boot() {
    paintStaticIcons();
    try {
      await Store.init();
    } catch (e) {
      const actions = h('div', { class: 'multi-actions' });
      if (Bridge.isWV2) actions.appendChild(h('button', { class: 'pill-btn', text: '打开数据目录', onclick: () => Bridge.call('openDataFolder') }));
      actions.appendChild(h('button', { class: 'primary-btn', text: '重新加载', onclick: () => location.reload() }));
      $('#app').replaceChildren(h('section', { class: 'center-state', role: 'alert' },
        h('div', { class: 'cs-title', text: '无法打开笔记库' }),
        h('div', { class: 'cs-sub muted', text: e.message }), actions));
      return;
    }
    Editor.init();

    applyTheme();
    window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
      if (Store.settings.theme === 'system') applyTheme();
    });

    applyLayoutSettings();
    syncTraySettings();
    bindToolbarEvents();
    bindResizers();
    bindGlobalShortcuts();

    window.onHostEvent = async (ev, payload) => {
      if (ev === 'beforeClose') {
        const sequence = quickNoteSequence;
        document.body.inert = true;
        let ok = false;
        try {
          await Editor.finishTransfers();
          await Store.flushForUpdate();
          ok = true;
        } catch (e) { UI.toast('保存失败，应用将保持打开：' + e.message); }
        finally {
          await Bridge.call('finishCloseSave', { ok, sequence });
          document.body.inert = false;
        }
      } else if (ev === 'desktopNoteEnabled' && payload && typeof payload.enabled === 'boolean') {
        for (const control of $$('input[name="desktopNoteEnabled"]')) control.checked = payload.enabled;
        await syncDesktopNote(payload.enabled);
      } else if (ev === 'desktopNoteAction' && payload) {
        await handleDesktopNoteAction(payload);
      } else if (ev === 'quickNote') {
        let saved = false;
        try {
          saved = await handleIncomingQuickNote(payload || {});
        } catch (e) {
          UI.toast('速记保存失败：' + e.message);
        } finally {
          if (payload && Number.isInteger(payload.sequence)) {
            quickNoteSequence = payload.sequence;
            await Bridge.call('finishQuickNote', { sequence: quickNoteSequence, saved });
          }
        }
      }
    };
    window.addEventListener('beforeunload', () => { Store.flush(); });

    syncDesktopNote();
    renderAll(true);
  }

  function paintStaticIcons() {
    $('#btn-sidebar').innerHTML = icon('sidebar');
    $('#btn-sidebar2').innerHTML = icon('sidebar');
    $('#btn-sidebar3').innerHTML = icon('sidebar');
    $('#view-seg button[data-view="list"]').innerHTML = icon('list');
    $('#view-seg button[data-view="gallery"]').innerHTML = icon('gallery');
    $('#btn-delete').innerHTML = icon('trash');
    $('#btn-list-more').innerHTML = icon('more');
    $('.search-ic', $('#listpane')).innerHTML = icon('search');
    $('.search-ic', $('#findbar')).innerHTML = icon('search');
    $('#att-search-ic').innerHTML = icon('search');
    $('#search-clear').innerHTML = icon('xfill');

    $('#btn-back').innerHTML = icon('chevL');
    $('#btn-compose').innerHTML = icon('compose');
    for (const button of $$('.editor-actions [data-tool-icon]')) {
      button.innerHTML = icon(button.dataset.toolIcon);
    }
    $('#btn-more').innerHTML = icon('more');

    $('#btn-new-folder').innerHTML = icon('folderPlus');
    $('#btn-settings').innerHTML = icon('gear');

    $('.lock-big').innerHTML = icon('lock');
    $('.empty-ic').innerHTML = icon('note');
    $('.multi-stack').innerHTML = icon('copy');
  }

  /* ---------------- 主题与窗口外观 ---------------- */
  function applyTheme() {
    const pref = Store.settings.theme || 'system';
    const isDark = pref === 'dark' || (pref === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
    document.documentElement.setAttribute('data-theme', isDark ? 'dark' : 'light');
    Bridge.call('setTheme', { dark: isDark });
  }

  function applyLayoutSettings() {
    const s = Store.settings;
    document.documentElement.style.setProperty('--sb-w', (s.sidebarWidth || 224) + 'px');
    document.documentElement.style.setProperty('--list-w', (s.listWidth || 296) + 'px');
    $('#app').classList.toggle('sb-collapsed', !!s.sidebarCollapsed);
    updateViewModeClasses();
  }

  function syncTraySettings() {
    Bridge.call('setTrayConfig', {
      closeToTray: Store.settings.closeToTray !== false,
      hotkey: Store.settings.quickNoteHotkey || 'ctrl+alt+n',
    });
  }

  async function syncDesktopNote(enabled = Store.settings.desktopNoteEnabled === true) {
    if (!Bridge.isWV2) return;
    const request = ++desktopNoteRequest;
    let actual = enabled, error, legacyDraft = null;
    try {
      const result = await Bridge.call('setDesktopNote', {
        enabled,
        pinned: Store.settings.desktopStickyPinned === true,
      });
      if (result && typeof result.enabled === 'boolean') actual = result.enabled;
      error = result && result.error;
      legacyDraft = result && result.legacyDraft;
    } catch (e) {
      actual = Store.settings.desktopNoteEnabled;
      error = e.message;
    }
    if (request !== desktopNoteRequest) return;
    if (actual !== Store.settings.desktopNoteEnabled) {
      Store.settings.desktopNoteEnabled = actual;
      Store.save();
    }
    if (actual !== enabled) {
      for (const control of $$('input[name="desktopNoteEnabled"]')) control.checked = actual;
    }
    if (error) UI.toast('桌面便利贴设置失败：' + error);
    if (!actual) return;
    desktopSent = null; // a new window starts empty
    try {
      if (typeof legacyDraft === 'string') await migrateDesktopDraft(legacyDraft);
    } catch (e) {
      UI.toast('旧版便利贴迁移失败，原文件已保留：' + e.message);
    }
    pushDesktopNote();
  }

  /* ---------------- 桌面便利贴：笔记库中的一篇或多篇笔记 ---------------- */
  let desktopSent = null;
  let desktopAckSeq = 0;
  let desktopStatusTimer = null;
  let desktopMigration = null;

  function getDesktopNote() {
    const note = Store.getNote(Store.settings.desktopNoteId);
    return note && !note.deletedAt ? note : null;
  }

  function getDesktopStickyIds() {
    const raw = Array.isArray(Store.settings.desktopStickyIds) ? Store.settings.desktopStickyIds : [];
    const seen = new Set();
    const out = [];
    for (const id of raw) {
      const n = Store.getNote(id);
      if (n && !n.deletedAt && !seen.has(id)) {
        seen.add(id);
        out.push(id);
      }
    }
    const active = getDesktopNote();
    if (active && !seen.has(active.id)) out.unshift(active.id);
    return out;
  }

  function isDesktopStickyNote(note) {
    if (!note || note.deletedAt || desktopBlockReason(note)) return false;
    return Store.settings.desktopNoteId === note.id || getDesktopStickyIds().includes(note.id);
  }

  function desktopBlockReason(note) {
    if (note.locked || Store.isFolderProtected(note.folderId)) return '加密的备忘录不会显示在桌面';
    return '';
  }

  function addDesktopStickyId(id) {
    if (!id) return;
    const list = getDesktopStickyIds().filter(x => x !== id);
    list.unshift(id);
    Store.settings.desktopStickyIds = list.slice(0, 20);
  }

  function removeDesktopStickyId(id) {
    const list = getDesktopStickyIds().filter(x => x !== id);
    Store.settings.desktopStickyIds = list;
    if (Store.settings.desktopNoteId === id) {
      Store.settings.desktopNoteId = list[0] || null;
    }
  }

  function pinNoteToDesktop(note, removeId) {
    if (note) {
      if (desktopBlockReason(note)) { UI.toast(desktopBlockReason(note)); return; }
      Store.settings.desktopNoteId = note.id;
      addDesktopStickyId(note.id);
    } else {
      const targetId = removeId || Store.settings.desktopNoteId;
      if (targetId) removeDesktopStickyId(targetId);
    }
    Store.save();
    if (note && Store.settings.desktopNoteEnabled !== true) {
      Store.settings.desktopNoteEnabled = true;
      syncDesktopNote(true);
    } else {
      pushDesktopNote();
    }
    renderNoteList();
    renderNoteSelectionClasses();
    updateToolbarDisabledState();
    UI.toast(note ? '已钉到桌面便利贴' : '已取消钉到桌面');
  }

  function buildDesktopNotesIndex() {
    const stickySet = new Set(getDesktopStickyIds());
    const unlocked = Store.data.notes.filter(n => !n.deletedAt && !desktopBlockReason(n));
    unlocked.sort((a, b) => {
      const ap = stickySet.has(a.id) ? 1 : 0;
      const bp = stickySet.has(b.id) ? 1 : 0;
      if (ap !== bp) return bp - ap;
      return (b.modified || 0) - (a.modified || 0);
    });
    return unlocked.slice(0, 60).map(n => ({
      id: n.id,
      title: n.title || '新备忘录',
      preview: n.preview || '无附加文本',
      color: n.stickyColor || 'butter',
      pinned: stickySet.has(n.id),
      todoDone: Number(n.todoDone) || 0,
      todoTotal: Number(n.todoTotal) || 0,
      modified: n.modified || 0,
    }));
  }

  function pushDesktopNote(ackSeq) {
    if (!Bridge.isWV2 || Store.settings.desktopNoteEnabled !== true) return;
    const note = getDesktopNote();
    const sealed = Store.isFolderSealed('notes');
    const pinnedOnTop = Store.settings.desktopStickyPinned === true;
    let notePayload;
    let activeColor = Store.settings.desktopPendingColor || 'butter';
    let todoPending = 0;

    if (!note) {
      notePayload = {
        id: null,
        title: '桌面便利贴',
        html: '',
        color: activeColor,
        editable: !sealed,
        lockedBlocked: sealed,
        hint: sealed ? '“备忘录”文件夹已锁定，请先在主窗口解锁' : '',
        ackSeq: ackSeq != null ? ackSeq : desktopAckSeq,
      };
    } else if (desktopBlockReason(note)) {
      notePayload = {
        id: note.id,
        title: '桌面便利贴',
        html: '',
        color: note.stickyColor || 'butter',
        editable: false,
        lockedBlocked: true,
        hint: desktopBlockReason(note),
        ackSeq: ackSeq != null ? ackSeq : desktopAckSeq,
      };
    } else {
      activeColor = note.stickyColor || 'butter';
      const total = Number(note.todoTotal) || 0;
      const done = Number(note.todoDone) || 0;
      todoPending = Math.max(0, total - done);
      notePayload = {
        id: note.id,
        title: note.title || '新备忘录',
        html: note.html || '',
        color: activeColor,
        editable: true,
        lockedBlocked: false,
        hint: '',
        ackSeq: ackSeq != null ? ackSeq : desktopAckSeq,
      };
    }

    const state = {
      type: 'state',
      note: notePayload,
      pinned: pinnedOnTop,
      sealed,
      autoSortChecklist: Store.settings.autoSortChecklist !== false,
      notes: buildDesktopNotesIndex(),
    };
    const stateJson = JSON.stringify(state);
    if (stateJson === desktopSent) return;
    desktopSent = stateJson;
    Bridge.call('setDesktopNoteState', {
      stateJson,
      color: activeColor,
      todoPending,
      pinned: pinnedOnTop,
    }).catch(() => { desktopSent = null; });
  }

  async function handleDesktopNoteAction(msg) {
    const type = msg && msg.type;
    if (type === 'editHtml') {
      handleDesktopNoteEdit(msg);
    } else if (type === 'selectNote') {
      const target = msg.noteId ? Store.getNote(msg.noteId) : null;
      if (!target || target.deletedAt || desktopBlockReason(target)) { pushDesktopNote(); return; }
      desktopAckSeq = 0;
      Store.settings.desktopNoteId = target.id;
      addDesktopStickyId(target.id);
      Store.save();
      renderNoteList();
      renderNoteSelectionClasses();
      updateToolbarDisabledState();
      pushDesktopNote();
    } else if (type === 'createNote') {
      if (Store.isFolderSealed('notes')) {
        await Bridge.call('showMainWindow');
        if (!(await ensureUnlockedSession())) { pushDesktopNote(); return; }
      }
      desktopAckSeq = 0;
      const note = Store.createNote('notes', '<div><br></div>');
      note.stickyColor = String(msg.color || Store.settings.desktopPendingColor || 'butter');
      Store.settings.desktopNoteId = note.id;
      addDesktopStickyId(note.id);
      Store.save();
      renderAll(false);
      pushDesktopNote();
    } else if (type === 'unpinNote') {
      if (msg.noteId) {
        removeDesktopStickyId(msg.noteId);
        Store.save();
        renderNoteList();
        renderNoteSelectionClasses();
        updateToolbarDisabledState();
        pushDesktopNote();
      }
    } else if (type === 'setColor') {
      const color = String(msg.color || 'butter');
      const target = msg.noteId ? Store.getNote(msg.noteId) : getDesktopNote();
      if (target && !target.deletedAt) {
        target.stickyColor = color;
        Store.save();
      } else {
        Store.settings.desktopPendingColor = color;
        Store.save();
      }
      pushDesktopNote();
    } else if (type === 'togglePinOnTop') {
      Store.settings.desktopStickyPinned = !!msg.pinned;
      Store.save();
      pushDesktopNote();
    } else if (type === 'open') {
      const targetId = msg.noteId || Store.settings.desktopNoteId;
      const note = targetId ? Store.getNote(targetId) : getDesktopNote();
      if (note && !note.deletedAt) {
        openNoteById(note.id);
        if (note.locked && !Store.isUnlockedSession()) $('#lock-pw').focus();
      } else {
        UI.toast('桌面便利贴还没有内容');
      }
    }
  }

  function handleDesktopNoteEdit(msg) {
    const html = String(msg.html || '<div><br></div>');
    const seq = typeof msg.seq === 'number' ? msg.seq : 0;
    let note = msg.noteId ? Store.getNote(msg.noteId) : getDesktopNote();
    if (note && (note.deletedAt || desktopBlockReason(note))) { pushDesktopNote(); return; }

    let created = false;
    try {
      if (!note) {
        if (Store.isFolderSealed('notes')) { pushDesktopNote(); return; }
        if (!htmlToText(html).trim() && !/<img\b/i.test(html)) return;
        note = Store.createNote('notes', html);
        note.stickyColor = Store.settings.desktopPendingColor || 'butter';
        Store.settings.desktopNoteId = note.id;
        addDesktopStickyId(note.id);
        created = true;
      } else {
        Store.updateNoteHtml(note, html, true).catch(() => Bridge.call('setDesktopNoteStatus', { saved: false }));
      }
    } catch (e) {
      Bridge.call('setDesktopNoteStatus', { saved: false });
      return;
    }

    desktopAckSeq = seq;
    if (created) {
      renderNoteList();
      renderNoteSelectionClasses();
      updateToolbarDisabledState();
    } else {
      refreshNoteRowInList(note);
    }
    if (Editor.currentNoteId === note.id && Editor.getCleanHtml() !== html) {
      openEditorForSelection();
    }
    if (created || seq > 0) pushDesktopNote(seq);

    clearTimeout(desktopStatusTimer);
    desktopStatusTimer = setTimeout(async () => {
      let saved = false;
      try { await Store.flushForUpdate(); saved = true; } catch (e) { console.error('Desktop note save failed:', e); }
      Bridge.call('setDesktopNoteStatus', { saved });
    }, 350);
  }

  // The earlier preview kept the sticky in desktop-sticky.txt. Its text becomes a library note once.
  function migrateDesktopDraft(text) {
    if (!desktopMigration) desktopMigration = (async () => {
      if (text.trim()) {
        if (Store.isFolderSealed('notes')) return; // keep the file until the folder is open
        const note = Store.createNote('notes', textToHtml(text));
        note.stickyColor = 'butter';
        if (!getDesktopNote()) Store.settings.desktopNoteId = note.id;
        addDesktopStickyId(note.id);
        await Store.flushForUpdate();
        renderAll(false);
      }
      await Bridge.call('retireDesktopDraft');
    })().finally(() => { desktopMigration = null; });
    return desktopMigration;
  }

  async function handleIncomingQuickNote(p) {
    const text = String(p.content || '').trim();
    if (Store.isFolderSealed('notes')) {
      await Bridge.call('showMainWindow');
      if (!(await ensureUnlockedSession())) return false;
    }
    if (!text && p.openInMain) {
      if (nav.kind === 'attachments' || nav.kind === 'trash') nav = { kind: 'all' };
      updateViewModeClasses();
      await handleNewNote();
      return true;
    }
    if (!text) return true;
    const note = Store.createNote('notes', textToHtml(text));
    await Store.flushForUpdate();
    if (p.openInMain) {
      nav = { kind: 'all' };
      selectedIds = new Set([note.id]);
      activeNoteId = note.id;
      lastClickedId = note.id;
      if (Store.settings.viewMode === 'gallery') galleryEditing = true;
      updateViewModeClasses();
      renderAll(false);
      if (Store.settings.viewMode !== 'gallery') revealNoteRow(note);
    } else {
      renderAll(false);
      UI.toast('已保存快速备忘录');
    }
    return true;
  }

  function updateViewModeClasses() {
    const vm = Store.settings.viewMode || 'list';
    const isAtt = nav.kind === 'attachments';
    $$('#view-seg button').forEach(b => {
      const selected = b.getAttribute('data-view') === vm;
      b.classList.toggle('active', selected);
      b.setAttribute('aria-pressed', String(selected));
    });
    const app = $('#app');
    app.classList.toggle('att-mode', isAtt);
    $('#attpane').hidden = !isAtt;
    const sealed = nav.kind === 'folder' && Store.isFolderSealed(nav.id);
    app.classList.toggle('gallery-grid', !isAtt && vm === 'gallery' && !galleryEditing && !sealed);
    app.classList.toggle('gallery-open', !isAtt && vm === 'gallery' && galleryEditing);
    const editorOpen = app.classList.contains('gallery-open');
    const compose = $('#btn-compose');
    compose.disabled = nav.kind === 'trash';
    const composeBar = isAtt ? $('.att-toolbar') : editorOpen ? $('.editor-toolbar') : $('.list-head');
    if (compose.parentElement !== composeBar) composeBar.insertBefore(compose, editorOpen ? $('.editor-actions') : null);
    const sidebarToggle = $('#btn-sidebar2');
    const toggleBar = editorOpen ? $('.editor-toolbar') : $('.list-toolbar');
    if (sidebarToggle.parentElement !== toggleBar) toggleBar.prepend(sidebarToggle);
    $('#btn-back').hidden = !(!isAtt && vm === 'gallery' && galleryEditing);
    $('#notelist').classList.toggle('gallery', vm === 'gallery');
  }

  /* ---------------- 侧边栏：文件夹、智能文件夹、最近删除、标签 ---------------- */
  function renderSidebar() {
    const tree = $('#folder-tree');
    tree.innerHTML = '';
    const notes = Store.data.notes;
    const activeNotes = notes.filter(n => !n.deletedAt);
    const trashCount = notes.length - activeNotes.length;
    const folderCounts = new Map();
    const foldersById = new Map(Store.data.folders.map(f => [f.id, f]));
    const childrenByParent = new Map();
    for (const folder of Store.data.folders) {
      const siblings = childrenByParent.get(folder.parentId) || [];
      siblings.push(folder);
      childrenByParent.set(folder.parentId, siblings);
    }
    for (const note of activeNotes) {
      let folder = foldersById.get(note.folderId);
      const seen = new Set();
      while (folder && !seen.has(folder.id)) {
        seen.add(folder.id);
        folderCounts.set(folder.id, (folderCounts.get(folder.id) || 0) + 1);
        folder = foldersById.get(folder.parentId);
      }
    }
    const folderStats = { counts: folderCounts, children: childrenByParent };

    const library = h('div', { class: 'sb-group' });
    tree.appendChild(library);
    library.appendChild(makeSidebarRow({
      active: nav.kind === 'all',
      iconName: 'tray',
      name: '所有备忘录',
      count: activeNotes.length,
      onclick: () => switchNav({ kind: 'all' }),
    }));

    const attCount = Store.attachmentCount();
    library.appendChild(makeSidebarRow({
      active: nav.kind === 'attachments',
      iconName: 'paperclip',
      name: '附件浏览',
      count: attCount,
      onclick: () => switchNav({ kind: 'attachments' }),
    }));

    const rootSection = h('div', {
      class: 'sb-sec-title',
      ondragover: e => { if (dragPayload && dragPayload.type === 'folder') e.preventDefault(); },
      ondrop: e => {
        if (dragPayload && dragPayload.type === 'folder') {
          e.preventDefault();
          moveFolderTo(dragPayload.folderId, null);
        }
      },
    }, '本机文件夹');

    tree.appendChild(rootSection);
    const localFolders = h('div', { class: 'sb-group' });
    tree.appendChild(localFolders);
    const defaultFolder = Store.getFolder('notes');
    if (defaultFolder) renderFolderSubtree(localFolders, defaultFolder, 0, folderStats);
    const topUserFolders = Store.data.folders.filter(f => !f.system && !f.parentId);
    topUserFolders.forEach(f => renderFolderSubtree(localFolders, f, 0, folderStats));

    // 智能文件夹
    if (Store.data.smartFolders.length) {
      tree.appendChild(h('div', { class: 'sb-sec-title' }, '智能文件夹'));
      const smartFolders = h('div', { class: 'sb-group' });
      tree.appendChild(smartFolders);
      Store.data.smartFolders.forEach(sf => {
        const cnt = activeNotes.filter(n => Store.matchSmartFolder(n, sf)).length;
        smartFolders.appendChild(makeSidebarRow({
          active: nav.kind === 'smart' && nav.id === sf.id,
          iconName: 'smart',
          name: sf.name,
          count: cnt,
          onclick: () => switchNav({ kind: 'smart', id: sf.id }),
          onmore: (btn) => openSmartFolderMenu(sf, btn),
        }));
      });
    }

    // 最近删除
    $('#sidebar-trash').replaceChildren(makeSidebarRow({
      cls: 'trash',
      active: nav.kind === 'trash',
      iconName: 'trash',
      name: '最近删除',
      count: trashCount,
      onclick: () => switchNav({ kind: 'trash' }),
      ondropNote: (ids) => { deleteNotesWithConfirm(ids); },
      onmore: trashCount > 0 ? (btn) => {
        UI.menuFor(btn, [
          { label: '清空“最近删除”…', icon: 'trash', danger: true, action: () => emptyTrash() },
        ]);
      } : null,
    }));

    // 标签浏览器
    const tags = Store.allTags();
    if (tags.length) {
      const heading = h('div', { class: 'sb-sec-title' }, '标签');
      tree.appendChild(heading);
      if (nav.kind === 'tags' && nav.tags.length > 1) {
        const mode = h('select', { id: 'tag-match', 'aria-label': '标签匹配方式' },
          h('option', { value: 'all', text: '匹配全部' }), h('option', { value: 'any', text: '匹配任一' }));
        mode.value = nav.match || 'all';
        mode.onchange = () => {
          nav.match = mode.value;
          renderAll(true);
          $('#tag-match').focus();
        };
        heading.appendChild(mode);
      }
      const cloud = h('div', { class: 'tag-cloud' });
      const allActive = nav.kind === 'tags' && (!nav.tags || nav.tags.length === 0);
      cloud.appendChild(h('button', {
        type: 'button', 'aria-pressed': String(allActive),
        class: 'tag-chip' + (allActive ? ' active' : ''),
        text: '所有标签',
        onclick: () => switchNav({ kind: 'tags', tags: [] }),
      }));
      tags.forEach(([tag, cnt]) => {
        const isSel = nav.kind === 'tags' && (nav.tags || []).includes(tag);
        const chip = h('button', {
          type: 'button', 'aria-pressed': String(isSel),
          class: 'tag-chip' + (isSel ? ' active' : ''),
          text: '#' + tag,
          'data-tip': cnt + ' 个备忘录 · 右键管理标签',
          'data-tag': tag,
          onclick: () => toggleTagFilter(tag),
          oncontextmenu: (e) => { e.preventDefault(); openTagContextMenu(tag, e.clientX, e.clientY); },
        });
        cloud.appendChild(chip);
      });
      tree.appendChild(cloud);
    }
  }

  function renderFolderSubtree(container, folder, depth, folderStats) {
    container.appendChild(makeFolderNode(folder, depth, folderStats));
    if (!folder.collapsed) {
      const children = folderStats.children.get(folder.id) || [];
      children.forEach(ch => renderFolderSubtree(container, ch, depth + 1, folderStats));
    }
  }

  function makeFolderNode(folder, depth, folderStats) {
    const sealed = Store.isFolderSealed(folder.id);
    const secured = Store.isFolderProtected(folder.id);
    const children = folderStats.children.get(folder.id) || [];
    const cnt = folderStats.counts.get(folder.id) || 0;
    return makeSidebarRow({
      active: nav.kind === 'folder' && nav.id === folder.id,
      depth,
      hasChildren: children.length > 0,
      collapsed: !!folder.collapsed,
      onToggleCollapse: () => { folder.collapsed = !folder.collapsed; Store.save(); renderSidebar(); },
      iconName: secured ? (sealed ? 'lock' : 'unlock') : 'folder',
      name: folder.name,
      count: sealed ? '' : cnt,
      draggable: !folder.system && !sealed,
      folderId: folder.id,
      onclick: () => switchNav({ kind: 'folder', id: folder.id }),
      ondropNote: ids => moveNotesTo(ids, folder.id),
      ondropFolder: !folder.system ? srcId => moveFolderTo(srcId, folder.id) : null,
      onmore: btn => openFolderMenu(folder, btn),
    });
  }

  function makeSidebarRow(o) {
    const row = h('div', {
      class: 'sb-row' + (o.active ? ' active' : '') + (o.cls ? ' ' + o.cls : ''),
      style: o.depth ? { paddingLeft: (8 + o.depth * 16) + 'px' } : null,
      draggable: o.draggable ? 'true' : null,
      onclick: o.onclick,
      oncontextmenu: o.onmore ? (e) => { e.preventDefault(); o.onmore({ getBoundingClientRect: () => ({ left: e.clientX, right: e.clientX, top: e.clientY, bottom: e.clientY }) }); } : null,
    });

    const open = h('button', {
      type: 'button', class: 'sb-open', 'aria-current': o.active ? 'page' : null,
    }, h('span', { class: 'sb-ic', html: icon(o.iconName) }), h('span', { class: 'sb-name', text: o.name }),
      h('span', { class: 'sb-cnt' + (o.onmore ? ' has-more' : ''), text: String(o.count) }));
    row.appendChild(open);
    if (o.hasChildren) {
      const chev = h('button', {
        type: 'button', class: 'sb-chev',
        'aria-label': (o.collapsed ? '展开' : '折叠') + o.name, 'aria-expanded': String(!o.collapsed),
        html: icon(o.collapsed ? 'chevR' : 'chevD'),
        onclick: e => { e.stopPropagation(); o.onToggleCollapse(); },
      });
      row.appendChild(chev);
    }
    if (o.onmore) {
      const moreBtn = h('button', {
        class: 'sb-more',
        'aria-label': o.name + '的更多操作',
        html: icon('dots'),
        onclick: (e) => { e.stopPropagation(); o.onmore(moreBtn); },
      });
      row.appendChild(moreBtn);
    }

    if (o.draggable && o.folderId) {
      row.addEventListener('dragstart', (e) => {
        dragPayload = { type: 'folder', folderId: o.folderId };
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', o.folderId);
        e.dataTransfer.setData('application/x-memo-item', 'folder');
      });
      row.addEventListener('dragend', () => { dragPayload = null; });
    }

    if (o.ondropNote || o.ondropFolder) {
      row.addEventListener('dragover', (e) => {
        if (!dragPayload) return;
        if (dragPayload.type === 'notes' && o.ondropNote) { e.preventDefault(); row.classList.add('drop-target'); }
        else if (dragPayload.type === 'folder' && o.ondropFolder && dragPayload.folderId !== o.folderId) { e.preventDefault(); row.classList.add('drop-target'); }
      });
      row.addEventListener('dragleave', () => row.classList.remove('drop-target'));
      row.addEventListener('drop', (e) => {
        e.preventDefault();
        row.classList.remove('drop-target');
        if (!dragPayload) return;
        if (dragPayload.type === 'notes' && o.ondropNote) o.ondropNote(dragPayload.ids);
        else if (dragPayload.type === 'folder' && o.ondropFolder) o.ondropFolder(dragPayload.folderId);
        dragPayload = null;
      });
    }
    return row;
  }

  function switchNav(nextNav) {
    cleanupEmptyActiveNote();
    nav = nextNav;
    galleryEditing = false;
    updateViewModeClasses();
    renderAll(true);
  }

  function toggleTagFilter(tag) {
    cleanupEmptyActiveNote();
    let cur = nav.kind === 'tags' ? (nav.tags || []).slice() : [];
    if (cur.includes(tag)) cur = cur.filter(t => t !== tag);
    else cur.push(tag);
    nav = cur.length ? { kind: 'tags', tags: cur, match: nav.match || 'all' } : { kind: 'all' };
    galleryEditing = false;
    updateViewModeClasses();
    renderAll(true);
    const chip = $$('.tag-chip').find(button => button.dataset.tag === tag);
    if (chip) chip.focus({ preventScroll: true });
  }

  /* ---------------- 笔记过滤、排序与列表/画廊渲染 ---------------- */
  function getFilteredNotes() {
    const q = searchQuery.trim().toLowerCase();
    const folderIds = nav.kind === 'folder' ? new Set(Store.descendantFolderIds(nav.id)) : null;
    const smartFolder = nav.kind === 'smart' ? Store.getSmartFolder(nav.id) : null;
    let list = Store.data.notes.filter(n => {
      if (nav.kind === 'trash') return !!n.deletedAt;
      if (n.deletedAt) return false;
      // 全局搜索时允许跨文件夹匹配（如果在特定文件夹中则按当前范围）
      if (nav.kind === 'folder') {
        if (!folderIds.has(n.folderId)) return false;
      } else if (nav.kind === 'smart') {
        if (!smartFolder || !Store.matchSmartFolder(n, smartFolder)) return false;
      } else if (nav.kind === 'tags') {
        if (n.locked) return false;
        const tags = nav.tags || [];
        if (!tags.length) return n.tags && n.tags.length > 0;
        const hasTag = t => (n.tags || []).includes(t);
        return nav.match === 'any' ? tags.some(hasTag) : tags.every(hasTag);
      }
      return true;
    });

    if (searchQuickFilter) {
      list = list.filter(n => {
        if (searchQuickFilter === 'pinned') return !!n.pinned;
        if (searchQuickFilter === 'locked') return !!n.locked;
        if (n.locked) return false;
        if (searchQuickFilter === 'checklist') return !!n.hasChecklist;
        if (searchQuickFilter === 'attachment') return !!n.hasAttachment;
        return true;
      });
    }

    if (q) {
      list = list.filter(n => {
        if (n.locked) return (n.title || '').toLowerCase().includes(q);
        return (n.plain || '').toLowerCase().includes(q) || (n.title || '').toLowerCase().includes(q);
      });
    }

    const { sortBy, sortDir } = getActiveSort();
    const mul = sortDir === 'asc' ? 1 : -1;
    list.sort((a, b) => {
      if (nav.kind !== 'trash' && !!a.pinned !== !!b.pinned) return a.pinned ? -1 : 1;
      if (sortBy === 'title') return mul * (a.title || '').localeCompare(b.title || '', 'zh-CN');
      if (sortBy === 'created') return mul * (a.created - b.created);
      return mul * (a.modified - b.modified);
    });
    return list;
  }

  function getActiveSort() {
    let sortBy = Store.settings.sortBy || 'edited';
    let sortDir = Store.settings.sortDir || 'desc';
    if (nav.kind === 'folder') {
      const f = Store.getFolder(nav.id);
      if (f && f.sortBy) sortBy = f.sortBy;
      if (f && f.sortDir) sortDir = f.sortDir;
    } else if (nav.kind === 'smart') {
      const sf = Store.getSmartFolder(nav.id);
      if (sf && sf.sortBy) sortBy = sf.sortBy;
      if (sf && sf.sortDir) sortDir = sf.sortDir;
    }
    return { sortBy, sortDir };
  }

  function getNavTitle() {
    if (nav.kind === 'all') return '所有备忘录';
    if (nav.kind === 'trash') return '最近删除';
    if (nav.kind === 'folder') { const f = Store.getFolder(nav.id); return f ? f.name : '备忘录'; }
    if (nav.kind === 'smart') { const sf = Store.getSmartFolder(nav.id); return sf ? sf.name : '智能文件夹'; }
    if (nav.kind === 'tags') {
      const t = nav.tags || [];
      return t.length ? t.map(x => '#' + x).join(' ') : '所有标签';
    }
    return '备忘录';
  }

  function highlightMatchHtml(str, q) {
    const s = str || '';
    if (!q) return esc(s);
    const lq = q.toLowerCase();
    const ls = s.toLowerCase();
    let pos = 0, idx, out = '';
    while ((idx = ls.indexOf(lq, pos)) >= 0) {
      out += esc(s.slice(pos, idx)) + '<mark>' + esc(s.slice(idx, idx + q.length)) + '</mark>';
      pos = idx + q.length;
    }
    out += esc(s.slice(pos));
    return out;
  }

  function buildSearchSnippet(note, q) {
    if (note.locked) return '已锁定';
    if (!q) return esc(note.preview || '无附加文本');
    const plain = (note.plain || '').replace(/\n+/g, ' ');
    const idx = plain.toLowerCase().indexOf(q.toLowerCase());
    if (idx < 0) return esc(note.preview || '无附加文本');
    const start = Math.max(0, idx - 14);
    const sub = (start > 0 ? '…' : '') + plain.slice(start, start + 68);
    return highlightMatchHtml(sub, q);
  }

  function renderNoteList() {
    const box = $('#notelist');
    const list = getFilteredNotes();
    const previousWindow = resultWindow;
    const scrollTop = previousWindow && previousWindow.nav === nav &&
      previousWindow.query === searchQuery && previousWindow.filter === searchQuickFilter &&
      previousWindow.gallery === (Store.settings.viewMode === 'gallery') ? box.scrollTop : 0;
    resultWindow = null;
    $('#list-title').textContent = getNavTitle();
    $('#list-count').textContent = list.length + ' 个备忘录';

    // 搜索快捷筛选条
    renderSearchQuickTokens();

    box.innerHTML = '';
    if (nav.kind === 'folder' && Store.isFolderSealed(nav.id)) {
      $('#list-count').textContent = '已锁定';
      return list;
    }
    if (!list.length) {
      box.appendChild(h('div', { style: { padding: '44px 16px', textAlign: 'center', color: 'var(--text-3)', fontSize: '13px' }, text: searchQuery || searchQuickFilter ? '无匹配结果' : '没有备忘录' }));
      return list;
    }

    const pinned = nav.kind === 'trash' ? [] : list.filter(n => n.pinned);
    const others = nav.kind === 'trash' ? list : list.filter(n => !n.pinned);
    const { sortBy } = getActiveSort();
    const useDateGroups = Store.settings.groupByDate && sortBy !== 'title' && nav.kind !== 'trash';
    const isGallery = (Store.settings.viewMode === 'gallery');
    const makeItem = isGallery ? makeGalleryCard : makeNoteRow;
    if (list.length > 120) {
      const showFolder = ['all', 'smart', 'tags'].includes(nav.kind) || !!searchQuery.trim();
      resultWindow = {
        box, list, nav, query: searchQuery, filter: searchQuickFilter, gallery: isGallery,
        makeItem, groups: [], width: -1, columns: 1, gap: 0,
        rowHeight: isGallery ? 196 : showFolder ? 78 : 64,
      };
      box.style.setProperty('--result-row-height', resultWindow.rowHeight + 'px');
    }

    const renderGroup = (title, groupIcon, items) => {
      if (!items.length) return;
      if (title) {
        box.appendChild(h('div', { class: 'nl-group' }, groupIcon ? h('span', { html: icon(groupIcon) }) : null, title));
      }
      const rows = h('div', { class: isGallery ? 'gal-grid' : '' });
      if (resultWindow) {
        const space = h('div', { class: 'result-space' }, rows);
        resultWindow.groups.push({ items, space, rows, first: 0, end: 0 });
        box.appendChild(space);
      } else {
        items.forEach(n => rows.appendChild(makeItem(n, list)));
        box.appendChild(rows);
      }
    };

    if (pinned.length) renderGroup('置顶', 'pin', pinned);

    if (useDateGroups) {
      const groups = [];
      let cur = null;
      for (const n of others) {
        const ts = sortBy === 'created' ? n.created : n.modified;
        const g = dateGroup(ts);
        if (!cur || cur.key !== g.key) { cur = { key: g.key, label: g.label, items: [] }; groups.push(cur); }
        cur.items.push(n);
      }
      groups.forEach(g => renderGroup(g.label, null, g.items));
    } else {
      renderGroup(pinned.length ? '备忘录' : null, null, others);
    }

    if (resultWindow) updateResultWindow(scrollTop);
    else if (previousWindow) box.scrollTop = 0;
    return list;
  }

  // Keep the full sorted result for selection and actions; mount only the nearby rows.
  function updateResultWindow(restoreTop) {
    const state = resultWindow;
    if (!state || !state.box.clientWidth) return;
    const { box, groups, rowHeight } = state;
    if (state.width !== box.clientWidth) {
      state.width = box.clientWidth;
      if (state.gallery) {
        const grid = getComputedStyle(groups[0].rows);
        state.columns = grid.gridTemplateColumns.split(' ').length;
        state.gap = parseFloat(grid.rowGap) || 0;
      }
      for (const group of groups) {
        const lines = Math.ceil(group.items.length / state.columns);
        group.space.style.height = (lines * (rowHeight + state.gap) - state.gap) + 'px';
      }
    }
    if (typeof restoreTop === 'number') box.scrollTop = restoreTop;
    const viewport = box.getBoundingClientRect();
    const pitch = rowHeight + state.gap;
    const starts = groups.map(group => group.space.getBoundingClientRect().top);
    groups.forEach((group, i) => {
      const lines = Math.ceil(group.items.length / state.columns);
      const firstLine = Math.max(0, Math.min(lines, Math.floor((viewport.top - starts[i]) / pitch) - 3));
      const endLine = Math.max(0, Math.min(lines, Math.ceil((viewport.bottom - starts[i]) / pitch) + 3));
      const first = Math.min(group.items.length, firstLine * state.columns);
      const end = Math.min(group.items.length, endLine * state.columns);
      group.rows.style.top = (firstLine * pitch - (firstLine === lines ? state.gap : 0)) + 'px';
      if (first === group.first && end === group.end) return;
      // Leave overlapping nodes attached so that pointer and drag events keep their targets.
      while (group.first < first && group.rows.firstChild) {
        group.rows.firstChild.remove();
        group.first++;
      }
      while (group.end > end && group.rows.lastChild) {
        group.rows.lastChild.remove();
        group.end--;
      }
      if (!group.rows.firstChild) group.first = group.end = first;
      while (group.first > first) group.rows.prepend(state.makeItem(group.items[--group.first], state.list));
      while (group.end < end) group.rows.appendChild(state.makeItem(group.items[group.end++], state.list));
    });
  }

  function revealNoteRow(note) {
    const selector = '#notelist [data-id="' + CSS.escape(note.id) + '"]';
    let row = $(selector);
    if (!row && resultWindow) {
      const { box, groups, columns, rowHeight, gap } = resultWindow;
      for (const group of groups) {
        const index = group.items.indexOf(note);
        if (index === -1) continue;
        const offset = group.space.getBoundingClientRect().top - box.getBoundingClientRect().top;
        updateResultWindow(box.scrollTop + offset + Math.floor(index / columns) * (rowHeight + gap));
        row = $(selector);
        break;
      }
    }
    if (row) row.scrollIntoView({ block: 'nearest' });
  }

  function renderSearchQuickTokens() {
    let bar = $('#search-tokens');
    const show = document.activeElement === $('#search') || (bar && bar.contains(document.activeElement)) ||
      !!searchQuickFilter || !!searchQuery;
    if (!show) { if (bar) bar.remove(); return; }
    if (!bar) {
      bar = h('div', { id: 'search-tokens', class: 'search-tokens', role: 'group', 'aria-label': '快速筛选' });
      bar.addEventListener('focusout', () => setTimeout(renderSearchQuickTokens, 0));
      $('.search-wrap').after(bar);
      [
        { id: 'pinned', label: '置顶', ic: 'pin' },
        { id: 'locked', label: '已锁定', ic: 'lock' },
        { id: 'checklist', label: '清单', ic: 'checklist' },
        { id: 'attachment', label: '附件与表格', ic: 'image' },
      ].forEach(tok => {
        bar.appendChild(h('button', {
          type: 'button', class: 's-tok', 'data-filter': tok.id,
          html: icon(tok.ic) + '<span>' + tok.label + '</span>',
          onmousedown: e => e.preventDefault(),
          onclick: () => {
            searchQuickFilter = searchQuickFilter === tok.id ? null : tok.id;
            renderAll(true);
          },
        }));
      });
    }
    Array.from(bar.children).forEach(button => {
      const selected = button.dataset.filter === searchQuickFilter;
      button.classList.toggle('active', selected);
      button.setAttribute('aria-pressed', String(selected));
    });
  }

  function makeNoteRow(note, visibleList) {
    const q = searchQuery.trim();
    const sel = selectedIds.has(note.id);
    const showFolderBadge = nav.kind === 'all' || nav.kind === 'smart' || nav.kind === 'tags' || !!q;
    const folder = Store.getFolder(note.folderId);
    const ts = getActiveSort().sortBy === 'created' ? note.created : note.modified;

    const row = h('div', {
      class: 'note-item' + (sel ? ' sel' : ''),
      'data-id': note.id,
      draggable: 'true',
      onclick: (e) => onNoteItemClick(e, note, visibleList),
      oncontextmenu: (e) => { e.preventDefault(); onNoteContextMenu(e, note, visibleList); },
    },
      h('div', { class: 'ni-body' },
        h('div', { class: 'ni-row1' },
          note.locked ? h('span', { class: 'ni-lock', html: icon(Store.isUnlockedSession() ? 'unlock' : 'lock') }) : null,
          Bridge.isWV2 && isDesktopStickyNote(note) ? h('span', { class: 'ni-sticky', title: '桌面便利贴', html: icon('sticky') }) : null,
          h('span', { class: 'ni-title', html: highlightMatchHtml(note.title || '新备忘录', q) })
        ),
        h('div', { class: 'ni-row2' },
          h('span', { class: 'ni-date', text: nav.kind === 'trash' ? restDaysText(note.deletedAt) : fmtListDate(ts) }),
          h('span', { class: 'ni-prev', html: buildSearchSnippet(note, q) })
        ),
        showFolderBadge && folder ? h('div', { class: 'ni-folder' }, h('span', { html: icon('folder') }), h('span', { text: folder.name })) : null
      ),
      (!note.locked && note.thumb) ? h('img', { class: 'ni-thumb', src: note.thumb, loading: 'lazy' }) : null
    );

    bindNoteDrag(row, note);
    return row;
  }

  function makeGalleryCard(note, visibleList) {
    const q = searchQuery.trim();
    const sel = selectedIds.has(note.id);
    const ts = getActiveSort().sortBy === 'created' ? note.created : note.modified;
    let prevBox;
    if (note.locked) {
      prevBox = h('div', { class: 'gcard-preview locked-prev', html: icon(Store.isUnlockedSession() ? 'unlock' : 'lock') });
    } else if (note.thumb) {
      prevBox = h('div', { class: 'gcard-preview' }, h('img', { class: 'gp-img', src: note.thumb, loading: 'lazy' }));
    } else {
      const lines = (note.plain || '').split('\n').filter(Boolean).slice(1, 6);
      prevBox = h('div', { class: 'gcard-preview' },
        h('div', { class: 'gp-title', text: note.title || '新备忘录' }),
        lines.length ? lines.map(l => h('div', { text: l })) : h('div', { class: 'muted', text: '无附加文本' })
      );
    }

    const card = h('div', {
      class: 'gcard' + (sel ? ' sel' : ''),
      'data-id': note.id,
      draggable: 'true',
      onclick: (e) => {
        if (e.ctrlKey || e.metaKey || e.shiftKey) {
          onNoteItemClick(e, note, visibleList);
        } else {
          selectedIds = new Set([note.id]);
          activeNoteId = note.id;
          lastClickedId = note.id;
          galleryEditing = true;
          updateViewModeClasses();
          renderNoteSelectionClasses();
          openEditorForSelection();
        }
      },
      oncontextmenu: (e) => { e.preventDefault(); onNoteContextMenu(e, note, visibleList); },
    },
      prevBox,
      h('div', { class: 'gcard-meta' },
        h('div', { class: 'gcard-title', html: highlightMatchHtml(note.title || '新备忘录', q) }),
        h('div', { class: 'gcard-date', text: fmtListDate(ts) })
      )
    );
    bindNoteDrag(card, note);
    return card;
  }

  function bindNoteDrag(elItem, note) {
    elItem.addEventListener('dragstart', (e) => {
      const ids = selectedIds.has(note.id) ? Array.from(selectedIds) : [note.id];
      dragPayload = { type: 'notes', ids };
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', ids.join(','));
      e.dataTransfer.setData('application/x-memo-item', 'notes');
    });
    elItem.addEventListener('dragend', () => { dragPayload = null; });
  }

  function restDaysText(deletedAt) {
    const left = Math.max(1, Math.ceil((30 * 86400000 - (Date.now() - deletedAt)) / 86400000));
    return '剩余 ' + left + ' 天';
  }

  /* ---------------- 选择逻辑与右侧状态切换 ---------------- */
  function onNoteItemClick(e, note, visibleList) {
    rangeEndId = note.id;
    if (e.shiftKey && lastClickedId) {
      const ids = visibleList.map(x => x.id);
      const a = ids.indexOf(lastClickedId), b = ids.indexOf(note.id);
      if (a >= 0 && b >= 0) {
        const [s, end] = a < b ? [a, b] : [b, a];
        selectedIds = new Set(ids.slice(s, end + 1));
      } else selectedIds = new Set([note.id]);
    } else if (e.ctrlKey || e.metaKey) {
      if (selectedIds.has(note.id)) selectedIds.delete(note.id);
      else selectedIds.add(note.id);
      lastClickedId = note.id;
    } else {
      if (activeNoteId && activeNoteId !== note.id) cleanupEmptyActiveNote();
      selectedIds = new Set([note.id]);
      lastClickedId = note.id;
    }
    activeNoteId = selectedIds.size === 1 ? Array.from(selectedIds)[0] : null;
    renderNoteSelectionClasses();
    openEditorForSelection();
  }

  function renderNoteSelectionClasses() {
    $$('#notelist [data-id]').forEach(el => {
      el.classList.toggle('sel', selectedIds.has(el.getAttribute('data-id')));
    });
  }

  function cleanupEmptyActiveNote() {
    if (!activeNoteId) return;
    const prev = Store.getNote(activeNoteId);
    if (prev && !prev.deletedAt && Store.isNoteEmpty(prev) && !Editor.canUndo(prev.id) && !Editor.canRedo(prev.id)) {
      Store.purgeNotes([prev.id]);
      selectedIds.delete(prev.id);
      activeNoteId = null;
    }
  }

  async function openEditorForSelection() {
    const generation = ++editorSelectionGeneration;
    const scroll = $('#note-scroll');
    const lockSc = $('#lockscreen');
    const emptySc = $('#emptystate');
    const multiSc = $('#multistate');
    Editor.closeFindBar();

    const count = selectedIds.size;
    updateToolbarDisabledState();
    const sealed = nav.kind === 'folder' && Store.isFolderSealed(nav.id);
    const note = count === 1 ? Store.getNote(Array.from(selectedIds)[0]) : null;
    if (sealed || (note && note.locked && !Store.isUnlockedSession())) {
      Editor.load(null, '', true);
      scroll.hidden = true; emptySc.hidden = true; multiSc.hidden = true; lockSc.hidden = false;
      $('.cs-title', lockSc).textContent = sealed ? '此文件夹已锁定' : '此备忘录已锁定';
      $('#lock-note-title').textContent = sealed ? getNavTitle() : note.title;
      $('button[type="submit"]', lockSc).textContent = sealed ? '解锁文件夹' : '查看备忘录';
      $('#lock-pw').value = '';
      $('#lock-msg').textContent = '';
      $('#lock-hint-btn').hidden = !Store.getPasswordHint();
      return;
    }

    if (count === 0) {
      Editor.load(null, '', true);
      scroll.hidden = true; lockSc.hidden = true; multiSc.hidden = true; emptySc.hidden = false;
      $('#empty-text').textContent = Store.data.notes.every(n => n.deletedAt) ? '点按笔记列表中的新建按钮，写下第一条备忘录' : '未选择备忘录';
      return;
    }

    if (count > 1) {
      Editor.load(null, '', true);
      scroll.hidden = true; lockSc.hidden = true; emptySc.hidden = true; multiSc.hidden = false;
      $('#multi-text').textContent = '已选择 ' + count + ' 个备忘录';
      $('#multi-move').textContent = nav.kind === 'trash' ? '恢复所选' : '移到…';
      $('#multi-pin').hidden = nav.kind === 'trash';
      return;
    }

    if (!note) { selectedIds.clear(); return openEditorForSelection(); }
    activeNoteId = note.id;
    if (Editor.currentNoteId !== note.id) Editor.load(null, '', true);

    lockSc.hidden = true; emptySc.hidden = true; multiSc.hidden = true; scroll.hidden = false;
    const isTrash = !!note.deletedAt;
    $('#trash-banner').hidden = !isTrash;
    updateDateHeader(note);

    const html = await Store.getNoteHtml(note);
    if (generation !== editorSelectionGeneration || Store.getNote(note.id) !== note) return;
    Editor.load(note, html || '', isTrash);
    updateToolbarDisabledState();

    // 如果处于全局搜索中，自动滚动但保持编辑自由
    if (searchQuery.trim() && !note.locked) {
      // 用户按 Ctrl+F 可进一步高亮全部匹配
    }
  }

  function updateDateHeader(note) {
    if (!note) return;
    const prefix = showCreatedDate ? '创建于 ' : '';
    const ts = showCreatedDate ? note.created : note.modified;
    $('#note-date').textContent = prefix + fmtFull(ts);
  }

  function updateHistoryButtons() {
    const id = selectedIds.size === 1 ? selectedIds.values().next().value : null;
    $('#btn-undo').disabled = !id || !Editor.canUndo(id);
    $('#btn-redo').disabled = !id || !Editor.canRedo(id);
  }

  function updateToolbarDisabledState() {
    const single = selectedIds.size === 1 ? Store.getNote(Array.from(selectedIds)[0]) : null;
    const inTrash = nav.kind === 'trash' || !!(single && single.deletedAt);
    const lockedScreen = !!(single && single.locked && !Store.isUnlockedSession());
    const canEdit = !!(single && !inTrash && !lockedScreen);
    updateHistoryButtons();

    $('#btn-delete').disabled = selectedIds.size === 0;
    $('#btn-format').disabled = !canEdit;
    $('#btn-checklist').disabled = !canEdit;
    $('#btn-table').disabled = !canEdit;
    $('#btn-image').disabled = !canEdit;
    $('#btn-attach').disabled = !canEdit;
    $('#btn-sketch').disabled = !canEdit;
    $('#btn-lock').disabled = !single || inTrash;
    $('#btn-share').disabled = !single || lockedScreen;
    $('#btn-more').disabled = !single;

    const stickyBtn = $('#btn-sticky');
    if (stickyBtn) {
      stickyBtn.hidden = !Bridge.isWV2;
      const canSticky = !!(single && !inTrash && !desktopBlockReason(single));
      const onDesktop = canSticky && isDesktopStickyNote(single);
      stickyBtn.disabled = !canSticky;
      stickyBtn.classList.toggle('accent', onDesktop);
      stickyBtn.setAttribute('aria-pressed', String(onDesktop));
      const stickyLabel = onDesktop ? '取消钉到桌面便利贴' : '钉到桌面便利贴';
      stickyBtn.setAttribute('aria-label', stickyLabel);
      stickyBtn.dataset.tip = stickyLabel;
    }

    const lockButton = $('#btn-lock');
    const protectedNote = !!(single && single.locked);
    const unlocked = protectedNote && Store.isUnlockedSession();
    const lockLabel = unlocked ? '笔记已临时解锁，查看锁定选项' :
      protectedNote ? '笔记已锁定，查看解锁选项' : '笔记锁定选项';
    lockButton.dataset.toolIcon = unlocked ? 'unlock' : 'lock';
    lockButton.innerHTML = icon(lockButton.dataset.toolIcon);
    lockButton.classList.toggle('accent', protectedNote);
    lockButton.setAttribute('aria-label', lockLabel);
    lockButton.dataset.tip = lockLabel;
  }

  function renderAll(autoSelectFirst) {
    if (nav.kind === 'folder') {
      if (!Store.getFolder(nav.id)) nav = folderBeforeLock && Store.getFolder(folderBeforeLock) ? { kind: 'folder', id: folderBeforeLock } : { kind: 'all' };
      let folder = Store.getFolder(nav.id);
      folderBeforeLock = null;
      while (folder) {
        if (folder.protected) folderBeforeLock = folder.id;
        folder = Store.getFolder(folder.parentId);
      }
    }
    renderSidebar();
    pushDesktopNote(); // covers delete, move, recover and lock changes to the pinned note
    if (nav.kind === 'attachments') {
      resultWindow = null;
      $('#notelist').replaceChildren();
      ++editorSelectionGeneration;
      Editor.load(null, '', true);
      renderAttachmentsBrowser();
      return;
    }
    const list = renderNoteList();

    // 剔除不在当前列表中的选中项
    const visibleSet = new Set(list.map(n => n.id));
    for (const id of Array.from(selectedIds)) {
      if (!visibleSet.has(id)) selectedIds.delete(id);
    }
    if (selectedIds.size === 0 && autoSelectFirst && list.length > 0 && Store.settings.viewMode !== 'gallery') {
      selectedIds.add(list[0].id);
      activeNoteId = list[0].id;
      lastClickedId = list[0].id;
      renderNoteSelectionClasses();
    }
    return openEditorForSelection();
  }

  function refreshNoteRowInList(note) {
    const itemEl = $('#notelist [data-id="' + note.id + '"]');
    if (itemEl && Store.settings.viewMode !== 'gallery') {
      const tEl = $('.ni-title', itemEl);
      const dEl = $('.ni-date', itemEl);
      const pEl = $('.ni-prev', itemEl);
      if (tEl) tEl.innerHTML = highlightMatchHtml(note.title || '新备忘录', searchQuery.trim());
      if (dEl) dEl.textContent = fmtListDate(note.modified);
      if (pEl) pEl.innerHTML = buildSearchSnippet(note, searchQuery.trim());
    } else {
      renderNoteList();
      renderNoteSelectionClasses();
    }
  }

  /* ---------------- 编辑器实时回调（局部刷新避免重绘闪烁） ---------------- */
  async function onEditorChange(note, html) {
    const oldTags = (note.tags || []).join(',');
    const oldAttLen = (note.attachments || []).length;
    try {
      await Store.updateNoteHtml(note, html, true);
    } catch (e) {
      UI.toast('无法保存笔记修改：' + e.message);
      return;
    }
    updateDateHeader(note);
    refreshNoteRowInList(note);
    const newTags = (note.tags || []).join(',');
    if (oldTags !== newTags || oldAttLen !== (note.attachments || []).length) renderSidebar();
    if (note.id === Store.settings.desktopNoteId) pushDesktopNote();
  }

  /* ---------------- 新建、删除、移动、链接打开 ---------------- */
  async function handleNewNote() {
    const targetFolder = nav.kind === 'folder' ? nav.id : 'notes';
    if (Store.isFolderSealed(targetFolder) && !(await ensureUnlockedSession())) return;
    if (nav.kind === 'trash' || nav.kind === 'attachments') {
      nav = { kind: 'all' };
      updateViewModeClasses();
    }
    searchQuery = '';
    searchQuickFilter = null;
    $('#search').value = '';
    $('#search-clear').hidden = true;
    // 如果当前正打开着一篇空白备忘录，直接聚焦即可
    if (activeNoteId) {
      const cur = Store.getNote(activeNoteId);
      if (cur && !cur.deletedAt && cur.folderId === targetFolder && Store.isNoteEmpty(cur)) {
        if (Store.settings.viewMode === 'gallery') { galleryEditing = true; updateViewModeClasses(); }
        selectedIds = new Set([cur.id]);
        await renderAll(false);
        Editor.focusEnd();
        return;
      }
    }
    let initHtml = null;
    if (nav.kind === 'tags' && nav.tags && nav.tags.length) {
      const tag = Store.settings.newNoteStart || 'h1';
      initHtml = '<' + tag + '><br></' + tag + '><div>' + nav.tags.map(t => '#' + esc(t)).join(' ') + '</div>';
    }
    const note = Store.createNote(targetFolder, initHtml);
    const smart = nav.kind === 'smart' && Store.getSmartFolder(nav.id);
    if ((smart && !Store.matchSmartFolder(note, smart)) || (nav.kind === 'tags' && !nav.tags.length)) {
      nav = { kind: 'folder', id: note.folderId };
      updateViewModeClasses();
    }
    selectedIds = new Set([note.id]);
    activeNoteId = note.id;
    lastClickedId = note.id;
    if (Store.settings.viewMode === 'gallery') {
      galleryEditing = true;
      updateViewModeClasses();
    }
    renderAll(false);
    if (Store.settings.viewMode !== 'gallery') revealNoteRow(note);
    setTimeout(() => {
      const firstBlk = $('#editor').firstElementChild;
      if (firstBlk) {
        $('#editor').focus();
        const r = document.createRange();
        r.setStart(firstBlk, 0); r.collapse(true);
        const s = window.getSelection(); s.removeAllRanges(); s.addRange(r);
      }
    }, 20);
  }

  async function deleteNotesWithConfirm(ids) {
    if (!ids || !ids.length) return;
    if (nav.kind === 'trash') {
      const ok = await UI.confirm('永久删除备忘录？', '此操作无法撤销，这 ' + ids.length + ' 个备忘录将被彻底清除。', '永久删除', true);
      if (!ok) return;
      Store.purgeNotes(ids);
      UI.toast('已永久删除');
    } else {
      Store.trashNotes(ids);
      UI.toast(ids.length > 1 ? '已移到“最近删除” (' + ids.length + ')' : '已移到“最近删除”');
    }
    ids.forEach(id => selectedIds.delete(id));
    if (galleryEditing && selectedIds.size === 0) { galleryEditing = false; updateViewModeClasses(); }
    renderAll(true);
  }

  async function emptyTrash() {
    const trashed = Store.data.notes.filter(n => !!n.deletedAt).map(n => n.id);
    if (!trashed.length) return;
    const ok = await UI.confirm('清空“最近删除”？', '永久删除其中的全部 ' + trashed.length + ' 个备忘录，此操作不可恢复。', '全部删除', true);
    if (!ok) return;
    Store.purgeNotes(trashed);
    selectedIds.clear();
    renderAll(true);
  }

  function openNoteById(noteId) {
    const n = Store.getNote(noteId);
    if (!n || n.deletedAt) { UI.toast('目标备忘录不存在或已删除'); return; }
    nav = { kind: 'all' };
    searchQuery = '';
    searchQuickFilter = null;
    $('#search').value = '';
    $('#search-clear').hidden = true;
    selectedIds = new Set([n.id]);
    activeNoteId = n.id;
    lastClickedId = n.id;
    if (Store.settings.viewMode === 'gallery') galleryEditing = true;
    updateViewModeClasses();
    renderAll(false);
    if (Store.settings.viewMode !== 'gallery') revealNoteRow(n);
  }

  /* ---------------- 右键菜单与工具栏菜单 ---------------- */
  function moveSubmenuItems(ids) {
    return Store.data.folders.map(f => ({
      icon: 'folder',
      label: f.name,
      checked: ids.length === 1 && Store.getNote(ids[0]) && Store.getNote(ids[0]).folderId === f.id,
      action: () => moveNotesTo(ids, f.id),
    }));
  }

  async function moveNotesTo(ids, targetId) {
    if (Store.isFolderSealed(targetId) && !(await ensureUnlockedSession())) return;
    if (!Store.isFolderProtected(targetId) && ids.some(id => {
      const n = Store.getNote(id);
      return n && Store.isFolderProtected(n.folderId);
    }) && !(await UI.confirm('移出加密文件夹？', '移出的笔记将按目标文件夹的保护方式保存。', '移出'))) return;
    if (Store.moveNotes(ids, targetId)) renderAll(true);
  }

  async function moveFolderTo(id, parentId) {
    if (parentId && Store.isFolderSealed(parentId) && !(await ensureUnlockedSession())) return;
    const folder = Store.getFolder(id);
    if (!folder) return;
    if (Store.isFolderProtected(id) && !folder.protected && !Store.isFolderProtected(parentId) &&
        !(await UI.confirm('移出加密文件夹？', '此文件夹将不再继承上级的加密保护。', '移出'))) return;
    if (Store.moveFolder(id, parentId)) {
      const parent = Store.getFolder(parentId);
      if (parent) parent.collapsed = false;
      renderAll(true);
    }
  }

  function recoverToOriginal(ids) {
    Store.recoverNotes(ids);
    renderAll(true);
    UI.toast('笔记已恢复');
  }

  function onNoteContextMenu(e, note, visibleList) {
    if (!selectedIds.has(note.id)) {
      selectedIds = new Set([note.id]);
      activeNoteId = note.id;
      renderNoteSelectionClasses();
      openEditorForSelection();
    }
    const ids = Array.from(selectedIds);
    if (nav.kind === 'trash') {
      UI.menu([
        { label: '恢复到原文件夹', icon: 'recover', action: () => recoverToOriginal(ids) },
        { label: '恢复到文件夹…', icon: 'move', submenu: moveSubmenuItems(ids) },
        { sep: true },
        { label: '永久删除…', icon: 'trash', danger: true, action: () => deleteNotesWithConfirm(ids) },
      ], e.clientX, e.clientY);
      return;
    }

    const allPinned = ids.every(id => Store.getNote(id) && Store.getNote(id).pinned);
    const items = [
      {
        label: allPinned ? '取消置顶' : '置顶备忘录',
        icon: allPinned ? 'pinOff' : 'pin',
        action: () => {
          ids.forEach(id => { const x = Store.getNote(id); if (x) x.pinned = !allPinned; });
          Store.save();
          renderAll(false);
        },
      },
      { label: '移到…', icon: 'move', submenu: moveSubmenuItems(ids) },
    ];
    if (ids.length === 1) {
      items.push(
        Bridge.isWV2 && !desktopBlockReason(note)
          ? (isDesktopStickyNote(note)
            ? { label: '取消钉到桌面', icon: 'pinOff', action: () => pinNoteToDesktop(null, note.id) }
            : { label: '钉到桌面便利贴', icon: 'sticky', action: () => pinNoteToDesktop(note) })
          : null,
        { label: note.locked ? '移除备忘录锁' : '锁定备忘录', icon: note.locked ? 'unlock' : 'lock', action: () => toggleNoteLock(note) },
        { label: '创建副本', icon: 'copy', action: () => duplicateNote(note) },
        { label: '导出为 Markdown…', icon: 'download', action: () => exportNote(note, 'md') }
      );
    }
    items.push(
      { sep: true },
      { label: '删除', icon: 'trash', danger: true, action: () => deleteNotesWithConfirm(ids) }
    );
    UI.menu(items, e.clientX, e.clientY);
  }

  async function duplicateNote(note) {
    if (note.locked && !Store.isUnlockedSession()) { UI.toast('请先解锁备忘录再创建副本'); return; }
    const html = await Store.getNoteHtml(note);
    const copy = Store.createNote(note.folderId, html);
    copy.paper = note.paper;
    selectedIds = new Set([copy.id]);
    activeNoteId = copy.id;
    renderAll(false);
    UI.toast('已创建备忘录副本');
  }

  /* ---------------- 锁定备忘录与密码管理 ---------------- */
  async function promptCreatePassword() {
    const pw1 = h('input', { class: 'modal-input', type: 'password', placeholder: '输入密码' });
    const pw2 = h('input', { class: 'modal-input', type: 'password', placeholder: '再次验证密码' });
    const hint = h('input', { class: 'modal-input', type: 'text', placeholder: '密码提示（选填，推荐设置）' });
    const body = h('div', { class: 'form-grid' }, pw1, pw2, hint);
    const res = await UI.modal({
      icon: 'lock',
      title: '创建备忘录密码',
      message: '这个密码用于解锁加密文件夹和单篇备忘录。请妥善保管，忘记密码后无法恢复加密内容。',
      body,
      buttons: [
        { label: '取消', value: null },
        { label: '设好密码', primary: true, value: () => ({ pw1: pw1.value, pw2: pw2.value, hint: hint.value.trim() }) },
      ],
      validate: v => {
        if (!v.pw1) return '密码不能为空';
        if (v.pw1 !== v.pw2) return '两次输入的密码不一致';
        return null;
      },
    });
    if (!res) return false;
    await Store.setupPassword(res.pw1, res.hint);
    UI.toast('备忘录密码已启用');
    return true;
  }

  async function ensureUnlockedSession() {
    if (!Store.hasPassword()) return promptCreatePassword();
    if (Store.isUnlockedSession()) return true;
    const pw = h('input', { class: 'modal-input', type: 'password', placeholder: '输入备忘录密码' });
    const hintStr = Store.getPasswordHint();
    const res = await UI.modal({
      icon: 'lock',
      title: '输入备忘录密码',
      message: hintStr ? ('密码提示：' + hintStr) : '输入密码以操作锁定的备忘录',
      body: pw,
      buttons: [{ label: '取消', value: null }, { label: '解锁', primary: true, value: () => pw.value }],
    });
    if (!res) return false;
    let ok;
    try { ok = await Store.unlockWithPassword(res); }
    catch (e) { UI.toast(e.message); return false; }
    if (!ok) { UI.toast('密码不正确'); return false; }
    renderAll(false);
    return true;
  }

  async function toggleNoteLock(note) {
    if (!note) return;
    if (!note.locked) {
      if (!(await ensureUnlockedSession())) return;
      await Store.lockNote(note);
      UI.toast('已为此备忘录加锁');
      renderAll(false);
    } else {
      if (!(await ensureUnlockedSession())) return;
      await Store.unlockRemoveNoteLock(note);
      UI.toast('已移除此备忘录的密码锁');
      renderAll(false);
    }
  }

  function openLockMenu(btn) {
    const note = activeNoteId ? Store.getNote(activeNoteId) : null;
    if (!note) return;
    const items = [];
    if (!note.locked) {
      items.push({ label: '锁定此备忘录', icon: 'lock', action: () => toggleNoteLock(note) });
    } else {
      if (!Store.isUnlockedSession()) {
        items.push({ label: '输入密码查看…', icon: 'unlock', action: () => $('#lock-pw').focus() });
      } else {
        items.push({ label: '立即锁定', icon: 'lock', action: lockWorkspace });
        items.push({ label: '移除此备忘录的锁', icon: 'unlock', action: () => toggleNoteLock(note) });
      }
    }
    if (Store.hasPassword() && Store.isUnlockedSession() && !note.locked) {
      items.push({ sep: true });
      items.push({ label: '立即锁定', icon: 'lock', action: lockWorkspace });
    }
    UI.menuFor(btn, items, { alignRight: true });
  }

  async function lockWorkspace() {
    try {
      await Editor.finishTransfers();
      await Store.lockSessionNow();
      onSessionLocked();
    } catch (e) { UI.toast('锁定未完成：' + e.message); }
  }

  function onSessionLocked() {
    resultWindow = null;
    ++editorSelectionGeneration;
    Editor.clearHistory();
    UI.closeMenus(0);
    $$('#modal-layer .modal').reverse().forEach(box => { if (box._finish) box._finish(null); });
    Editor.load(null, '', true);
    $('#notelist').replaceChildren();
    $('#list-title').textContent = '';
    $('#list-count').textContent = '';
    $('#lock-note-title').textContent = '';
    $('#note-date').textContent = '';
    $('#att-body').replaceChildren();
    $('#att-search').value = attQuery = '';
    $('#find-input').value = '';
    $('#replace-input').value = '';
    $('#search').value = searchQuery = '';
    $('#search-clear').hidden = true;
    if (nav.kind === 'tags') nav = { kind: 'all' };
    activeNoteId = null;
    selectedIds.clear();
    galleryEditing = false;
    renderAll(false);
    updateViewModeClasses();
    UI.toast('加密内容已锁定');
  }

  /* ---------------- 导出、导入与共享菜单（iOS 26 Markdown） ---------------- */
  async function exportNote(note, format) {
    if (!note) return;
    if (note.locked && !Store.isUnlockedSession()) { UI.toast('请先解锁备忘录'); return; }
    const html = await Store.getNoteHtml(note);
    const safeName = (note.title || '备忘录').replace(/[\\/:*?"<>|]/g, '_').slice(0, 60);
    if (format === 'md') {
      const md = htmlToMarkdown(html);
      const r = await Bridge.call('exportFile', { defaultName: safeName + '.md', content: md, filter: 'Markdown 文件 (*.md)|*.md|所有文件 (*.*)|*.*' });
      if (r && r.saved) UI.toast('已导出 Markdown');
    } else if (format === 'txt') {
      const txt = htmlToText(html);
      const r = await Bridge.call('exportFile', { defaultName: safeName + '.txt', content: txt, filter: '文本文件 (*.txt)|*.txt|所有文件 (*.*)|*.*' });
      if (r && r.saved) UI.toast('已导出纯文本');
    } else if (format === 'html') {
      const doc = '<!DOCTYPE html><html><head><meta charset="utf-8"><title>' + esc(note.title) + '</title><style>body{font-family:-apple-system,"Microsoft YaHei UI",sans-serif;max-width:740px;margin:32px auto;padding:0 20px;line-height:1.65;color:#1d1d1f}table{border-collapse:collapse}td,th{border:1px solid #ccc;padding:6px 10px}blockquote{border-left:3px solid #f5b800;margin:8px 0;padding-left:12px;color:#555}img{max-width:100%;border-radius:8px}</style></head><body>' + html + '</body></html>';
      const r = await Bridge.call('exportFile', { defaultName: safeName + '.html', content: doc, filter: '网页文件 (*.html)|*.html' });
      if (r && r.saved) UI.toast('已导出 HTML');
    }
  }

  /* ---------------- 附件总览视图 (Attachments Browser) ---------------- */
  function renderAttachmentsBrowser() {
    const box = $('#att-body');
    box.innerHTML = '';
    const all = Store.allAttachments();
    const q = attQuery.trim().toLowerCase();

    const filtered = all.filter(a => {
      if (attTab === 'media' && a.kind !== 'image' && a.kind !== 'sketch') return false;
      if (attTab === 'docs' && a.kind !== 'pdf' && a.kind !== 'file') return false;
      if (attTab === 'links' && a.kind !== 'link') return false;
      return !q || String(a.name || '').toLowerCase().includes(q) ||
        String(a.noteTitle || '').toLowerCase().includes(q) ||
        (a.kind === 'link' && /^https?:\/\//i.test(a.url) && a.url.toLowerCase().includes(q));
    });

    if (!filtered.length) {
      box.appendChild(h('div', { class: 'center-state', style: { height: '280px' } },
        h('div', { class: 'empty-ic', html: icon(attTab === 'links' ? 'globe' : attTab === 'docs' ? 'doc' : 'image') }),
        h('div', { class: 'cs-title muted', text: q ? '没有匹配的附件' : '此分类暂无附件' })
      ));
      return;
    }

    if (attTab === 'media') {
      const grid = h('div', { class: 'att-grid-media' });
      filtered.forEach(a => {
        const card = h('div', {
          class: 'att-mcard',
          onclick: () => openNoteById(a.noteId),
          oncontextmenu: (e) => {
            e.preventDefault();
            UI.menu([
              { label: '跳转到所在备忘录（' + a.noteTitle + '）', icon: 'note', action: () => openNoteById(a.noteId) },
              a.fileName ? { label: '用系统默认查看器打开', icon: 'image', action: () => Bridge.call('openMediaFile', { fileName: a.fileName }) } : null,
              (Bridge.isWV2 && a.fileName) ? { label: '在文件夹中显示', icon: 'folder', action: () => Bridge.call('revealMediaFile', { fileName: a.fileName }) } : null,
            ], e.clientX, e.clientY);
          },
        },
          h('img', { src: a.url, loading: 'lazy' }),
          h('div', { class: 'att-mcard-foot' },
            h('span', { class: 'att-mcard-note', text: a.noteTitle }),
            h('span', { class: 'muted', style: { fontSize: '11px' }, text: a.kind === 'sketch' ? '涂鸦' : '图片' })
          )
        );
        grid.appendChild(card);
      });
      box.appendChild(grid);
    } else if (attTab === 'docs') {
      const list = h('div', { class: 'att-list-rows' });
      filtered.forEach(a => {
        const isPdf = a.kind === 'pdf';
        list.appendChild(h('div', { class: 'att-row-card' },
          h('div', { class: 'att-badge' + (isPdf ? ' is-pdf' : ''), text: (a.ext || 'FILE').slice(0, 4) }),
          h('div', { class: 'att-info' },
            h('div', { class: 'att-name', text: a.name }),
            h('div', { class: 'att-sub', text: '来自：' + a.noteTitle + (a.size ? ' · ' + fmtBytes(a.size) : '') })
          ),
          h('div', { class: 'att-actions' },
            h('button', { class: 'pill-btn', text: '打开文件', onclick: () => { if (a.fileName) Bridge.call('openMediaFile', { fileName: a.fileName }); } }),
            h('button', { class: 'pill-btn', text: '查看备忘录', onclick: () => openNoteById(a.noteId) })
          )
        ));
      });
      box.appendChild(list);
    } else {
      const list = h('div', { class: 'att-list-rows' });
      filtered.forEach(a => {
        list.appendChild(h('div', { class: 'att-row-card' },
          h('div', { class: 'lc-icon', html: icon('globe') }),
          h('div', { class: 'att-info' },
            h('div', { class: 'att-name', text: a.name }),
            h('div', { class: 'att-sub', text: a.url + ' · 来自：' + a.noteTitle })
          ),
          h('div', { class: 'att-actions' },
            h('button', { class: 'pill-btn', text: '访问网页', onclick: () => Bridge.call('openExternal', { url: a.url }) }),
            h('button', { class: 'pill-btn', text: '查看备忘录', onclick: () => openNoteById(a.noteId) })
          )
        ));
      });
      box.appendChild(list);
    }
  }

  /* ---------------- 单篇历史版本快照查看与恢复 ---------------- */
  async function showNoteHistoryModal(note) {
    if (!note || note.locked) { UI.toast('锁定备忘录不保留明文历史快照'); return; }
    const snaps = Array.isArray(note.history) ? note.history : [];
    if (!snaps.length) {
      UI.toast('此备忘录暂无早期历史版本（编辑修改后将自动记录）');
      return;
    }

    let selIdx = 0;
    const listBox = h('div', { class: 'hist-list' });
    const prevBox = h('div', { class: 'hist-prev' });

    const renderSel = () => {
      listBox.innerHTML = '';
      snaps.forEach((sn, idx) => {
        listBox.appendChild(h('div', {
          class: 'hist-item' + (idx === selIdx ? ' active' : ''),
          onclick: () => { selIdx = idx; renderSel(); },
        },
          fmtFull(sn.ts),
          h('small', { text: (sn.chars || 0) + ' 字' })
        ));
      });
      prevBox.innerHTML = snaps[selIdx].html || '';
    };
    renderSel();

    const body = h('div', { class: 'hist-wrap' }, listBox, prevBox);
    const restore = await UI.modal({
      cls: 'hist-modal',
      title: '历史版本记录（保留最近 ' + snaps.length + ' 个版本）',
      body,
      buttons: [
        { label: '关闭', value: false },
        { label: '恢复到此版本', primary: true, value: true },
      ],
    });
    if (!restore) return;
    Store.restoreNoteHistory(note, snaps[selIdx].html);
    renderAll(false);
    UI.toast('已恢复到所选历史版本');
  }

  /* ---------------- Apple 备忘录与多格式导入菜单 ---------------- */
  function buildImportSubmenu() {
    return [
      { label: '导入文件 (.html / .md / .rtf / .txt / .zip)…', icon: 'doc', action: () => importApple('files') },
      { label: '导入 Apple 隐私导出整包 (.zip)…', icon: 'upload', action: () => importApple('zip') },
      { label: '导入导出文件夹 / .rtfd 包…', icon: 'folder', action: () => importApple('folder') },
    ];
  }

  async function importApple(mode) {
    const targetFolder = nav.kind === 'folder' ? nav.id : 'notes';
    if (Store.isFolderSealed(targetFolder) && !(await ensureUnlockedSession())) return;
    const items = await Bridge.call('importAppleNotes', { mode: mode || 'files', privateMedia: Store.isFolderProtected(targetFolder) });
    if (!items || !items.length) return;
    if (!Store.getFolder(targetFolder) || Store.isFolderSealed(targetFolder)) { UI.toast('文件夹已锁定或已移除，请重新导入。'); return; }
    const created = Store.importParsedNotes(items, targetFolder);
    if (created.length) {
      if (nav.kind === 'attachments' || nav.kind === 'trash') nav = { kind: 'all' };
      selectedIds = new Set([created[0].id]);
      activeNoteId = created[0].id;
      lastClickedId = created[0].id;
      updateViewModeClasses();
      renderAll(false);
      UI.toast('成功导入 ' + created.length + ' 条备忘录');
    } else {
      UI.toast('未在所选位置发现可导入的备忘录');
    }
  }

  function openShareMenu(btn) {
    const note = activeNoteId ? Store.getNote(activeNoteId) : null;
    if (!note) return;
    UI.menuFor(btn, [
      { header: '导出与共享' },
      { label: '导出为 Markdown (.md)…', icon: 'download', action: () => exportNote(note, 'md') },
      { label: '导出为纯文本 (.txt)…', icon: 'doc', action: () => exportNote(note, 'txt') },
      { label: '导出为网页 (.html)…', icon: 'share', action: () => exportNote(note, 'html') },
      { sep: true },
      {
        label: '拷贝全文为 Markdown', icon: 'copy', action: async () => {
          const html = await Store.getNoteHtml(note);
          await navigator.clipboard.writeText(htmlToMarkdown(html));
          UI.toast('已拷贝 Markdown 到剪贴板');
        },
      },
      {
        label: '拷贝纯文本', icon: 'copy', action: async () => {
          const html = await Store.getNoteHtml(note);
          await navigator.clipboard.writeText(htmlToText(html));
          UI.toast('已拷贝纯文本到剪贴板');
        },
      },
      { sep: true },
      { label: '从 Apple 备忘录 / 本地导入', icon: 'upload', submenu: buildImportSubmenu() },
      { label: '打印…', icon: 'print', shortcut: 'Ctrl+P', action: () => Bridge.call('print') },
    ], { alignRight: true });
  }

  /* ---------------- 更多操作菜单（横线与网格、查找、章节、统计） ---------------- */
  function openLinesAndGridsPopover(anchor) {
    const note = activeNoteId ? Store.getNote(activeNoteId) : null;
    if (!note) return;
    const grid = h('div', { class: 'lg-grid' });
    PAPER_OPTIONS.forEach(opt => {
      const cell = h('div', {
        class: 'lg-cell ' + opt.cls + ((note.paper || 'none') === opt.id ? ' active' : ''),
        onclick: () => {
          note.paper = opt.id;
          Editor.updatePaper(opt.id);
          Store.save();
          UI.closeMenus();
        },
      }, h('span', { text: opt.label }));
      grid.appendChild(cell);
    });
    UI.popover(grid, anchor, { alignRight: true });
  }

  async function showNoteInfoModal(note) {
    const html = (note.locked && !Store.isUnlockedSession()) ? '' : (await Store.getNoteHtml(note));
    const txt = htmlToText(html || '');
    const chars = txt.replace(/\s/g, '').length;
    const lines = txt.split('\n').filter(Boolean).length;
    const folder = Store.getFolder(note.folderId);
    const body = h('div', { class: 'form-grid', style: { fontSize: '13px' } },
      h('div', { class: 'form-row' }, h('span', { class: 'muted', text: '所属文件夹' }), h('span', { text: folder ? folder.name : '备忘录' })),
      h('div', { class: 'form-row' }, h('span', { class: 'muted', text: '创建时间' }), h('span', { text: fmtFull(note.created) })),
      h('div', { class: 'form-row' }, h('span', { class: 'muted', text: '最后编辑' }), h('span', { text: fmtFull(note.modified) })),
      h('div', { class: 'form-row' }, h('span', { class: 'muted', text: '字数（不含空白）' }), h('span', { text: note.locked && !Store.isUnlockedSession() ? '已锁定' : (chars + ' 字 / ' + lines + ' 段') })),
      h('div', { class: 'form-row' }, h('span', { class: 'muted', text: '标签' }), h('span', { text: (note.tags && note.tags.length) ? note.tags.map(t => '#' + t).join(' ') : '无' }))
    );
    UI.modal({ title: '备忘录信息', body, buttons: [{ label: '完成', primary: true, value: true }] });
  }

  function openNoteMoreMenu(btn) {
    const note = activeNoteId ? Store.getNote(activeNoteId) : null;
    if (!note) return;
    const hiddenTools = $$('.editor-actions [data-tool-icon]').filter(tool => tool.id !== 'btn-sticky' && !tool.hidden && !tool.getClientRects().length);
    const toolbarItems = hiddenTools.map(tool => ({
      label: tool.getAttribute('aria-label'), icon: tool.dataset.toolIcon,
      disabled: tool.disabled, action: () => tool.click(),
    }));
    if (toolbarItems.length) toolbarItems.push({ sep: true });
    if (note.deletedAt) {
      UI.menuFor(btn, [
        ...toolbarItems,
        { label: '恢复此备忘录', icon: 'recover', action: () => recoverToOriginal([note.id]) },
        { label: '永久删除…', icon: 'trash', danger: true, action: () => deleteNotesWithConfirm([note.id]) },
      ], { alignRight: true });
      return;
    }
    const lockedOut = note.locked && !Store.isUnlockedSession();
    UI.menuFor(btn, [
      ...toolbarItems,
      { label: note.pinned ? '取消置顶' : '置顶备忘录', icon: note.pinned ? 'pinOff' : 'pin', action: () => { note.pinned = !note.pinned; Store.save(); renderAll(false); } },
      Bridge.isWV2 && !desktopBlockReason(note)
        ? (isDesktopStickyNote(note)
          ? { label: '取消钉到桌面', icon: 'pinOff', action: () => pinNoteToDesktop(null, note.id) }
          : { label: '钉到桌面便利贴', icon: 'sticky', action: () => pinNoteToDesktop(note) })
        : null,
      { label: '在备忘录中查找…', icon: 'search', shortcut: 'Ctrl+F', disabled: lockedOut, action: () => Editor.openFindBar(false) },
      { label: '查找与替换…', icon: 'rename', shortcut: 'Ctrl+H', disabled: lockedOut, action: () => Editor.openFindBar(true) },
      { label: '移到文件夹…', icon: 'move', submenu: moveSubmenuItems([note.id]) },
      { label: '横线与网格…', icon: 'lines', disabled: lockedOut, action: () => setTimeout(() => openLinesAndGridsPopover(btn), 10) },
      { sep: true },
      {
        label: '清单批量操作', icon: 'checklist', disabled: lockedOut, submenu: [
          { label: '全部勾选', action: () => Editor.checklistBatch('checkAll') },
          { label: '全部取消勾选', action: () => Editor.checklistBatch('uncheckAll') },
          { label: '将已勾选项移到底部', action: () => Editor.checklistBatch('sort') },
          { sep: true },
          { label: '删除已勾选项目', danger: true, action: () => Editor.checklistBatch('deleteChecked') },
        ],
      },
      { label: '折叠所有章节', icon: 'collapse', disabled: lockedOut, action: () => Editor.collapseAllSections(true) },
      { label: '展开所有章节', icon: 'expand', disabled: lockedOut, action: () => Editor.collapseAllSections(false) },
      { sep: true },
      { label: '创建副本', icon: 'copy', disabled: lockedOut, action: () => duplicateNote(note) },
      { label: '历史版本记录…', icon: 'history', disabled: note.locked, action: () => showNoteHistoryModal(note) },
      { label: '备忘录统计信息…', icon: 'info', action: () => showNoteInfoModal(note) },
      { sep: true },
      { label: '删除备忘录', icon: 'trash', danger: true, action: () => deleteNotesWithConfirm([note.id]) },
    ], { alignRight: true });
  }

  /* ---------------- 列表显示选项菜单（按日期分组、排序方式） ---------------- */
  function openListOptionsMenu(btn) {
    const cur = getActiveSort();
    const setSort = (by, dir) => {
      if (nav.kind === 'folder') {
        const f = Store.getFolder(nav.id);
        if (f) { f.sortBy = by; f.sortDir = dir || (by === 'title' ? 'asc' : 'desc'); }
      } else if (nav.kind === 'smart') {
        const sf = Store.getSmartFolder(nav.id);
        if (sf) { sf.sortBy = by; sf.sortDir = dir || (by === 'title' ? 'asc' : 'desc'); }
      } else {
        Store.settings.sortBy = by;
        Store.settings.sortDir = dir || (by === 'title' ? 'asc' : 'desc');
      }
      Store.save();
      renderAll(false);
    };

    UI.menuFor(btn, [
      { header: '视图方式' },
      { label: '以列表显示', icon: 'list', checked: Store.settings.viewMode === 'list', action: () => setViewMode('list') },
      { label: '以画廊显示', icon: 'gallery', checked: Store.settings.viewMode === 'gallery', action: () => setViewMode('gallery') },
      { sep: true },
      { header: '排列方式' },
      { label: '按编辑日期（最新最前）', checked: cur.sortBy === 'edited' && cur.sortDir === 'desc', action: () => setSort('edited', 'desc') },
      { label: '按编辑日期（最旧最前）', checked: cur.sortBy === 'edited' && cur.sortDir === 'asc', action: () => setSort('edited', 'asc') },
      { label: '按创建日期（最新最前）', checked: cur.sortBy === 'created' && cur.sortDir === 'desc', action: () => setSort('created', 'desc') },
      { label: '按创建日期（最旧最前）', checked: cur.sortBy === 'created' && cur.sortDir === 'asc', action: () => setSort('created', 'asc') },
      { label: '按标题（A → Z）', checked: cur.sortBy === 'title' && cur.sortDir === 'asc', action: () => setSort('title', 'asc') },
      { label: '按标题（Z → A）', checked: cur.sortBy === 'title' && cur.sortDir === 'desc', action: () => setSort('title', 'desc') },
      { sep: true },
      {
        label: '按日期分组',
        checked: !!Store.settings.groupByDate,
        action: () => { Store.settings.groupByDate = !Store.settings.groupByDate; Store.save(); renderAll(false); },
      },
      { sep: true },
      { label: '从 Apple 备忘录 / 本地导入', icon: 'upload', submenu: buildImportSubmenu() },
      Bridge.isWV2 ? { label: '打开悬浮快速备忘录小窗', icon: 'bolt', action: () => Bridge.call('openQuickNote') } : null,
    ], { alignRight: true });
  }

  function setViewMode(mode) {
    Store.settings.viewMode = mode;
    galleryEditing = false;
    Store.save();
    updateViewModeClasses();
    renderAll(mode === 'list');
  }

  /* ---------------- 文件夹、智能文件夹、标签管理对话框 ---------------- */
  function openNewFolderMenu(btn) {
    UI.menuFor(btn, [
      { label: '新建文件夹…', icon: 'folderPlus', action: () => createFolderPrompt(null) },
      { label: '新建智能文件夹…', icon: 'smart', action: () => openSmartFolderDialog(null) },
    ], { flipY: btn.getBoundingClientRect().top - 6 });
  }

  async function createFolderPrompt(parentId) {
    const name = await UI.prompt(parentId ? '新建子文件夹' : '新建文件夹', '输入此文件夹的名称', '', '创建', '例如：账号、灵感、工作');
    if (!name) return;
    const f = Store.createFolder(name, parentId);
    if (parentId) { const p = Store.getFolder(parentId); if (p) p.collapsed = false; }
    nav = { kind: 'folder', id: f.id };
    renderAll(true);
  }

  function openFolderMenu(folder, btn) {
    const sealed = Store.isFolderSealed(folder.id);
    const protectedHere = !!folder.protected;
    const inherited = !protectedHere && Store.isFolderProtected(folder.id);
    const encrypt = async () => {
      try {
        if (!(await ensureUnlockedSession())) return;
        await Editor.finishTransfers();
        if (protectedHere) {
          if (!(await UI.confirm('移除文件夹加密？', '此文件夹中仅由它保护的内容将以明文保存。独立设置的密码锁仍然有效。', '移除加密'))) return;
          await Store.unprotectFolder(folder.id);
          renderAll(false);
          UI.toast('已移除文件夹加密');
        } else {
          await Store.protectFolder(folder.id);
          nav = { kind: 'folder', id: folder.id };
          await lockWorkspace();
        }
      } catch (e) { UI.toast('文件夹操作未完成：' + e.message); }
    };
    UI.menuFor(btn, [
      sealed ? { label: '解锁文件夹…', icon: 'unlock', action: async () => {
        if (await ensureUnlockedSession()) switchNav({ kind: 'folder', id: folder.id });
      } } : null,
      !sealed && Store.isFolderProtected(folder.id) ? { label: '立即锁定', icon: 'lock', action: lockWorkspace } : null,
      { label: protectedHere ? '移除文件夹加密…' : inherited ? '已继承上级文件夹加密' : '加密文件夹…',
        icon: protectedHere ? 'unlock' : 'lock', disabled: inherited, action: encrypt },
      !sealed ? { sep: true } : null,
      !sealed ? { label: '新建子文件夹…', icon: 'folderPlus', action: () => createFolderPrompt(folder.id) } : null,
      !folder.system && !sealed ? {
        label: '重命名文件夹…', icon: 'rename', action: async () => {
          const name = await UI.prompt('重命名文件夹', '', folder.name, '存储');
          if (name) { folder.name = name; Store.save(); renderAll(false); }
        },
      } : null,
      folder.parentId && !sealed ? { label: '移至顶层文件夹', icon: 'move', action: () => moveFolderTo(folder.id, null) } : null,
      !folder.system && !sealed ? {
        label: '删除文件夹…', icon: 'trash', danger: true, action: async () => {
          const ok = await UI.confirm('删除“' + folder.name + '”？', '文件夹中的备忘录将被移入“最近删除”（30 天内可恢复）。', '删除', true);
          if (!ok) return;
          if (!Store.deleteFolder(folder.id)) { UI.toast('请先移除此目录中单独设置的文件夹加密，再删除。'); return; }
          if (nav.kind === 'folder' && nav.id === folder.id) nav = { kind: 'all' };
          renderAll(true);
        },
      } : null,
    ]);
  }

  function openSmartFolderMenu(sf, btn) {
    UI.menuFor(btn, [
      { label: '编辑智能文件夹筛选条件…', icon: 'smart', action: () => openSmartFolderDialog(sf) },
      { sep: true },
      {
        label: '删除智能文件夹', icon: 'trash', danger: true, action: async () => {
          const ok = await UI.confirm('删除智能文件夹“' + sf.name + '”？', '这不会删除任何备忘录本身。', '删除', true);
          if (!ok) return;
          Store.deleteSmartFolder(sf.id);
          if (nav.kind === 'smart' && nav.id === sf.id) nav = { kind: 'all' };
          renderAll(true);
        },
      },
    ]);
  }

  async function openSmartFolderDialog(existing, preset) {
    const initial = existing || preset;
    const nameInp = h('input', { class: 'modal-input', type: 'text', value: initial ? initial.name : '', placeholder: '智能文件夹名称（如：待办清单、近期灵感）' });
    const modeSel = h('select', { class: 'modal-input' },
      h('option', { value: 'all', text: '包含满足所有筛选条件的备忘录' }),
      h('option', { value: 'any', text: '包含满足任一筛选条件的备忘录' })
    );
    modeSel.value = initial ? initial.mode : 'all';

    const rulesBox = h('div', { class: 'form-grid' });
    const rules = (initial && initial.rules && initial.rules.length)
      ? JSON.parse(JSON.stringify(initial.rules))
      : [{ field: 'checklist', op: 'unchecked', value: '' }];

    function renderRules() {
      rulesBox.innerHTML = '';
      rules.forEach((r, idx) => {
        const fieldSel = h('select', { style: { flex: '1' } },
          h('option', { value: 'tag', text: '标签' }),
          h('option', { value: 'checklist', text: '清单' }),
          h('option', { value: 'edited', text: '编辑时间' }),
          h('option', { value: 'created', text: '创建时间' }),
          h('option', { value: 'attachment', text: '附件/表格' }),
          h('option', { value: 'pinned', text: '置顶状态' }),
          h('option', { value: 'locked', text: '锁定状态' }),
          h('option', { value: 'text', text: '包含关键词' })
        );
        fieldSel.value = r.field;

        const opSel = h('select', { style: { flex: '1' } });
        const valInp = h('input', { class: 'modal-input', style: { flex: '1' }, type: 'text', value: r.value || '' });

        const syncControls = () => {
          opSel.innerHTML = '';
          valInp.hidden = true;
          if (r.field === 'tag') {
            [['is', '包含指定标签'], ['not', '不含指定标签'], ['any_tag', '带有任意标签'], ['no_tag', '没有任何标签']].forEach(([v, t]) => opSel.appendChild(h('option', { value: v, text: t })));
            opSel.value = ['is', 'not', 'any_tag', 'no_tag'].includes(r.op) ? r.op : 'is';
            r.op = opSel.value;
            valInp.hidden = !(r.op === 'is' || r.op === 'not');
            valInp.placeholder = '标签名（不含#）';
          } else if (r.field === 'checklist') {
            [['has', '包含清单'], ['unchecked', '有未完成项'], ['checked_only', '全部已完成'], ['none', '不含清单']].forEach(([v, t]) => opSel.appendChild(h('option', { value: v, text: t })));
            opSel.value = ['has', 'unchecked', 'checked_only', 'none'].includes(r.op) ? r.op : 'has';
            r.op = opSel.value;
          } else if (r.field === 'edited' || r.field === 'created') {
            [['within', '过去 N 天内'], ['older', '早于 N 天前']].forEach(([v, t]) => opSel.appendChild(h('option', { value: v, text: t })));
            opSel.value = r.op === 'older' ? 'older' : 'within';
            r.op = opSel.value;
            valInp.hidden = false;
            if (!r.value) { r.value = '7'; valInp.value = '7'; }
            valInp.placeholder = '天数';
          } else if (r.field === 'attachment') {
            [['has', '包含图片或表格'], ['none', '无附件']].forEach(([v, t]) => opSel.appendChild(h('option', { value: v, text: t })));
            opSel.value = r.op === 'none' ? 'none' : 'has';
            r.op = opSel.value;
          } else if (r.field === 'pinned' || r.field === 'locked') {
            [['yes', '是'], ['no', '否']].forEach(([v, t]) => opSel.appendChild(h('option', { value: v, text: t })));
            opSel.value = r.op === 'no' ? 'no' : 'yes';
            r.op = opSel.value;
          } else if (r.field === 'text') {
            [['has', '包含文字'], ['not', '不含文字']].forEach(([v, t]) => opSel.appendChild(h('option', { value: v, text: t })));
            opSel.value = r.op === 'not' ? 'not' : 'has';
            r.op = opSel.value;
            valInp.hidden = false;
            valInp.placeholder = '输入关键词';
          }
        };
        syncControls();

        fieldSel.onchange = () => { r.field = fieldSel.value; r.op = ''; r.value = ''; valInp.value = ''; syncControls(); };
        opSel.onchange = () => { r.op = opSel.value; syncControls(); };
        valInp.oninput = () => { r.value = valInp.value; };

        const delBtn = h('button', {
          class: 'tb-btn small', html: icon('x'),
          disabled: rules.length <= 1,
          onclick: () => { rules.splice(idx, 1); renderRules(); },
        });
        rulesBox.appendChild(h('div', { style: { display: 'flex', gap: '6px', alignItems: 'center' } }, fieldSel, opSel, valInp, delBtn));
      });
    }
    renderRules();

    const addRuleBtn = h('button', {
      class: 'pill-btn', style: { alignSelf: 'flex-start' }, text: '+ 添加筛选条件',
      onclick: () => { rules.push({ field: 'tag', op: 'any_tag', value: '' }); renderRules(); },
    });

    const body = h('div', { class: 'form-grid' }, nameInp, modeSel, rulesBox, addRuleBtn);
    const res = await UI.modal({
      wide: true,
      icon: 'smart',
      title: existing ? '编辑智能文件夹' : '新建智能文件夹',
      body,
      buttons: [{ label: '取消', value: null }, { label: '好', primary: true, value: () => ({ name: nameInp.value.trim(), mode: modeSel.value, rules }) }],
      validate: v => !v.name ? '请输入智能文件夹名称' : null,
    });
    if (!res) return;
    const sf = { id: existing ? existing.id : ('sf_' + uid()), name: res.name, mode: res.mode, rules: res.rules, sortBy: existing ? existing.sortBy : null, sortDir: existing ? existing.sortDir : null };
    Store.saveSmartFolder(sf);
    nav = { kind: 'smart', id: sf.id };
    renderAll(true);
  }

  function openTagContextMenu(tag, x, y) {
    const selected = nav.kind === 'tags' && nav.tags.includes(tag);
    const tags = selected ? nav.tags : [tag];
    UI.menu([
      { label: '用标签创建智能文件夹…', icon: 'smart', action: () => openSmartFolderDialog(null, {
        name: tags.map(t => '#' + t).join(' '), mode: selected && nav.match === 'any' ? 'any' : 'all',
        rules: tags.map(value => ({ field: 'tag', op: 'is', value })),
      }) },
      { sep: true },
      {
        label: '重命名标签“#' + tag + '”…', icon: 'rename', action: async () => {
          const next = await UI.prompt('重命名标签', '所有未锁定备忘录中的 #' + tag + ' 都将同步更新', tag, '重命名');
          if (!next) return;
          const cnt = Store.renameTagEverywhere(tag, next);
          if (nav.kind === 'tags' && nav.tags) nav.tags = nav.tags.map(t => t === tag ? next.replace(/^#+/, '').toLowerCase() : t);
          renderAll(false);
          UI.toast('已在 ' + cnt + ' 个备忘录中更新标签');
        },
      },
      {
        label: '移除标签“#' + tag + '”…', icon: 'trash', danger: true, action: async () => {
          const ok = await UI.confirm('移除标签“#' + tag + '”？', '将从所有未锁定备忘录正文中移除该标签符号，不会删除备忘录本身。', '移除标签', true);
          if (!ok) return;
          const cnt = Store.removeTagEverywhere(tag);
          if (nav.kind === 'tags') nav = { kind: 'all' };
          renderAll(false);
          UI.toast('已从 ' + cnt + ' 个备忘录中移除标签');
        },
      },
    ], x, y);
  }

  /* ---------------- 设置对话框（对标 iOS 设置 > 备忘录） ---------------- */
  async function openSettingsModal() {
    if ($('.settings-sheet:not([inert])')) return;
    const s = Store.settings;
    const mkSel = (opts, cur) => {
      const sel = h('select');
      opts.forEach(([v, t]) => sel.appendChild(h('option', { value: v, text: t })));
      sel.value = String(cur);
      return sel;
    };

    const themeChoices = h('fieldset', { class: 'theme-choices' }, h('legend', { text: '外观模式' }));
    for (const [value, name] of [['light', '浅色'], ['dark', '深色'], ['system', '跟随系统']]) {
      const input = h('input', { type: 'radio', name: 'settings-theme', value });
      input.checked = value === (s.theme || 'system');
      input.onchange = () => applySettings(false);
      const sample = h('span', { class: 'theme-sample sample-' + value, 'aria-hidden': 'true' },
        h('span', { class: 'sample-sidebar' }), h('span', { class: 'sample-list' }), h('span', { class: 'sample-page' }));
      themeChoices.appendChild(h('label', { class: 'theme-choice' }, input, sample, h('span', { text: name })));
    }
    const sortSel = mkSel([['edited', '编辑日期'], ['created', '创建日期'], ['title', '标题']], s.sortBy);
    const startSel = mkSel([['h1', '标题'], ['h2', '小标题'], ['h3', '副标题'], ['div', '正文']], s.newNoteStart);
    const groupSel = h('input', { type: 'checkbox', role: 'switch', class: 'settings-switch', checked: !!s.groupByDate });
    const checkSortSel = h('input', { type: 'checkbox', role: 'switch', class: 'settings-switch', checked: !!s.autoSortChecklist });
    const paperSel = mkSel(PAPER_OPTIONS.map(p => [p.id, p.label]), s.defaultPaper || 'none');
    const mathSel = mkSel([['suggest', '显示填入建议 (Tab)'], ['insert', '输入 = 后自动插入'], ['off', '关闭']], s.mathMode || 'suggest');
    const traySel = mkSel([['true', '最小化到系统托盘'], ['false', '退出应用']], String(s.closeToTray !== false));
    const desktopSwitch = h('input', { type: 'checkbox', role: 'switch', name: 'desktopNoteEnabled', class: 'settings-switch', checked: s.desktopNoteEnabled === true });
    const hkSel = mkSel([
      ['ctrl+alt+n', 'Ctrl + Alt + N（默认）'],
      ['win+alt+n', 'Win + Alt + N'],
      ['ctrl+shift+space', 'Ctrl + Shift + Space'],
      ['alt+q', 'Alt + Q'],
      ['off', '关闭全局快捷键'],
    ], s.quickNoteHotkey || 'ctrl+alt+n');
    const lockTimeSel = mkSel([['0', '仅关闭软件时'], ['5', '闲置 5 分钟后'], ['15', '闲置 15 分钟后'], ['30', '闲置 30 分钟后']], String(s.autoLockMinutes || 0));

    const pwBtn = h('button', {
      class: 'pill-btn',
      text: Store.hasPassword() ? '更改密码…' : '设置密码…',
      onclick: async () => {
        if (!Store.hasPassword()) {
          await promptCreatePassword();
          pwBtn.textContent = Store.hasPassword() ? '更改密码…' : '设置密码…';
        } else {
          await openChangePasswordModal();
        }
      },
    });

    const pathLabel = h('div', {
      class: 'settings-detail settings-path',
      text: Store.dataPath || '本机目录',
    });
    const folderBtn = h('button', {
      class: 'pill-btn', text: '打开文件夹',
      onclick: () => Bridge.call('openDataFolder'),
    });
    const changeFolderBtn = h('button', {
      class: 'pill-btn', text: '更改位置…',
      onclick: async () => {
        changeFolderBtn.disabled = true;
        try {
          await Editor.finishTransfers();
          await Store.flushForUpdate();
          const r = await Bridge.call('changeDataFolder');
          if (r && r.changed && r.dataPath) {
            Store.setDataPath(r.dataPath);
            syncDesktopNote();
            pathLabel.textContent = r.dataPath;
            UI.toast('数据存储路径已迁移并生效');
          }
        } catch (e) {
          UI.toast('更改存储位置失败：' + e.message);
        } finally {
          changeFolderBtn.disabled = false;
        }
      },
    });

    const updateBtn = h('button', { class: 'pill-btn', type: 'button' });
    const updateStatus = h('div', { role: 'status', class: 'settings-detail' });
    let handingOff = false;
    const refreshUpdate = () => {
      updateBtn.disabled = softwareUpdate.busy || !Bridge.isWV2;
      updateBtn.textContent = softwareUpdate.downloaded ? '保存并重启更新' :
        softwareUpdate.version ? '下载 v' + softwareUpdate.version : '检查更新';
      updateStatus.textContent = Bridge.isWV2 ? softwareUpdate.status : '请在 Windows 桌面版中检查更新。';
      updateStatus.hidden = !updateStatus.textContent;
    };
    softwareUpdate.refresh = refreshUpdate;
    refreshUpdate();
    updateBtn.onclick = async () => {
      if (softwareUpdate.busy || !Bridge.isWV2) return;
      softwareUpdate.busy = true;
      const step = softwareUpdate.downloaded ? 'install' : softwareUpdate.version ? 'download' : 'check';
      const messages = { check: '正在检查 GitHub 上的最新版本…', download: '正在下载安装包并校验…', install: '正在保存笔记和设置…' };
      softwareUpdate.status = messages[step];
      refreshUpdate();
      let started = false;
      try {
        if (step === 'check') {
          const release = await Bridge.call('checkUpdate');
          softwareUpdate.version = release.available ? release.version : '';
          softwareUpdate.status = release.available ? '发现新版本 v' + release.version + '。' : '当前已是最新版本。';
        } else if (step === 'download') {
          await Bridge.call('downloadUpdate');
          softwareUpdate.downloaded = true;
          softwareUpdate.status = 'v' + softwareUpdate.version + ' 已就绪。重启后将继续使用当前笔记目录。';
        } else {
          handingOff = true;
          $('#app').inert = true;
          body.inert = true;
          applySettings(false);
          const savedSequence = quickNoteSequence;
          await Editor.finishTransfers();
          await Store.flushForUpdate();
          softwareUpdate.status = '已保存，正在启动更新…';
          refreshUpdate();
          const result = await Bridge.call('installUpdate', { quickNoteSequence: savedSequence });
          if (result && result.downloadRequired) {
            softwareUpdate.downloaded = false;
            softwareUpdate.status = '安装包已失效，请重新下载。';
          } else {
            started = true;
          }
        }
      } catch (e) {
        softwareUpdate.status = '更新未完成：' + e.message;
      } finally {
        if (handingOff) $('#app').inert = started;
        handingOff = started;
        body.inert = started;
        softwareUpdate.busy = started;
        if (softwareUpdate.refresh) softwareUpdate.refresh();
      }
    };

    function row(label, control) {
      if (control.matches('select, input')) {
        control.id = uid();
        return h('div', { class: 'settings-row' }, h('label', { for: control.id, text: label }), control);
      }
      return h('div', { class: 'settings-row' }, h('span', { text: label }), control);
    }
    function group(title, ...rows) {
      return h('section', { class: 'settings-group' }, h('h3', { text: title }), h('div', { class: 'settings-rows' }, rows));
    }
    const categories = [
      ['appearance', '外观', 'appearance', [themeChoices, group('笔记列表', row('排序方式', sortSel), row('按日期分组', groupSel))]],
      ['editor', '编辑', 'compose', [
        group('新建笔记', row('起始段落样式', startSel), row('信纸背景', paperSel)),
        group('编辑工具', row('已勾选项目移到底部', checkSortSel), row('数学计算结果', mathSel)),
      ]],
      ['quick', '快速备忘录', 'bolt', [
        group('窗口与快捷键', row('关闭窗口时', traySel), row('呼出快速备忘录', hkSel)),
        Bridge.isWV2 ? group('桌面便利贴', row('启用桌面便利贴', desktopSwitch),
          h('p', { class: 'settings-detail', text: '回到桌面即可直接编辑，打开其他窗口时自动收至屏幕边缘；支持多便签切换、颜色主题、悬浮置顶与自由缩放。' })) : null,
      ]],
      ['privacy', '隐私与存储', 'lock', [
        group('密码保护', row('备忘录与文件夹密码', pwBtn), row('自动上锁', lockTimeSel)),
        group('数据目录', pathLabel, h('div', { class: 'settings-actions' }, folderBtn, changeFolderBtn)),
      ]],
      ['updates', '软件更新', 'download', [group('Memo for Windows', row(Store.appVersion ? '当前版本 v' + Store.appVersion : '浏览器预览', updateBtn), updateStatus)]],
    ];
    const tabs = h('div', { class: 'settings-tabs', role: 'tablist', 'aria-label': '设置类别', 'aria-orientation': 'vertical' });
    const narrowSettings = window.matchMedia('(max-width: 600px)');
    const syncOrientation = () => tabs.setAttribute('aria-orientation', narrowSettings.matches ? 'horizontal' : 'vertical');
    syncOrientation();
    narrowSettings.addEventListener('change', syncOrientation);
    const content = h('div', { class: 'settings-content' });
    const body = h('div', { class: 'settings-layout' },
      h('div', { class: 'settings-aside' }, h('h1', { text: '设置' }), tabs), content);
    function showTab(index) {
      Array.from(tabs.children).forEach((tab, i) => {
        tab.setAttribute('aria-selected', String(i === index));
        tab.tabIndex = i === index ? 0 : -1;
        content.children[i].hidden = i !== index;
      });
      content.scrollTop = 0;
    }
    categories.forEach(([id, name, symbol, groups], index) => {
      const tabId = 'settings-tab-' + id, panelId = 'settings-panel-' + id;
      const tab = h('button', { id: tabId, type: 'button', role: 'tab', 'aria-controls': panelId, onclick: () => showTab(index) },
        h('span', { class: 'settings-symbol symbol-' + id, html: icon(symbol) }), h('span', { text: name }));
      tabs.appendChild(tab);
      content.appendChild(h('section', { id: panelId, role: 'tabpanel', 'aria-labelledby': tabId, class: 'settings-panel' }, h('h2', { text: name }), groups));
    });
    showTab(0);
    tabs.onkeydown = e => {
      const from = Array.from(tabs.children).indexOf(e.target);
      if (from < 0) return;
      const last = categories.length - 1;
      const next = { ArrowUp: (from + last) % categories.length, ArrowDown: (from + 1) % categories.length,
        ArrowLeft: (from + last) % categories.length, ArrowRight: (from + 1) % categories.length, Home: 0, End: last }[e.key];
      if (next == null) return;
      e.preventDefault();
      showTab(next);
      tabs.children[next].focus();
    };

    for (const ctrl of [sortSel, groupSel]) ctrl.addEventListener('change', () => applySettings(true));
    for (const ctrl of [startSel, checkSortSel, paperSel, mathSel, traySel, hkSel, lockTimeSel]) {
      ctrl.addEventListener('change', () => applySettings(false));
    }
    desktopSwitch.addEventListener('change', () => {
      if (Bridge.isWV2) syncDesktopNote(desktopSwitch.checked);
    });

    await UI.modal({
      cls: 'settings-sheet',
      ariaLabel: '备忘录设置',
      initialFocus: tabs.firstElementChild,
      body,
      canClose: () => !handingOff,
      buttons: [{ label: '完成', primary: true, value: true }],
    });
    narrowSettings.removeEventListener('change', syncOrientation);
    if (softwareUpdate.refresh === refreshUpdate) softwareUpdate.refresh = null;

    function applySettings(refreshList) {
      s.theme = $('input:checked', themeChoices).value;
      s.sortBy = sortSel.value;
      s.newNoteStart = startSel.value;
      s.groupByDate = groupSel.checked;
      s.autoSortChecklist = checkSortSel.checked;
      s.defaultPaper = paperSel.value;
      s.mathMode = mathSel.value;
      s.closeToTray = traySel.value === 'true';
      s.quickNoteHotkey = hkSel.value;
      s.autoLockMinutes = Number(lockTimeSel.value) || 0;
      Store.save();
      syncTraySettings();
      applyTheme();
      pushDesktopNote();
      if (refreshList) renderAll(false);
    }
  }

  async function openChangePasswordModal() {
    const oldInp = h('input', { class: 'modal-input', type: 'password', placeholder: '当前密码' });
    const new1 = h('input', { class: 'modal-input', type: 'password', placeholder: '新密码' });
    const new2 = h('input', { class: 'modal-input', type: 'password', placeholder: '验证新密码' });
    const hintInp = h('input', { class: 'modal-input', type: 'text', value: Store.getPasswordHint(), placeholder: '新密码提示（选填）' });
    const body = h('div', { class: 'form-grid' }, oldInp, new1, new2, hintInp);
    const res = await UI.modal({
      icon: 'key',
      title: '更改备忘录密码',
      body,
      buttons: [{ label: '取消', value: null }, { label: '更改密码', primary: true, value: () => ({ oldPw: oldInp.value, new1: new1.value, new2: new2.value, hint: hintInp.value.trim() }) }],
      validate: v => {
        if (!v.oldPw || !v.new1) return '请填写完整密码';
        if (v.new1 !== v.new2) return '两次输入的新密码不一致';
        return null;
      },
    });
    if (!res) return;
    try {
      await Store.changePassword(res.oldPw, res.new1, res.hint);
      UI.toast('密码已成功更新');
    } catch (e) {
      UI.toast('当前密码验证失败');
    }
  }

  /* ---------------- 事件绑定与全局快捷键 ---------------- */
  function bindToolbarEvents() {
    const toggleSb = () => {
      Store.settings.sidebarCollapsed = !Store.settings.sidebarCollapsed;
      $('#app').classList.toggle('sb-collapsed', Store.settings.sidebarCollapsed);
      Store.save();
    };
    $('#btn-sidebar').onclick = toggleSb;
    $('#btn-sidebar2').onclick = toggleSb;
    $('#btn-sidebar3').onclick = toggleSb;

    $$('#att-tabs button').forEach(b => {
      b.onclick = () => {
        attTab = b.getAttribute('data-tab');
        $$('#att-tabs button').forEach(x => {
          x.classList.toggle('active', x === b);
          x.setAttribute('aria-pressed', String(x === b));
        });
        renderAttachmentsBrowser();
      };
    });
    $('#att-search').addEventListener('input', (e) => {
      attQuery = e.target.value;
      renderAttachmentsBrowser();
    });
    $('#btn-new-folder').onclick = (e) => openNewFolderMenu(e.currentTarget);
    $('#btn-settings').onclick = () => openSettingsModal();

    $$('#view-seg button').forEach(b => {
      b.onclick = () => setViewMode(b.getAttribute('data-view'));
    });

    $('#btn-delete').onclick = () => deleteNotesWithConfirm(Array.from(selectedIds));
    $('#btn-list-more').onclick = (e) => openListOptionsMenu(e.currentTarget);

    const searchInp = $('#search');
    const clearBtn = $('#search-clear');
    searchInp.addEventListener('focus', () => renderSearchQuickTokens());
    searchInp.addEventListener('blur', () => setTimeout(renderSearchQuickTokens, 150));
    searchInp.addEventListener('input', () => {
      searchQuery = searchInp.value;
      clearBtn.hidden = !searchQuery;
      renderAll(true);
    });
    searchInp.addEventListener('keydown', (e) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Escape') {
        searchInp.value = ''; searchQuery = ''; searchQuickFilter = null; clearBtn.hidden = true;
        searchInp.blur();
        renderAll(true);
      } else if (e.key === 'ArrowDown' || e.key === 'Enter') {
        e.preventDefault();
        $('#notelist').focus();
      }
    });
    clearBtn.onclick = () => {
      searchInp.value = ''; searchQuery = ''; clearBtn.hidden = true;
      searchInp.focus();
      renderAll(true);
    };

    // 列表键盘上下键与多选全选
    const noteList = $('#notelist');
    noteList.addEventListener('scroll', () => updateResultWindow(), { passive: true });
    new ResizeObserver(() => updateResultWindow()).observe(noteList);
    noteList.addEventListener('keydown', (e) => {
      const list = getFilteredNotes();
      if (!list.length) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const cursorId = activeNoteId || (selectedIds.has(rangeEndId) ? rangeEndId : lastClickedId);
        const curIdx = list.findIndex(n => n.id === cursorId);
        const nextIdx = e.key === 'ArrowDown' ? Math.min(list.length - 1, curIdx + 1) : Math.max(0, curIdx - 1);
        const next = list[nextIdx];
        if (next) {
          const anchor = e.shiftKey ? list.findIndex(n => n.id === lastClickedId && selectedIds.has(n.id)) : -1;
          if (anchor >= 0) {
            selectedIds = new Set(list.slice(Math.min(anchor, nextIdx), Math.max(anchor, nextIdx) + 1).map(n => n.id));
          } else {
            if (activeNoteId !== next.id) cleanupEmptyActiveNote();
            selectedIds = new Set([next.id]);
            lastClickedId = next.id;
          }
          rangeEndId = next.id;
          activeNoteId = selectedIds.size === 1 ? next.id : null;
          renderNoteSelectionClasses();
          revealNoteRow(next);
          openEditorForSelection();
        }
      } else if (e.key === 'Delete') {
        e.preventDefault();
        deleteNotesWithConfirm(Array.from(selectedIds));
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        selectedIds = new Set(list.map(n => n.id));
        activeNoteId = list.length === 1 ? list[0].id : null;
        renderNoteSelectionClasses();
        openEditorForSelection();
      } else if (e.key === 'Enter' && activeNoteId) {
        e.preventDefault();
        if (Store.settings.viewMode === 'gallery') { galleryEditing = true; updateViewModeClasses(); }
        Editor.focusEnd();
      }
    });

    // 右侧编辑器工具栏
    $('#btn-back').onclick = () => {
      cleanupEmptyActiveNote();
      galleryEditing = false;
      updateViewModeClasses();
      renderAll(false);
    };
    $('#btn-compose').onclick = () => handleNewNote();
    $('#editor').addEventListener('memo-history-change', updateHistoryButtons);
    for (const command of ['undo', 'redo']) {
      const button = $('#btn-' + command);
      button.addEventListener('mousedown', e => e.preventDefault());
      button.onclick = () => Editor[command]();
    }
    const visibleAnchor = button => button.getClientRects().length ? button : $('#btn-more');
    $('#btn-format').onclick = (e) => Editor.openFormatPopover(visibleAnchor(e.currentTarget));
    $('#btn-checklist').onclick = () => Editor.toggleList('checklist');
    $('#btn-table').onclick = () => Editor.insertTable(2, 2);
    $('#btn-image').onclick = () => Editor.insertImagesFromPicker();
    $('#btn-attach').onclick = () => Editor.insertFilesFromPicker();
    $('#btn-sketch').onclick = () => Editor.openSketchModal(null);
    $('#btn-sticky').onclick = () => {
      const note = activeNoteId ? Store.getNote(activeNoteId) : null;
      if (!note || note.deletedAt || desktopBlockReason(note)) return;
      pinNoteToDesktop(isDesktopStickyNote(note) ? null : note, note.id);
    };
    $('#btn-lock').onclick = (e) => openLockMenu(visibleAnchor(e.currentTarget));
    $('#btn-share').onclick = (e) => openShareMenu(visibleAnchor(e.currentTarget));
    $('#btn-more').addEventListener('mousedown', e => {
      if (document.activeElement === $('#editor')) e.preventDefault();
    });
    $('#btn-more').onclick = (e) => openNoteMoreMenu(e.currentTarget);

    $('#note-date').onclick = () => {
      showCreatedDate = !showCreatedDate;
      const note = activeNoteId ? Store.getNote(activeNoteId) : null;
      updateDateHeader(note);
    };
    $('#btn-recover').onclick = () => {
      if (!activeNoteId) return;
      recoverToOriginal([activeNoteId]);
    };

    // 锁定界面表单解锁
    $('#lock-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const pw = $('#lock-pw').value;
      if (!pw) return;
      let ok;
      try { ok = await Store.unlockWithPassword(pw); }
      catch (err) { $('#lock-msg').textContent = err.message; return; }
      if (!ok) {
        $('#lock-msg').textContent = '密码不正确，请重试';
        $('#lock-pw').select();
        return;
      }
      $('#lock-pw').value = '';
      updateViewModeClasses();
      renderAll(true);
    });
    $('#lock-hint-btn').onclick = () => {
      $('#lock-msg').style.color = 'var(--text-2)';
      $('#lock-msg').textContent = '密码提示：' + (Store.getPasswordHint() || '未设置提示');
    };

    // 多选操作栏
    $('#multi-move').onclick = (e) => {
      const ids = Array.from(selectedIds);
      if (nav.kind === 'trash') {
        recoverToOriginal(ids);
      } else {
        UI.menuFor(e.currentTarget, moveSubmenuItems(ids));
      }
    };
    $('#multi-pin').onclick = () => {
      const ids = Array.from(selectedIds);
      const allPinned = ids.every(id => Store.getNote(id) && Store.getNote(id).pinned);
      ids.forEach(id => { const n = Store.getNote(id); if (n) n.pinned = !allPinned; });
      Store.save();
      renderAll(false);
    };
    $('#multi-delete').onclick = () => deleteNotesWithConfirm(Array.from(selectedIds));
  }

  function bindResizers() {
    const setupDrag = (resizer, onMove) => {
      resizer.addEventListener('mousedown', (e) => {
        e.preventDefault();
        resizer.classList.add('dragging');
        const move = (ev) => onMove(ev.clientX);
        const up = () => {
          resizer.classList.remove('dragging');
          window.removeEventListener('mousemove', move);
          window.removeEventListener('mouseup', up);
          Store.save();
        };
        window.addEventListener('mousemove', move);
        window.addEventListener('mouseup', up);
      });
    };
    setupDrag($('#rs-sidebar'), (x) => {
      const w = Math.max(170, Math.min(360, x));
      Store.settings.sidebarWidth = w;
      document.documentElement.style.setProperty('--sb-w', w + 'px');
    });
    setupDrag($('#rs-list'), (x) => {
      const sbW = Store.settings.sidebarCollapsed ? 0 : ($('#sidebar').offsetWidth + 1);
      const w = Math.max(230, Math.min(500, x - sbW));
      Store.settings.listWidth = w;
      document.documentElement.style.setProperty('--list-w', w + 'px');
    });
  }

  function bindGlobalShortcuts() {
    document.addEventListener('keydown', async (e) => {
      if ($('#modal-layer').firstChild) return; // 模态框打开时由模态框接管
      const mod = e.ctrlKey || e.metaKey;
      if (!mod) return;
      const k = e.key.toLowerCase();

      if (k === 'n' && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        handleNewNote();
      } else if (k === 's' && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        if (e.repeat) return;
        try {
          await Editor.finishTransfers();
          await Store.flushForUpdate();
          UI.toast('已保存');
        } catch (err) {
          UI.toast('保存失败：' + err.message);
        }
      } else if (k === 's' && e.altKey) {
        e.preventDefault();
        $('#btn-sidebar').click();
      } else if (k === '1' && !e.shiftKey) {
        e.preventDefault();
        setViewMode('list');
      } else if (k === '2' && !e.shiftKey) {
        e.preventDefault();
        setViewMode('gallery');
      } else if ((k === 'f' && e.altKey) || (k === 'f' && e.shiftKey)) {
        e.preventDefault();
        if (nav.kind !== 'all' || galleryEditing || searchQuickFilter) {
          searchQuickFilter = null;
          switchNav({ kind: 'all' });
        }
        $('#search').focus();
        $('#search').select();
      } else if (k === 'f' && !e.altKey && !e.shiftKey) {
        e.preventDefault();
        const inEditor = $('#editor').contains(document.activeElement) || document.activeElement === $('#editor');
        if (inEditor && activeNoteId) Editor.openFindBar(false);
        else { $('#search').focus(); $('#search').select(); }
      } else if (k === 'h' && !e.shiftKey && !e.altKey) {
        if (activeNoteId) { e.preventDefault(); Editor.openFindBar(true); }
      } else if (k === 'p' && !e.shiftKey && !e.altKey) {
        if (activeNoteId) { e.preventDefault(); Bridge.call('print'); }
      } else if (k === ',') {
        e.preventDefault();
        openSettingsModal();
      }
    });
  }

  return {
    boot,
    onEditorChange,
    openNoteById,
    onSessionLocked,
  };
})();

window.App = App;
document.addEventListener('DOMContentLoaded', () => App.boot());
