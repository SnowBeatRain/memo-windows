/* 备忘录 v2 · 主控制器（三栏导航、智能文件夹、画廊、密码锁、导入导出、设置） */
'use strict';

const App = (function () {
  // 当前筛选视图：
  // { kind: 'all' | 'folder' | 'smart' | 'trash' | 'tags', id?: string, tags?: string[] }
  let nav = { kind: 'all' };
  let selectedIds = new Set();
  let activeNoteId = null;
  let lastClickedId = null;
  let galleryEditing = false; // 画廊视图下是否正在打开某篇编辑
  let searchQuery = '';
  let searchQuickFilter = null; // 'pinned' | 'locked' | 'checklist' | 'attachment'
  let showCreatedDate = false;
  let dragPayload = null; // { type: 'notes'|'folder', ids?: string[], folderId?: string }
  let attTab = 'media';
  let attQuery = '';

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
    Editor.init();
    await Store.init();

    applyTheme();
    window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
      if (Store.settings.theme === 'system') applyTheme();
    });

    applyLayoutSettings();
    syncTraySettings();
    bindToolbarEvents();
    bindResizers();
    bindGlobalShortcuts();

    window.onHostEvent = (ev, payload) => {
      if (ev === 'beforeClose') {
        Store.flush();
      } else if (ev === 'quickNote') {
        handleIncomingQuickNote(payload || {});
      }
    };
    window.addEventListener('beforeunload', () => { Store.flush(); });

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
    $('#btn-format').innerHTML = icon('format');
    $('#btn-checklist').innerHTML = icon('checklist');
    $('#btn-table').innerHTML = icon('table');
    $('#btn-image').innerHTML = icon('image');
    $('#btn-attach').innerHTML = icon('paperclip');
    $('#btn-sketch').innerHTML = icon('sketch');
    $('#btn-lock').innerHTML = icon('lock');
    $('#btn-share').innerHTML = icon('share');
    $('#btn-more').innerHTML = icon('more');

    $('#btn-new-folder').innerHTML = icon('folderPlus') + '<span>新建文件夹</span>';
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

  function handleIncomingQuickNote(p) {
    const text = String(p.content || '').trim();
    if (!text && p.openInMain) {
      if (nav.kind === 'attachments' || nav.kind === 'trash') nav = { kind: 'all' };
      updateViewModeClasses();
      handleNewNote();
      return;
    }
    if (!text) return;
    const note = Store.createNote('notes', textToHtml(text));
    Store.flush();
    if (p.openInMain) {
      nav = { kind: 'all' };
      selectedIds = new Set([note.id]);
      activeNoteId = note.id;
      lastClickedId = note.id;
      if (Store.settings.viewMode === 'gallery') galleryEditing = true;
      updateViewModeClasses();
      renderAll(false);
    } else {
      renderAll(false);
      UI.toast('已保存快速备忘录');
    }
  }

  function updateViewModeClasses() {
    const vm = Store.settings.viewMode || 'list';
    const isAtt = nav.kind === 'attachments';
    $$('#view-seg button').forEach(b => b.classList.toggle('active', b.getAttribute('data-view') === vm));
    const app = $('#app');
    app.classList.toggle('att-mode', isAtt);
    $('#attpane').hidden = !isAtt;
    app.classList.toggle('gallery-grid', !isAtt && vm === 'gallery' && !galleryEditing);
    app.classList.toggle('gallery-open', !isAtt && vm === 'gallery' && galleryEditing);
    $('#btn-back').hidden = !(!isAtt && vm === 'gallery' && galleryEditing);
    $('#notelist').classList.toggle('gallery', vm === 'gallery');
  }

  /* ---------------- 侧边栏：文件夹、智能文件夹、最近删除、标签 ---------------- */
  function renderSidebar() {
    const tree = $('#folder-tree');
    tree.innerHTML = '';
    const notes = Store.data.notes;
    const activeNotes = notes.filter(n => !n.deletedAt);
    const trashCount = notes.filter(n => !!n.deletedAt).length;

    // 顶部区
    tree.appendChild(h('div', { class: 'sb-sec-title' }, '文件夹'));
    tree.appendChild(makeSidebarRow({
      active: nav.kind === 'all',
      iconName: 'tray',
      name: '所有备忘录',
      count: activeNotes.length,
      onclick: () => switchNav({ kind: 'all' }),
    }));

    // 默认「备忘录」与层级用户文件夹
    const defaultFolder = Store.getFolder('notes');
    if (defaultFolder) {
      tree.appendChild(makeFolderNode(defaultFolder, 0, activeNotes));
    }

    const attCount = Store.allAttachments().length;
    tree.appendChild(makeSidebarRow({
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
          if (Store.moveFolder(dragPayload.folderId, null)) renderSidebar();
        }
      },
    }, '我的文件夹');

    const topUserFolders = Store.data.folders.filter(f => !f.system && !f.parentId);
    if (topUserFolders.length) {
      tree.appendChild(rootSection);
      topUserFolders.forEach(f => renderFolderSubtree(tree, f, 0, activeNotes));
    }

    // 智能文件夹
    if (Store.data.smartFolders.length) {
      tree.appendChild(h('div', { class: 'sb-sec-title' }, '智能文件夹'));
      Store.data.smartFolders.forEach(sf => {
        const cnt = activeNotes.filter(n => Store.matchSmartFolder(n, sf)).length;
        tree.appendChild(makeSidebarRow({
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
    tree.appendChild(makeSidebarRow({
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
      tree.appendChild(h('div', { class: 'sb-sec-title' }, '标签'));
      const cloud = h('div', { class: 'tag-cloud' });
      const allActive = nav.kind === 'tags' && (!nav.tags || nav.tags.length === 0);
      cloud.appendChild(h('span', {
        class: 'tag-chip' + (allActive ? ' active' : ''),
        text: '所有标签',
        onclick: () => switchNav({ kind: 'tags', tags: [] }),
      }));
      tags.forEach(([tag, cnt]) => {
        const isSel = nav.kind === 'tags' && (nav.tags || []).includes(tag);
        const chip = h('span', {
          class: 'tag-chip' + (isSel ? ' active' : ''),
          text: '#' + tag,
          'data-tip': cnt + ' 个备忘录 · 右键管理标签',
          onclick: () => toggleTagFilter(tag),
          oncontextmenu: (e) => { e.preventDefault(); openTagContextMenu(tag, e.clientX, e.clientY); },
        });
        cloud.appendChild(chip);
      });
      tree.appendChild(cloud);
    }
  }

  function renderFolderSubtree(container, folder, depth, activeNotes) {
    container.appendChild(makeFolderNode(folder, depth, activeNotes));
    if (!folder.collapsed) {
      const children = Store.data.folders.filter(c => c.parentId === folder.id);
      children.forEach(ch => renderFolderSubtree(container, ch, depth + 1, activeNotes));
    }
  }

  function makeFolderNode(folder, depth, activeNotes) {
    const children = Store.data.folders.filter(c => c.parentId === folder.id);
    const descIds = new Set(Store.descendantFolderIds(folder.id));
    const cnt = activeNotes.filter(n => descIds.has(n.folderId)).length;
    return makeSidebarRow({
      active: nav.kind === 'folder' && nav.id === folder.id,
      depth,
      hasChildren: children.length > 0,
      collapsed: !!folder.collapsed,
      onToggleCollapse: () => { folder.collapsed = !folder.collapsed; Store.save(); renderSidebar(); },
      iconName: 'folder',
      name: folder.name,
      count: cnt,
      draggable: !folder.system,
      folderId: folder.id,
      onclick: () => switchNav({ kind: 'folder', id: folder.id }),
      ondropNote: (ids) => {
        Store.moveNotes(ids, folder.id);
        UI.toast('已移到“' + folder.name + '”');
        renderAll(false);
      },
      ondropFolder: !folder.system ? (srcFolderId) => {
        if (Store.moveFolder(srcFolderId, folder.id)) {
          folder.collapsed = false;
          renderSidebar();
        }
      } : null,
      onmore: !folder.system ? (btn) => openFolderMenu(folder, btn) : null,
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

    if (o.hasChildren != null) {
      const chev = h('span', {
        class: 'sb-chev' + (o.hasChildren ? '' : ' empty'),
        html: o.hasChildren ? icon(o.collapsed ? 'chevR' : 'chevD') : '',
        onclick: o.hasChildren ? (e) => { e.stopPropagation(); o.onToggleCollapse(); } : null,
      });
      row.appendChild(chev);
    }

    row.appendChild(h('span', { class: 'sb-ic', html: icon(o.iconName) }));
    row.appendChild(h('span', { class: 'sb-name', text: o.name }));
    row.appendChild(h('span', { class: 'sb-cnt' + (o.onmore ? ' has-more' : ''), text: String(o.count) }));
    if (o.onmore) {
      const moreBtn = h('button', {
        class: 'sb-more',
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
    nav = cur.length ? { kind: 'tags', tags: cur } : { kind: 'all' };
    galleryEditing = false;
    updateViewModeClasses();
    renderAll(true);
  }

  /* ---------------- 笔记过滤、排序与列表/画廊渲染 ---------------- */
  function getFilteredNotes() {
    const q = searchQuery.trim().toLowerCase();
    let list = Store.data.notes.filter(n => {
      if (nav.kind === 'trash') return !!n.deletedAt;
      if (n.deletedAt) return false;
      // 全局搜索时允许跨文件夹匹配（如果在特定文件夹中则按当前范围）
      if (nav.kind === 'folder') {
        const ids = new Set(Store.descendantFolderIds(nav.id));
        if (!ids.has(n.folderId)) return false;
      } else if (nav.kind === 'smart') {
        const sf = Store.getSmartFolder(nav.id);
        if (!sf || !Store.matchSmartFolder(n, sf)) return false;
      } else if (nav.kind === 'tags') {
        if (n.locked) return false;
        const tags = nav.tags || [];
        if (!tags.length) return n.tags && n.tags.length > 0;
        if (!tags.every(t => (n.tags || []).includes(t))) return false;
      }
      return true;
    });

    if (searchQuickFilter) {
      list = list.filter(n => {
        if (searchQuickFilter === 'pinned') return !!n.pinned;
        if (searchQuickFilter === 'locked') return !!n.locked;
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
    $('#list-title').textContent = getNavTitle();
    $('#list-count').textContent = list.length + ' 个备忘录';

    // 搜索快捷筛选条
    renderSearchQuickTokens();

    box.innerHTML = '';
    if (!list.length) {
      box.appendChild(h('div', { style: { padding: '44px 16px', textAlign: 'center', color: 'var(--text-3)', fontSize: '13px' }, text: searchQuery || searchQuickFilter ? '无匹配结果' : '没有备忘录' }));
      return list;
    }

    const pinned = nav.kind === 'trash' ? [] : list.filter(n => n.pinned);
    const others = nav.kind === 'trash' ? list : list.filter(n => !n.pinned);
    const { sortBy } = getActiveSort();
    const useDateGroups = Store.settings.groupByDate && sortBy !== 'title' && nav.kind !== 'trash';
    const isGallery = (Store.settings.viewMode === 'gallery');

    const renderGroup = (title, groupIcon, items) => {
      if (!items.length) return;
      if (title) {
        box.appendChild(h('div', { class: 'nl-group' }, groupIcon ? h('span', { html: icon(groupIcon) }) : null, title));
      }
      if (isGallery) {
        const grid = h('div', { class: 'gal-grid' });
        items.forEach(n => grid.appendChild(makeGalleryCard(n, list)));
        box.appendChild(grid);
      } else {
        const wrap = h('div');
        items.forEach(n => wrap.appendChild(makeNoteRow(n, list)));
        box.appendChild(wrap);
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

    return list;
  }

  function renderSearchQuickTokens() {
    let bar = $('#search-tokens');
    const show = document.activeElement === $('#search') || !!searchQuickFilter || !!searchQuery;
    if (!show) { if (bar) bar.remove(); return; }
    if (!bar) {
      bar = h('div', { id: 'search-tokens', class: 'search-tokens' });
      $('.search-wrap').after(bar);
    }
    bar.innerHTML = '';
    [
      { id: 'pinned', label: '置顶', ic: 'pin' },
      { id: 'locked', label: '已锁定', ic: 'lock' },
      { id: 'checklist', label: '清单', ic: 'checklist' },
      { id: 'attachment', label: '附件与表格', ic: 'image' },
    ].forEach(tok => {
      bar.appendChild(h('button', {
        class: 's-tok' + (searchQuickFilter === tok.id ? ' active' : ''),
        html: icon(tok.ic) + '<span>' + tok.label + '</span>',
        onmousedown: (e) => {
          e.preventDefault();
          searchQuickFilter = searchQuickFilter === tok.id ? null : tok.id;
          renderAll(true);
        },
      }));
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
    });
    elItem.addEventListener('dragend', () => { dragPayload = null; });
  }

  function restDaysText(deletedAt) {
    const left = Math.max(1, Math.ceil((30 * 86400000 - (Date.now() - deletedAt)) / 86400000));
    return '剩余 ' + left + ' 天';
  }

  /* ---------------- 选择逻辑与右侧状态切换 ---------------- */
  function onNoteItemClick(e, note, visibleList) {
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
    if (prev && !prev.deletedAt && Store.isNoteEmpty(prev)) {
      Store.purgeNotes([prev.id]);
      selectedIds.delete(prev.id);
      activeNoteId = null;
    }
  }

  async function openEditorForSelection() {
    const scroll = $('#note-scroll');
    const lockSc = $('#lockscreen');
    const emptySc = $('#emptystate');
    const multiSc = $('#multistate');
    Editor.closeFindBar();

    const count = selectedIds.size;
    updateToolbarDisabledState();

    if (count === 0) {
      scroll.hidden = true; lockSc.hidden = true; multiSc.hidden = true; emptySc.hidden = false;
      $('#empty-text').textContent = Store.data.notes.filter(n => !n.deletedAt).length === 0 ? '点击上方编辑按钮新建第一条备忘录' : '未选择备忘录';
      return;
    }

    if (count > 1) {
      scroll.hidden = true; lockSc.hidden = true; emptySc.hidden = true; multiSc.hidden = false;
      $('#multi-text').textContent = '已选择 ' + count + ' 个备忘录';
      $('#multi-move').textContent = nav.kind === 'trash' ? '恢复所选' : '移到…';
      $('#multi-pin').hidden = nav.kind === 'trash';
      return;
    }

    const note = Store.getNote(Array.from(selectedIds)[0]);
    if (!note) { selectedIds.clear(); return openEditorForSelection(); }
    activeNoteId = note.id;

    // 已锁定且当前会话未解锁 -> 显示密码解锁界面
    if (note.locked && !Store.isUnlockedSession()) {
      scroll.hidden = true; emptySc.hidden = true; multiSc.hidden = true; lockSc.hidden = false;
      $('#lock-note-title').textContent = note.title || '新备忘录';
      $('#lock-pw').value = '';
      $('#lock-msg').textContent = '';
      $('#lock-hint-btn').hidden = !Store.getPasswordHint();
      return;
    }

    lockSc.hidden = true; emptySc.hidden = true; multiSc.hidden = true; scroll.hidden = false;
    const isTrash = !!note.deletedAt;
    $('#trash-banner').hidden = !isTrash;
    updateDateHeader(note);

    const html = await Store.getNoteHtml(note);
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

  function updateToolbarDisabledState() {
    const single = selectedIds.size === 1 ? Store.getNote(Array.from(selectedIds)[0]) : null;
    const inTrash = nav.kind === 'trash' || !!(single && single.deletedAt);
    const lockedScreen = !!(single && single.locked && !Store.isUnlockedSession());
    const canEdit = !!(single && !inTrash && !lockedScreen);

    $('#btn-compose').disabled = nav.kind === 'trash';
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

    if (single && single.locked) {
      $('#btn-lock').innerHTML = icon(Store.isUnlockedSession() ? 'unlock' : 'lock');
      $('#btn-lock').classList.add('accent');
    } else {
      $('#btn-lock').innerHTML = icon('lock');
      $('#btn-lock').classList.remove('accent');
    }
  }

  function renderAll(autoSelectFirst) {
    renderSidebar();
    if (nav.kind === 'attachments') {
      $('#editor').innerHTML = '';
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
    openEditorForSelection();
  }

  /* ---------------- 编辑器实时回调（局部刷新避免重绘闪烁） ---------------- */
  async function onEditorChange(note, html) {
    const oldTags = (note.tags || []).join(',');
    const oldAttLen = (note.attachments || []).length;
    await Store.updateNoteHtml(note, html, true);
    updateDateHeader(note);

    // 局部更新当前列表项文字与排序位置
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
    const newTags = (note.tags || []).join(',');
    if (oldTags !== newTags || oldAttLen !== (note.attachments || []).length) renderSidebar();
  }

  /* ---------------- 新建、删除、移动、链接打开 ---------------- */
  function handleNewNote() {
    if (nav.kind === 'trash') nav = { kind: 'all' };
    // 如果当前正打开着一篇空白备忘录，直接聚焦即可
    if (activeNoteId) {
      const cur = Store.getNote(activeNoteId);
      if (cur && Store.isNoteEmpty(cur)) {
        if (Store.settings.viewMode === 'gallery') { galleryEditing = true; updateViewModeClasses(); }
        Editor.focusEnd();
        return;
      }
    }
    searchQuery = '';
    searchQuickFilter = null;
    $('#search').value = '';
    $('#search-clear').hidden = true;

    let targetFolder = 'notes';
    if (nav.kind === 'folder') targetFolder = nav.id;
    let initHtml = null;
    if (nav.kind === 'tags' && nav.tags && nav.tags.length) {
      const tag = Store.settings.newNoteStart || 'h1';
      initHtml = '<' + tag + '><br></' + tag + '><div>' + nav.tags.map(t => '#' + esc(t)).join(' ') + '</div>';
    }
    const note = Store.createNote(targetFolder, initHtml);
    selectedIds = new Set([note.id]);
    activeNoteId = note.id;
    lastClickedId = note.id;
    if (Store.settings.viewMode === 'gallery') {
      galleryEditing = true;
      updateViewModeClasses();
    }
    renderAll(false);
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
    $('#search').value = '';
    $('#search-clear').hidden = true;
    selectedIds = new Set([n.id]);
    activeNoteId = n.id;
    lastClickedId = n.id;
    if (Store.settings.viewMode === 'gallery') galleryEditing = true;
    updateViewModeClasses();
    renderAll(false);
  }

  /* ---------------- 右键菜单与工具栏菜单 ---------------- */
  function moveSubmenuItems(ids) {
    return Store.data.folders.map(f => ({
      icon: 'folder',
      label: f.name,
      checked: ids.length === 1 && Store.getNote(ids[0]) && Store.getNote(ids[0]).folderId === f.id,
      action: () => {
        Store.moveNotes(ids, f.id);
        UI.toast('已移到“' + f.name + '”');
        renderAll(true);
      },
    }));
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
        { label: '恢复到“备忘录”', icon: 'recover', action: () => { Store.recoverNotes(ids, 'notes'); renderAll(true); UI.toast('已恢复'); } },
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
      message: '锁定后的备忘录采用 AES-256 加密保存。列表仅显示标题，请务必牢记密码。',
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
    const ok = await Store.unlockWithPassword(res);
    if (!ok) { UI.toast('密码不正确'); return false; }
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
        items.push({ label: '立即关闭所有锁定备忘录', icon: 'lock', action: () => { Store.lockSessionNow(); renderAll(false); UI.toast('已全部重新上锁'); } });
        items.push({ label: '移除此备忘录的锁', icon: 'unlock', action: () => toggleNoteLock(note) });
      }
    }
    if (Store.hasPassword() && Store.isUnlockedSession() && !note.locked) {
      items.push({ sep: true });
      items.push({ label: '立即关闭所有锁定备忘录', icon: 'lock', action: () => { Store.lockSessionNow(); renderAll(false); UI.toast('已全部重新上锁'); } });
    }
    UI.menuFor(btn, items, { alignRight: true });
  }

  function onSessionLocked() {
    renderAll(false);
    UI.toast('闲置超时，加密备忘录已自动上锁');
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
      if (q && !(String(a.name || '').toLowerCase().includes(q) || String(a.noteTitle || '').toLowerCase().includes(q) || String(a.url || '').toLowerCase().includes(q))) return false;
      return true;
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
    const items = await Bridge.call('importAppleNotes', { mode: mode || 'files' });
    if (!items || !items.length) return;
    const targetFolder = nav.kind === 'folder' ? nav.id : 'notes';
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
    if (note.deletedAt) {
      UI.menuFor(btn, [
        { label: '恢复此备忘录', icon: 'recover', action: () => { Store.recoverNotes([note.id], 'notes'); renderAll(true); UI.toast('已恢复'); } },
        { label: '永久删除…', icon: 'trash', danger: true, action: () => deleteNotesWithConfirm([note.id]) },
      ], { alignRight: true });
      return;
    }
    const lockedOut = note.locked && !Store.isUnlockedSession();
    UI.menuFor(btn, [
      { label: note.pinned ? '取消置顶' : '置顶备忘录', icon: note.pinned ? 'pinOff' : 'pin', action: () => { note.pinned = !note.pinned; Store.save(); renderAll(false); } },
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
    UI.menuFor(btn, [
      { label: '新建子文件夹…', icon: 'folderPlus', action: () => createFolderPrompt(folder.id) },
      {
        label: '重命名文件夹…', icon: 'rename', action: async () => {
          const name = await UI.prompt('重命名文件夹', '', folder.name, '存储');
          if (name) { folder.name = name; Store.save(); renderAll(false); }
        },
      },
      folder.parentId ? { label: '移至顶层文件夹', icon: 'move', action: () => { Store.moveFolder(folder.id, null); renderSidebar(); } } : null,
      { sep: true },
      {
        label: '删除文件夹…', icon: 'trash', danger: true, action: async () => {
          const ok = await UI.confirm('删除“' + folder.name + '”？', '文件夹中的备忘录将被移入“最近删除”（30 天内可恢复）。', '删除', true);
          if (!ok) return;
          Store.deleteFolder(folder.id);
          if (nav.kind === 'folder' && nav.id === folder.id) nav = { kind: 'all' };
          renderAll(true);
        },
      },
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

  async function openSmartFolderDialog(existing) {
    const nameInp = h('input', { class: 'modal-input', type: 'text', value: existing ? existing.name : '', placeholder: '智能文件夹名称（如：待办清单、近期灵感）' });
    const modeSel = h('select', { class: 'modal-input' },
      h('option', { value: 'all', text: '包含满足所有筛选条件的备忘录' }),
      h('option', { value: 'any', text: '包含满足任一筛选条件的备忘录' })
    );
    modeSel.value = existing ? existing.mode : 'all';

    const rulesBox = h('div', { class: 'form-grid' });
    const rules = (existing && existing.rules && existing.rules.length)
      ? JSON.parse(JSON.stringify(existing.rules))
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
    UI.menu([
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
    const s = Store.settings;
    const mkSel = (opts, cur) => {
      const sel = h('select');
      opts.forEach(([v, t]) => sel.appendChild(h('option', { value: v, text: t })));
      sel.value = String(cur);
      return sel;
    };

    const themeSel = mkSel([['system', '跟随系统'], ['light', '浅色'], ['dark', '深色']], s.theme);
    const sortSel = mkSel([['edited', '编辑日期'], ['created', '创建日期'], ['title', '标题']], s.sortBy);
    const startSel = mkSel([['h1', '标题'], ['h2', '小标题'], ['h3', '副标题'], ['div', '正文']], s.newNoteStart);
    const groupSel = mkSel([['true', '开启（按日期分组）'], ['false', '关闭']], String(!!s.groupByDate));
    const checkSortSel = mkSel([['true', '自动移到底部'], ['false', '手动']], String(!!s.autoSortChecklist));
    const paperSel = mkSel(PAPER_OPTIONS.map(p => [p.id, p.label]), s.defaultPaper || 'none');
    const mathSel = mkSel([['suggest', '显示填入建议 (Tab)'], ['insert', '输入 = 后自动插入'], ['off', '关闭']], s.mathMode || 'suggest');
    const traySel = mkSel([['true', '最小化到系统托盘（推荐）'], ['false', '直接退出程序']], String(s.closeToTray !== false));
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
      text: Store.hasPassword() ? '更改备忘录密码…' : '设置备忘录密码…',
      onclick: async () => {
        if (!Store.hasPassword()) {
          await promptCreatePassword();
          pwBtn.textContent = Store.hasPassword() ? '更改备忘录密码…' : '设置备忘录密码…';
        } else {
          await openChangePasswordModal();
        }
      },
    });

    const pathLabel = h('div', {
      style: { fontSize: '11.5px', color: 'var(--text-3)', wordBreak: 'break-all', marginTop: '-4px' },
      text: '当前数据路径：' + (Store.dataPath || '本机目录'),
    });
    const folderBtn = h('button', {
      class: 'pill-btn', text: '打开文件夹',
      onclick: () => Bridge.call('openDataFolder'),
    });
    const changeFolderBtn = h('button', {
      class: 'pill-btn', text: '更改位置…',
      onclick: async () => {
        await Store.flush();
        const r = await Bridge.call('changeDataFolder');
        if (r && r.changed && r.dataPath) {
          Store.setDataPath(r.dataPath);
          pathLabel.textContent = '当前数据路径：' + r.dataPath;
          UI.toast('数据存储路径已迁移并生效');
        }
      },
    });

    const body = h('div', { class: 'form-grid' },
      h('div', { class: 'form-sec' }, '外观与查看'),
      h('div', { class: 'form-row' }, h('label', { text: '外观主题' }), themeSel),
      h('div', { class: 'form-row' }, h('label', { text: '默认排序方式' }), sortSel),
      h('div', { class: 'form-row' }, h('label', { text: '按日期分组显示' }), groupSel),

      h('div', { class: 'form-sec' }, '编写与智能辅助'),
      h('div', { class: 'form-row' }, h('label', { text: '新备忘录开始样式' }), startSel),
      h('div', { class: 'form-row' }, h('label', { text: '排序已勾选的清单项' }), checkSortSel),
      h('div', { class: 'form-row' }, h('label', { text: '默认横线与网格' }), paperSel),
      h('div', { class: 'form-row' }, h('label', { text: '数学备忘录结果' }), mathSel),

      h('div', { class: 'form-sec' }, '快速备忘录与系统托盘'),
      h('div', { class: 'form-row' }, h('label', { text: '点击窗口关闭按钮时' }), traySel),
      h('div', { class: 'form-row' }, h('label', { text: '呼出快速备忘录快捷键' }), hkSel),

      h('div', { class: 'form-sec' }, '隐私锁定与本地存储'),
      h('div', { class: 'form-row' }, h('label', { text: '备忘录密码 (AES-256)' }), pwBtn),
      h('div', { class: 'form-row' }, h('label', { text: '自动重新上锁' }), lockTimeSel),
      h('div', { class: 'form-row' }, h('label', { text: '数据存储目录' }), h('div', { style: { display: 'flex', gap: '6px' } }, folderBtn, changeFolderBtn)),
      pathLabel,
      h('div', { style: { fontSize: '11.5px', color: 'var(--text-3)', textAlign: 'right', marginTop: '2px' }, text: '当前版本：v' + Store.appVersion })
    );

    const saved = await UI.modal({
      wide: true,
      title: '备忘录设置',
      body,
      buttons: [{ label: '取消', value: false }, { label: '存储', primary: true, value: true }],
    });
    if (!saved) return;

    s.theme = themeSel.value;
    s.sortBy = sortSel.value;
    s.newNoteStart = startSel.value;
    s.groupByDate = groupSel.value === 'true';
    s.autoSortChecklist = checkSortSel.value === 'true';
    s.defaultPaper = paperSel.value;
    s.mathMode = mathSel.value;
    s.closeToTray = traySel.value === 'true';
    s.quickNoteHotkey = hkSel.value;
    s.autoLockMinutes = Number(lockTimeSel.value) || 0;
    Store.save();
    syncTraySettings();
    applyTheme();
    renderAll(false);
    UI.toast('设置已保存');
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
        $$('#att-tabs button').forEach(x => x.classList.toggle('active', x === b));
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
    $('#notelist').addEventListener('keydown', (e) => {
      const list = getFilteredNotes();
      if (!list.length) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const curIdx = activeNoteId ? list.findIndex(n => n.id === activeNoteId) : -1;
        const nextIdx = e.key === 'ArrowDown' ? Math.min(list.length - 1, curIdx + 1) : Math.max(0, curIdx - 1);
        const next = list[nextIdx];
        if (next) {
          cleanupEmptyActiveNote();
          selectedIds = new Set([next.id]);
          activeNoteId = next.id;
          lastClickedId = next.id;
          renderNoteSelectionClasses();
          const row = $('#notelist [data-id="' + next.id + '"]');
          if (row) row.scrollIntoView({ block: 'nearest' });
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
    $('#btn-format').onclick = (e) => Editor.openFormatPopover(e.currentTarget);
    $('#btn-checklist').onclick = () => Editor.toggleList('checklist');
    $('#btn-table').onclick = () => Editor.insertTable(2, 2);
    $('#btn-image').onclick = () => Editor.insertImagesFromPicker();
    $('#btn-attach').onclick = () => Editor.insertFilesFromPicker();
    $('#btn-sketch').onclick = () => Editor.openSketchModal(null);
    $('#btn-lock').onclick = (e) => openLockMenu(e.currentTarget);
    $('#btn-share').onclick = (e) => openShareMenu(e.currentTarget);
    $('#btn-more').onclick = (e) => openNoteMoreMenu(e.currentTarget);

    $('#note-date').onclick = () => {
      showCreatedDate = !showCreatedDate;
      const note = activeNoteId ? Store.getNote(activeNoteId) : null;
      updateDateHeader(note);
    };
    $('#btn-recover').onclick = () => {
      if (!activeNoteId) return;
      Store.recoverNotes([activeNoteId], 'notes');
      UI.toast('已恢复到“备忘录”');
      renderAll(true);
    };

    // 锁定界面表单解锁
    $('#lock-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const pw = $('#lock-pw').value;
      if (!pw) return;
      const ok = await Store.unlockWithPassword(pw);
      if (!ok) {
        $('#lock-msg').textContent = '密码不正确，请重试';
        $('#lock-pw').select();
        return;
      }
      $('#lock-pw').value = '';
      renderAll(false);
    });
    $('#lock-hint-btn').onclick = () => {
      $('#lock-msg').style.color = 'var(--text-2)';
      $('#lock-msg').textContent = '密码提示：' + (Store.getPasswordHint() || '未设置提示');
    };

    // 多选操作栏
    $('#multi-move').onclick = (e) => {
      const ids = Array.from(selectedIds);
      if (nav.kind === 'trash') {
        Store.recoverNotes(ids, 'notes');
        UI.toast('已恢复 ' + ids.length + ' 个备忘录');
        renderAll(true);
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
    document.addEventListener('keydown', (e) => {
      if ($('#modal-layer').firstChild) return; // 模态框打开时由模态框接管
      const mod = e.ctrlKey || e.metaKey;
      if (!mod) return;
      const k = e.key.toLowerCase();

      if (k === 'n' && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        handleNewNote();
      } else if (k === 's' && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        Store.flush();
        UI.toast('已保存');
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
