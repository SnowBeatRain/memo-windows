/* 备忘录 v2 · 富文本编辑器（基于 RichCore / EditorFind / EditorSketch） */
'use strict';

const Editor = (function () {
  let el, scrollEl, tableBar, mathGhost;
  let currentNote = null;
  let readOnly = false;
  let suppressInput = false;
  let lastHighlightColor = 'orange';
  let activeTableCell = null;
  let selectedImg = null;
  let imgFloatBar = null;
  let pendingMath = null; // { result, range }
  let linkTriggerInfo = null;
  let finder = null;
  const pendingTransfers = new Set();
  const histories = new Map();
  let history = null;
  let inputGroup = null;
  let lastInput = null;
  let lastChildCount = 0;
  let pendingEmitTimer = 0;
  let pendingEmitGroup = null;
  let scrollRaf = 0;
  let selRaf = 0;

  const HL_COLORS = [
    { id: 'purple', name: '烟熏紫' },
    { id: 'pink',   name: '赤陶粉' },
    { id: 'orange', name: '暖沙黄' },
    { id: 'mint',   name: '鼠尾草绿' },
    { id: 'blue',   name: '雾霾蓝' },
  ];

  const ASSIGN_LINE_RE = /^\s*([\p{L}_][\p{L}\p{N}_]*)\s*=\s*([^=]+?)\s*$/u;

  function init() {
    el = $('#editor');
    scrollEl = $('#note-scroll');
    tableBar = $('#table-bar');
    mathGhost = $('#math-ghost');

    document.execCommand('defaultParagraphSeparator', false, 'div');

    el.addEventListener('beforeinput', onBeforeInput);
    el.addEventListener('compositionstart', () => { lastInput = null; });
    el.addEventListener('compositionend', () => { lastInput = null; });
    el.addEventListener('input', onInput);
    el.addEventListener('keydown', onKeyDown);
    el.addEventListener('mousedown', onMouseDown);
    el.addEventListener('click', onClick);
    el.addEventListener('dblclick', onDblClick);
    el.addEventListener('paste', trackTransfer);
    document.addEventListener('dragenter', handleFileDrag);
    document.addEventListener('dragover', handleFileDrag);
    document.addEventListener('drop', handleFileDrag);
    document.addEventListener('dragleave', e => {
      if (!scrollEl.contains(e.relatedTarget)) scrollEl.classList.remove('file-drop-target');
    });
    document.addEventListener('dragend', () => scrollEl.classList.remove('file-drop-target'));
    el.addEventListener('blur', flushPendingChange);
    el.addEventListener('contextmenu', onContextMenu);

    document.addEventListener('selectionchange', onSelectionChange);
    scrollEl.addEventListener('scroll', () => {
      hideMathGhost();
      if ((!activeTableCell && !selectedImg) || scrollRaf) return;
      scrollRaf = requestAnimationFrame(() => {
        scrollRaf = 0;
        if (activeTableCell) updateTableBarPos();
        if (selectedImg) updateImgFloatBarPos();
      });
    }, { passive: true });
    window.addEventListener('resize', () => {
      if (selectedImg) updateImgFloatBarPos();
    });
    document.addEventListener('mousedown', (e) => {
      if (!selectedImg) return;
      if (el.contains(e.target)) return;
      if (imgFloatBar && imgFloatBar.contains(e.target)) return;
      if (e.target.closest && e.target.closest('.menu')) return;
      clearSelectedImg();
    }, true);
    $('#editor-tail').addEventListener('mousedown', (e) => {
      if (readOnly || !currentNote) return;
      e.preventDefault();
      focusEnd();
    });

    mathGhost.addEventListener('mousedown', (e) => {
      e.preventDefault();
      acceptMathSuggestion();
    });

    buildTableBar();
    finder = EditorFind.create({
      getEl: () => el,
      hasNote: () => !!currentNote,
      isReadOnly: () => readOnly,
      setSuppressInput: (v) => { suppressInput = v; },
      expandAllSections: () => collapseAllSections(false),
      emitChange: () => emitChange(),
    });
    finder.init();
  }

  /* ---------------- 加载与非克隆序列化 ---------------- */
  function load(note, html, isReadOnly) {
    flushPendingChange();
    recalcMathDebounced.cancel();
    if (finder) finder.clear();
    hideMathGhost();
    clearSelectedImg();
    $$('audio, video', el).forEach(m => { try { m.pause(); } catch (e) { } });
    currentNote = note;
    readOnly = !!isReadOnly;
    el.contentEditable = readOnly ? 'false' : 'true';
    suppressInput = true;
    const tag = (Store.settings && Store.settings.newNoteStart) || 'h1';
    el.innerHTML = (html && html.trim()) ? html : ('<' + tag + '><br></' + tag + '>');
    refreshStructure();
    suppressInput = false;
    updatePaper(note ? note.paper : 'none');
    scrollEl.scrollTop = 0;
    activeTableCell = null;
    tableBar.hidden = true;
    lastInput = inputGroup = null;
    history = null;
    if (note && !readOnly) {
      const initialHtml = getCleanHtml();
      history = histories.get(note);
      if (!history || history.entries[history.index].html !== initialHtml) {
        history = { entries: [{ html: initialHtml, selection: null }], index: 0 };
      }
      histories.delete(note);
      histories.set(note, history);
      if (histories.size > 12) histories.delete(histories.keys().next().value);
    }
    notifyHistory();
  }

  function syncExternalHtml(note, html) {
    if (!note || !currentNote || currentNote.id !== note.id || readOnly) return;
    if (pendingEmitTimer) {
      clearTimeout(pendingEmitTimer);
      pendingEmitTimer = 0;
      pendingEmitGroup = null;
    }
    const clean = (html && html.trim()) ? html : '<div><br></div>';
    if (getCleanHtml() === clean) return;
    const prevScroll = scrollEl.scrollTop;
    suppressInput = true;
    el.innerHTML = clean;
    refreshStructure();
    suppressInput = false;
    scrollEl.scrollTop = prevScroll;
    if (history && clean !== history.entries[history.index].html) {
      history.entries.splice(history.index + 1);
      history.entries.push({ html: clean, selection: null });
      history.index++;
      notifyHistory();
    }
  }

  function updatePaper(paper) {
    scrollEl.className = 'note-scroll' + (paper && paper !== 'none' ? ' bg-' + paper : '');
  }

  function getCleanHtml() {
    return RichCore.getCleanHtml(el);
  }

  function notifyHistory() {
    el.dispatchEvent(new Event('memo-history-change'));
  }

  function clearHistory() {
    histories.clear();
    history = lastInput = inputGroup = null;
    notifyHistory();
  }

  function canUndo(noteId) {
    return !!history && (noteId == null || currentNote.id === noteId) && history.index > 0;
  }

  function canRedo(noteId) {
    return !!history && (noteId == null || currentNote.id === noteId) && history.index < history.entries.length - 1;
  }

  function sameSelection(a, b) {
    if (!a || !b) return a === b;
    const eqPt = (p, q) => p.offset === q.offset && p.path.length === q.path.length && p.path.every((v, i) => v === q.path[i]);
    return eqPt(a.anchor, b.anchor) && eqPt(a.focus, b.focus);
  }

  function rememberSelection() {
    const selection = history && RichCore.currentSelection(el);
    if (selection) history.entries[history.index].selection = selection;
    return selection;
  }

  function applyHistory(index) {
    const entry = history.entries[index];
    if (finder) finder.close();
    hideMathGhost();
    clearSelectedImg();
    activeTableCell = linkTriggerInfo = null;
    tableBar.hidden = true;
    history.index = index;
    lastInput = inputGroup = null;
    el.innerHTML = entry.html;
    refreshStructure();
    el.focus();
    if (entry.selection) {
      window.getSelection().setBaseAndExtent(
        ...RichCore.restorePoint(el, entry.selection.anchor),
        ...RichCore.restorePoint(el, entry.selection.focus)
      );
    } else {
      RichCore.setCaretEnd(el.lastElementChild || el);
    }
    if (window.App && App.onEditorChange) App.onEditorChange(currentNote, entry.html);
    notifyHistory();
  }

  function undo() { flushPendingChange(); if (canUndo()) applyHistory(history.index - 1); }
  function redo() { flushPendingChange(); if (canRedo()) applyHistory(history.index + 1); }

  function onBeforeInput(e) {
    if (e.inputType === 'historyUndo' || e.inputType === 'historyRedo') {
      if (e.cancelable) {
        e.preventDefault();
        if (e.inputType === 'historyUndo') undo(); else redo();
      }
      return;
    }
    if (!history) return;
    const type = e.inputType;
    const grouped = type === 'insertText' || type === 'insertCompositionText' || type === 'deleteContentBackward' || type === 'deleteContentForward';
    if (pendingEmitTimer && grouped && pendingEmitGroup && pendingEmitGroup.type === type) {
      inputGroup = { type, merge: true };
      return;
    }
    const selection = rememberSelection();
    inputGroup = grouped ? {
      type,
      merge: lastInput && lastInput.type === type && (type === 'insertCompositionText' ||
        (Date.now() - lastInput.time < 900 && sameSelection(selection, lastInput.selection))),
    } : null;
  }

  function flushPendingChange() {
    if (!pendingEmitTimer) return;
    clearTimeout(pendingEmitTimer);
    pendingEmitTimer = 0;
    const grp = pendingEmitGroup;
    pendingEmitGroup = null;
    emitChange(grp);
  }

  function scheduleEmitChange(group) {
    if (suppressInput || readOnly || !currentNote) return;
    if (!pendingEmitGroup) pendingEmitGroup = group || null;
    clearTimeout(pendingEmitTimer);
    pendingEmitTimer = setTimeout(() => {
      pendingEmitTimer = 0;
      const grp = pendingEmitGroup;
      pendingEmitGroup = null;
      emitChange(grp);
    }, 120);
  }

  function emitChange(group) {
    if (pendingEmitTimer) {
      clearTimeout(pendingEmitTimer);
      pendingEmitTimer = 0;
      pendingEmitGroup = null;
    }
    if (suppressInput || readOnly || !currentNote) return;
    const html = getCleanHtml();
    if (history && html !== history.entries[history.index].html) {
      const selection = RichCore.currentSelection(el);
      const entry = { html, selection };
      history.entries.splice(history.index + 1);
      if (group && group.merge && history.index > 0) history.entries[history.index] = entry;
      else {
        history.entries.push(entry);
        history.index++;
      }
      let size = 0;
      for (let i = history.index; i >= 0; i--) {
        size += history.entries[i].html.length;
        if (i < history.index - 1 && (size > 2 * 1024 * 1024 || history.index - i >= 60)) {
          history.entries.splice(0, i + 1);
          history.index -= i + 1;
          break;
        }
      }
      lastInput = group ? { type: group.type, time: Date.now(), selection } : null;
      notifyHistory();
    }
    if (window.App && App.onEditorChange) App.onEditorChange(currentNote, html);
  }

  function focusEnd() {
    el.focus();
    const last = el.lastElementChild;
    if (!last || last.tagName === 'TABLE' || last.tagName === 'HR' || last.classList.contains('sec-hidden')) {
      const d = h('div', null, h('br'));
      el.appendChild(d);
      RichCore.setCaret(d, 0);
    } else {
      RichCore.setCaretEnd(last);
    }
  }

  function topBlockOf(node) { return RichCore.topBlockOf(el, node, false); }
  function closestInEditor(node, selector) { return RichCore.closestInRoot(el, node, selector); }

  /* ---------------- 章节折叠与卡片水合 ---------------- */
  function headingLevel(node) {
    if (!node || !node.tagName) return 0;
    const m = node.tagName.match(/^H([1-3])$/);
    return m ? Number(m[1]) : 0;
  }

  function refreshStructure() {
    RichCore.mergeAdjacentLists(el);
    $$('.sec-fold-gutter', el).forEach(g => {
      if (!headingLevel(g.parentElement)) g.remove();
    });
    for (const child of Array.from(el.children)) {
      if (!headingLevel(child)) continue;
      let btn = child.querySelector(':scope > .sec-fold-gutter');
      const collapsed = child.getAttribute('data-collapsed') === 'true';
      const wantedIcon = collapsed ? 'chevR' : 'chevD';
      if (!btn) {
        btn = h('span', { class: 'sec-fold-gutter', contenteditable: 'false', 'data-tip': collapsed ? '展开章节' : '折叠章节' });
        child.insertBefore(btn, child.firstChild);
      }
      if (btn.dataset.icon !== wantedIcon) {
        btn.dataset.icon = wantedIcon;
        btn.innerHTML = icon(wantedIcon);
        btn.setAttribute('data-tip', collapsed ? '展开章节' : '折叠章节');
      }
    }
    hydrateRichCards();
    applyCollapsedVisibility();
    lastChildCount = el.childElementCount;
  }

  function isSafePdfUrl(url) {
    return /^(?:https:\/\/media\.memo\/|data:application\/pdf;base64,)/i.test(url || '');
  }

  function hydrateRichCards() {
    $$('img', el).forEach(img => {
      if (typeof MediaViewer !== 'undefined') MediaViewer.attachImageFallback(img);
    });
    $$('.att-card', el).forEach(card => {
      if (card.firstElementChild) return;
      card.contentEditable = 'false';
      const fn = card.getAttribute('data-file') || '';
      const rawUrl = card.getAttribute('data-url') || '';
      const url = rawUrl || (fn && Bridge.isWV2 ? 'https://media.memo/' + fn : '');
      const name = card.getAttribute('data-name') || fn || '附件';
      const size = Number(card.getAttribute('data-size')) || 0;
      const ext = (card.getAttribute('data-ext') || (name.includes('.') ? name.split('.').pop() : 'file')).toLowerCase();
      const info = typeof MediaViewer !== 'undefined'
        ? MediaViewer.classifyExt(ext)
        : { category: ext === 'pdf' ? 'pdf' : 'file', label: ext === 'pdf' ? 'PDF 文稿' : (ext.toUpperCase() + ' 文件'), badgeClass: ext === 'pdf' ? 'is-pdf' : '', previewable: ext === 'pdf' };
      const isPdf = info.category === 'pdf';
      const isAudio = info.category === 'audio';
      const expanded = card.getAttribute('data-expanded') === 'true';
      const canSafeUrl = typeof MediaViewer !== 'undefined' ? MediaViewer.isSafeMediaUrl(url) : isSafePdfUrl(url);
      const openQuickLook = () => {
        if (typeof MediaViewer !== 'undefined') {
          MediaViewer.openAttachment({ url, fileName: fn, name, ext, size });
        } else if (fn) {
          Bridge.call('openMediaFile', { fileName: fn, name });
        }
      };

      const actions = h('div', { class: 'att-actions' });
      if (info.previewable && canSafeUrl && typeof MediaViewer !== 'undefined') {
        actions.appendChild(h('button', {
          class: 'pill-btn',
          text: '预览',
          'data-tip': '应用内快速预览',
          onclick: (e) => { e.stopPropagation(); openQuickLook(); },
        }));
      }
      if ((isPdf && isSafePdfUrl(url)) || (isAudio && canSafeUrl)) {
        actions.appendChild(h('button', {
          class: 'pill-btn',
          text: expanded ? '收起' : (isAudio ? '播放' : '内嵌'),
          'data-tip': expanded ? '收起内嵌预览' : (isAudio ? '在卡片内播放音频' : '在正文中展开 PDF'),
          onclick: (e) => {
            e.stopPropagation();
            card.setAttribute('data-expanded', expanded ? 'false' : 'true');
            card.innerHTML = '';
            hydrateRichCards();
            emitChange();
          },
        }));
      }
      actions.appendChild(h('button', {
        class: 'pill-btn', text: '打开', 'data-tip': '用系统默认程序打开',
        onclick: (e) => {
          e.stopPropagation();
          if (typeof MediaViewer !== 'undefined') MediaViewer.openMediaFile(fn, name, url);
          else if (fn) Bridge.call('openMediaFile', { fileName: fn, name }).catch(err => UI.toast('打开附件失败：' + err.message));
          else if (url) Bridge.call('openExternal', { url });
        },
      }));
      if (fn || url) {
        actions.appendChild(h('button', {
          class: 'tb-btn small', html: icon('download'), 'data-tip': '另存为…',
          onclick: (e) => {
            e.stopPropagation();
            if (typeof MediaViewer !== 'undefined') MediaViewer.saveMediaAs({ fileName: fn, name, url });
          },
        }));
      }
      if (Bridge.isWV2 && fn) {
        actions.appendChild(h('button', {
          class: 'tb-btn small', html: icon('folder'), 'data-tip': '在文件夹中显示',
          onclick: (e) => {
            e.stopPropagation();
            if (typeof MediaViewer !== 'undefined') MediaViewer.revealMediaFile(fn, name);
            else Bridge.call('revealMediaFile', { fileName: fn, name }).catch(err => UI.toast('定位附件失败：' + err.message));
          },
        }));
      }
      if (!readOnly) {
        actions.appendChild(h('button', {
          class: 'tb-btn small', html: icon('trash'), 'data-tip': '移除附件',
          onclick: async (e) => {
            e.stopPropagation();
            const owner = currentNote;
            const ok = await UI.confirm('移除附件？', '“' + name + '”将从这篇备忘录中移除。', '移除', true);
            if (!ok || readOnly || owner !== currentNote || !card.isConnected) return;
            card.remove();
            emitChange();
          },
        }));
      }

      const head = h('div', {
        class: 'att-card-head',
        onclick: (e) => {
          if (e.target.closest('button')) return;
          e.stopPropagation();
          openQuickLook();
        },
      },
        h('div', { class: 'att-badge ' + info.badgeClass, text: (ext || 'FILE').slice(0, 4) }),
        h('div', { class: 'att-info' },
          h('div', { class: 'att-name', text: name }),
          h('div', { class: 'att-sub', text: info.label + (size ? ' · ' + fmtBytes(size) : '') })
        ),
        actions
      );
      card.appendChild(head);

      if (isPdf && expanded && isSafePdfUrl(url)) {
        card.appendChild(h('div', { class: 'att-pdf-wrap' },
          h('iframe', { class: 'pdf-frame', src: url })
        ));
      } else if (isAudio && expanded && canSafeUrl) {
        card.appendChild(h('div', { class: 'att-audio-wrap' },
          h('audio', { controls: 'controls', preload: 'metadata', src: url })
        ));
      }
    });

    $$('.link-card', el).forEach(lc => {
      if (lc.firstElementChild) return;
      lc.contentEditable = 'false';
      const url = lc.getAttribute('data-url') || '';
      const title = lc.getAttribute('data-title') || url;
      const desc = lc.getAttribute('data-desc') || '';
      let host = lc.getAttribute('data-host') || '';
      if (!host) { try { host = new URL(url).hostname; } catch (e) { host = url; } }

      const btns = h('div', { class: 'lc-btns' });
      if (!readOnly) {
        btns.appendChild(h('button', {
          class: 'pill-btn', text: '纯文本', 'data-tip': '转为普通文本链接',
          onclick: (e) => {
            e.stopPropagation();
            const d = h('div', null, h('a', { href: url, text: title }));
            lc.replaceWith(d);
            emitChange();
          },
        }));
        btns.appendChild(h('button', {
          class: 'tb-btn small', html: icon('trash'), 'data-tip': '删除卡片',
          onclick: async (e) => {
            e.stopPropagation();
            const owner = currentNote;
            const ok = await UI.confirm('删除网页卡片？', '“' + title + '”卡片将从这篇备忘录中删除。', '删除', true);
            if (!ok || readOnly || owner !== currentNote || !lc.isConnected) return;
            lc.remove();
            emitChange();
          },
        }));
      }

      lc.append(
        h('div', { class: 'lc-icon', html: icon('globe') }),
        h('div', { class: 'lc-body' },
          h('div', { class: 'lc-title', text: title }),
          desc ? h('div', { class: 'lc-desc', text: desc }) : null,
          h('div', { class: 'lc-host', text: host })
        ),
        btns
      );
      lc.onclick = () => { if (url) Bridge.call('openExternal', { url }); };
    });
  }

  function applyCollapsedVisibility() {
    let hideUntilLevel = 0;
    for (const child of Array.from(el.children)) {
      const lv = headingLevel(child);
      if (hideUntilLevel > 0) {
        if (lv > 0 && lv <= hideUntilLevel) {
          hideUntilLevel = 0;
        } else {
          child.classList.add('sec-hidden');
          continue;
        }
      }
      child.classList.remove('sec-hidden');
      if (lv > 0 && child.getAttribute('data-collapsed') === 'true') {
        hideUntilLevel = lv;
      }
    }
  }

  function toggleHeadingCollapse(hd) {
    const next = hd.getAttribute('data-collapsed') !== 'true';
    if (next) hd.setAttribute('data-collapsed', 'true');
    else hd.removeAttribute('data-collapsed');
    refreshStructure();
    emitChange();
  }

  function collapseAllSections(collapse) {
    for (const hd of Array.from(el.children)) {
      if (!headingLevel(hd)) continue;
      if (collapse) hd.setAttribute('data-collapsed', 'true');
      else hd.removeAttribute('data-collapsed');
    }
    refreshStructure();
    emitChange();
  }

  /* ---------------- 输入、快捷键与 Markdown 自动转换 ---------------- */
  function onInput(e) {
    if (suppressInput || readOnly) return;
    if (e.inputType === 'historyUndo' || e.inputType === 'historyRedo') {
      if (history) applyHistory(Math.max(0, Math.min(history.entries.length - 1,
        history.index + (e.inputType === 'historyUndo' ? -1 : 1))));
      return;
    }
    if (!el.firstChild) {
      el.innerHTML = '<div><br></div>';
      RichCore.setCaret(el.firstChild, 0);
    }
    if (selectedImg && !el.contains(selectedImg)) clearSelectedImg();
    const plainTyping = e.inputType === 'insertText' || e.inputType === 'deleteContentBackward' || e.inputType === 'insertCompositionText';
    if (!plainTyping || el.childElementCount !== lastChildCount) {
      refreshStructure();
    }
    recalcMathDebounced();
    checkMathAtCaret();
    checkNoteLinkTrigger();
    const grp = inputGroup && inputGroup.type === e.inputType ? inputGroup : null;
    inputGroup = null;
    if (plainTyping) scheduleEmitChange(grp);
    else emitChange(grp);
  }

  const richHooks = {
    refresh: () => refreshStructure(),
    emit: () => emitChange(),
    wrapBareText: false,
  };

  function onKeyDown(e) {
    if (selectedImg) {
      if (e.key === ' ' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        openImageLightbox(selectedImg);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'c') {
        const sel = window.getSelection();
        if (!sel || sel.isCollapsed) {
          e.preventDefault();
          if (typeof MediaViewer !== 'undefined') MediaViewer.copyImageToClipboard(selectedImg);
          return;
        }
      }
      if (!readOnly && (e.key === 'Delete' || e.key === 'Backspace') && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const sel = window.getSelection();
        if (!sel || sel.isCollapsed) {
          e.preventDefault();
          const img = selectedImg;
          clearSelectedImg();
          img.remove();
          emitChange();
          return;
        }
      }
    }
    if (readOnly) return;
    if (e.isComposing) return;
    if ((e.ctrlKey || e.metaKey) && !e.altKey) {
      const key = e.key.toLowerCase();
      if (key === 'z' || (key === 'y' && !e.shiftKey)) {
        e.preventDefault();
        e.stopPropagation();
        if (key === 'y' || e.shiftKey) redo(); else undo();
        return;
      }
    }

    if (pendingMath && !mathGhost.hidden && (e.key === 'Tab' || e.key === 'Enter')) {
      e.preventDefault();
      acceptMathSuggestion();
      return;
    }

    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.shiftKey) {
      const k = e.key.toUpperCase();
      if (k === 'T') { e.preventDefault(); setBlockStyle('h1'); return; }
      if (k === 'H') { e.preventDefault(); setBlockStyle('h2'); return; }
      if (k === 'J') { e.preventDefault(); setBlockStyle('h3'); return; }
      if (k === 'B') { e.preventDefault(); setBlockStyle('div'); return; }
      if (k === 'M') { e.preventDefault(); setBlockStyle('mono'); return; }
      if (k === 'L') { e.preventDefault(); toggleList('checklist'); return; }
      if (k === '7' || e.code === 'Digit7') { e.preventDefault(); toggleList('bullet'); return; }
      if (k === '8' || e.code === 'Digit8') { e.preventDefault(); toggleList('dash'); return; }
      if (k === '9' || e.code === 'Digit9') { e.preventDefault(); toggleList('ol'); return; }
      if (k === 'S' || k === 'X') { e.preventDefault(); toggleInline('strikeThrough'); return; }
      if (k === 'E') { e.preventDefault(); toggleHighlight(lastHighlightColor); return; }
    }
    if (mod && !e.shiftKey && !e.altKey) {
      if (e.key === "'") { e.preventDefault(); setBlockStyle('blockquote'); return; }
      if (e.key === ']') { e.preventDefault(); indent(false); return; }
      if (e.key === '[') { e.preventDefault(); indent(true); return; }
      if (e.key.toLowerCase() === 'k') { e.preventDefault(); openAddLinkDialog(); return; }
    }
    if (mod && e.altKey && e.key.toLowerCase() === 't') {
      e.preventDefault(); insertTable(2, 2); return;
    }

    if (selectedImg && (e.key === 'Backspace' || e.key === 'Delete')) {
      e.preventDefault();
      const next = selectedImg.nextSibling || selectedImg.parentElement;
      selectedImg.remove();
      clearSelectedImg();
      if (next && el.contains(next)) RichCore.setCaret(next, 0);
      emitChange();
      return;
    }

    if (e.key === 'Tab') {
      const sel = window.getSelection();
      const td = sel.anchorNode && closestInEditor(sel.anchorNode, 'td,th');
      if (td) { e.preventDefault(); moveTableCell(td, e.shiftKey ? -1 : 1); return; }
      const li = sel.anchorNode && closestInEditor(sel.anchorNode, 'li');
      if (li) { e.preventDefault(); indent(e.shiftKey); return; }
      e.preventDefault();
      document.execCommand('insertText', false, '    ');
      return;
    }

    if (e.key === ' ') {
      if (RichCore.tryAutoMarkdownPrefix(el, richHooks)) { e.preventDefault(); return; }
      RichCore.tryAutoUrlBeforeCaret(el);
    }

    if (e.key === 'Enter' && !e.shiftKey) {
      RichCore.tryAutoUrlBeforeCaret(el);
      if (RichCore.tryAutoHrOrFence(el, richHooks)) { e.preventDefault(); return; }
      const sel = window.getSelection();
      if (sel.rangeCount && sel.isCollapsed) {
        const li = closestInEditor(sel.anchorNode, 'ul.checklist > li');
        if (li) {
          e.preventDefault();
          RichCore.handleChecklistEnter(li, sel.getRangeAt(0), richHooks);
          return;
        }
        const hd = closestInEditor(sel.anchorNode, 'h1, h2, h3');
        if (hd && hd.parentElement === el) {
          const r = sel.getRangeAt(0);
          const tailRange = r.cloneRange();
          tailRange.selectNodeContents(hd);
          tailRange.setStart(r.endContainer, r.endOffset);
          if (tailRange.toString().trim() === '') {
            e.preventDefault();
            if (hd.getAttribute('data-collapsed') === 'true') hd.removeAttribute('data-collapsed');
            const div = h('div', null, h('br'));
            hd.after(div);
            refreshStructure();
            RichCore.setCaret(div, 0);
            emitChange();
            return;
          }
        }
      }
    }

    if (e.key === 'Backspace') {
      const sel = window.getSelection();
      if (sel.rangeCount && sel.isCollapsed) {
        const r = sel.getRangeAt(0);
        const blk = topBlockOf(r.startContainer);
        if (blk && (headingLevel(blk) > 0 || blk.tagName === 'BLOCKQUOTE' || blk.classList.contains('mono'))) {
          const pre = r.cloneRange();
          pre.selectNodeContents(blk);
          pre.setEnd(r.startContainer, r.startOffset);
          if (pre.toString().replace(/\u200b/g, '') === '') {
            e.preventDefault();
            RichCore.convertBlockTag(el, blk, 'div', richHooks);
            return;
          }
        }
      }
    }
  }

  /* ---------------- 数学备忘录（单遍 O(L) 增量变量求值，无全 DOM 克隆） ---------------- */
  function blockTextWithoutMathRes(node) {
    let out = '';
    (function walk(n) {
      for (let c = n.firstChild; c; c = c.nextSibling) {
        if (c.nodeType === 3) { out += c.nodeValue; continue; }
        if (c.nodeType !== 1) continue;
        if (c.classList.contains('sec-fold-gutter') || c.classList.contains('math-res')) continue;
        if (c.tagName === 'BR') { out += '\n'; continue; }
        walk(c);
      }
    })(node);
    return out.replace(/\u00a0/g, ' ').replace(/\u200b/g, '');
  }

  function updateVarsFromLine(line, vars) {
    const m = line.match(ASSIGN_LINE_RE);
    if (!m) return;
    try {
      const r = MathEval.evaluate(m[2], vars);
      vars[m[1]] = r.value;
    } catch (e) { }
  }

  function evalLineWithVars(line, vars) {
    const m = line.match(/^(.*?)=\s*$/);
    if (!m) return null;
    let exprStr = m[1];
    const cut = Math.max(exprStr.lastIndexOf(':'), exprStr.lastIndexOf('：'));
    if (cut >= 0) exprStr = exprStr.slice(cut + 1);
    if (!exprStr.trim()) return null;
    try {
      const r = MathEval.evaluate(exprStr, vars);
      if (!r.hasOp) return null;
      return MathEval.format(r.value);
    } catch (e) { return null; }
  }

  function collectVarsBeforeBlock(targetBlock) {
    const vars = {};
    for (const child of el.children) {
      if (child === targetBlock) break;
      const lines = blockTextWithoutMathRes(child).split('\n');
      for (const l of lines) {
        const trimmed = l.trim();
        if (trimmed) updateVarsFromLine(trimmed, vars);
      }
    }
    return vars;
  }

  function recalcExistingMath() {
    if (!el || !el.querySelector('span.math-res')) return;
    const vars = {};
    let changed = false;
    for (const child of el.children) {
      const sp = child.querySelector && child.querySelector('span.math-res');
      if (sp) {
        let exprPart = '';
        (function walk(n) {
          for (let c = n.firstChild; c; c = c.nextSibling) {
            if (c === sp) return true;
            if (c.nodeType === 3) exprPart += c.nodeValue;
            else if (c.nodeType === 1 && !c.classList.contains('sec-fold-gutter') && walk(c)) return true;
          }
          return false;
        })(child);
        const res = evalLineWithVars(exprPart.replace(/\u00a0/g, ' ').replace(/\u200b/g, '').trim(), vars);
        if (res != null && sp.textContent.trim() !== res) {
          sp.textContent = ' ' + res;
          changed = true;
        }
      }
      const lines = blockTextWithoutMathRes(child).split('\n');
      for (const l of lines) {
        const trimmed = l.trim();
        if (trimmed) updateVarsFromLine(trimmed, vars);
      }
    }
    if (changed) emitChange();
  }

  const recalcMathDebounced = debounce(recalcExistingMath, 140);

  function checkMathAtCaret() {
    hideMathGhost();
    const mode = (Store.settings && Store.settings.mathMode) || 'suggest';
    if (mode === 'off') return;
    const sel = window.getSelection();
    if (!sel.rangeCount || !sel.isCollapsed) return;
    const r = sel.getRangeAt(0);
    // O(1) fast-path prune: skip Range cloning & string scans when caret does not follow '='.
    if (r.startContainer.nodeType === 3 && r.startOffset > 0) {
      const nv = r.startContainer.nodeValue;
      let i = r.startOffset - 1;
      while (i >= 0 && (nv[i] === ' ' || nv[i] === '\u00a0' || nv[i] === '\u200b')) i--;
      if (i >= 0 && nv[i] !== '=') return;
    }
    const blk = topBlockOf(r.startContainer);
    if (!blk || blk.classList.contains('mono') || blk.querySelector('span.math-res')) return;

    const pre = r.cloneRange();
    pre.selectNodeContents(blk);
    pre.setEnd(r.startContainer, r.startOffset);
    const lineText = pre.toString().replace(/\u200b/g, '').replace(/\u00a0/g, ' ');
    if (!/=\s*$/.test(lineText)) return;

    const post = r.cloneRange();
    post.selectNodeContents(blk);
    post.setStart(r.endContainer, r.endOffset);
    if (post.toString().trim() !== '') return;

    const vars = collectVarsBeforeBlock(blk);
    const res = evalLineWithVars(lineText, vars);
    if (res == null) return;

    pendingMath = { result: res, range: r.cloneRange() };
    if (mode === 'insert') {
      acceptMathSuggestion();
      return;
    }
    const rect = r.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) return;
    mathGhost.innerHTML = esc(res) + '<small>Tab 填入</small>';
    mathGhost.hidden = false;
    mathGhost.style.left = Math.min(window.innerWidth - 150, rect.right + 6) + 'px';
    mathGhost.style.top = Math.max(46, rect.top - 3) + 'px';
  }

  function acceptMathSuggestion() {
    if (!pendingMath) return;
    const { result, range } = pendingMath;
    hideMathGhost();
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    const sp = h('span', { class: 'math-res', contenteditable: 'false', text: ' ' + result });
    const space = document.createTextNode('\u00a0');
    range.insertNode(space);
    range.insertNode(sp);
    RichCore.setCaretAfter(space);
    emitChange();
  }

  function hideMathGhost() {
    pendingMath = null;
    if (mathGhost) mathGhost.hidden = true;
  }

  /* ---------------- >> 备忘录与章节快速链接 ---------------- */
  function checkNoteLinkTrigger() {
    const sel = window.getSelection();
    if (!sel.rangeCount || !sel.isCollapsed) return;
    const node = sel.anchorNode;
    if (!node || node.nodeType !== 3 || closestInEditor(node, 'a')) {
      if (linkTriggerInfo) { UI.closeMenus(); linkTriggerInfo = null; }
      return;
    }
    if (node.nodeValue.indexOf('>>') < 0) {
      if (linkTriggerInfo) { UI.closeMenus(); linkTriggerInfo = null; }
      return;
    }
    const before = node.nodeValue.slice(0, sel.anchorOffset);
    const m = before.match(/>>([^\s<>]{0,30})$/);
    if (!m) {
      if (linkTriggerInfo) { UI.closeMenus(); linkTriggerInfo = null; }
      return;
    }
    const query = m[1].toLowerCase();
    const startOffset = sel.anchorOffset - m[0].length;
    linkTriggerInfo = { node, startOffset, endOffset: sel.anchorOffset };

    const items = [];
    const headings = getHeadingsInCurrentNote();
    const matchedHeads = headings.filter(hd => !query || hd.text.toLowerCase().includes(query)).slice(0, 5);
    if (matchedHeads.length) {
      items.push({ header: '链接到本篇章节' });
      matchedHeads.forEach(hd => {
        items.push({
          icon: 'hash',
          label: hd.text,
          action: () => insertLinkFromTrigger(h('a', { class: 'sec-link', href: '#sec:' + encodeURIComponent(hd.text), 'data-sec': hd.text, text: '§ ' + hd.text })),
        });
      });
    }
    const notes = Store.data.notes
      .filter(n => !n.deletedAt && (!currentNote || n.id !== currentNote.id) && (!query || n.title.toLowerCase().includes(query)))
      .sort((a, b) => b.modified - a.modified)
      .slice(0, 8);
    if (notes.length) {
      if (items.length) items.push({ sep: true });
      items.push({ header: '链接到备忘录' });
      notes.forEach(n => {
        items.push({
          icon: 'note',
          label: n.title || '新备忘录',
          action: () => insertLinkFromTrigger(h('a', { class: 'note-link', href: '#note:' + n.id, 'data-note-id': n.id, text: n.title || '新备忘录' })),
        });
      });
    }
    if (!items.length) {
      items.push({ label: '无匹配备忘录或章节', disabled: true });
    }
    const r = sel.getRangeAt(0).getBoundingClientRect();
    UI.menu(items, r.left, r.bottom + 6, { cls: 'link-suggest', onClose: () => { linkTriggerInfo = null; } });
  }

  function insertLinkFromTrigger(linkEl) {
    if (!linkEl || !linkTriggerInfo) return;
    const { node, startOffset, endOffset } = linkTriggerInfo;
    linkTriggerInfo = null;
    if (!el.contains(node)) return;
    const r = document.createRange();
    r.setStart(node, startOffset);
    r.setEnd(node, Math.min(node.nodeValue.length, endOffset));
    r.deleteContents();
    const space = document.createTextNode(' ');
    r.insertNode(space);
    r.insertNode(linkEl);
    RichCore.setCaretAfter(space);
    emitChange();
  }

  function getHeadingsInCurrentNote() {
    const out = [];
    for (const hd of Array.from(el.children)) {
      const lv = headingLevel(hd);
      if (!lv) continue;
      const txt = domToText(hd).trim();
      if (txt) out.push({ el: hd, text: txt, level: lv });
    }
    return out;
  }

  function scrollToSection(secText) {
    const hd = getHeadingsInCurrentNote().find(x => x.text === secText);
    if (!hd) { UI.toast('未找到章节“' + secText + '”'); return; }
    let prev = hd.el.previousElementSibling;
    while (prev) {
      if (headingLevel(prev) > 0 && prev.getAttribute('data-collapsed') === 'true') {
        prev.removeAttribute('data-collapsed');
      }
      prev = prev.previousElementSibling;
    }
    if (hd.el.getAttribute('data-collapsed') === 'true') hd.el.removeAttribute('data-collapsed');
    refreshStructure();
    hd.el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  /* ---------------- 点击交互 ---------------- */
  function onMouseDown(e) {
    const foldBtn = e.target.closest('.sec-fold-gutter');
    if (foldBtn && el.contains(foldBtn)) {
      e.preventDefault();
      e.stopPropagation();
      toggleHeadingCollapse(foldBtn.parentElement);
      return;
    }
    const chkLi = !readOnly && closestInEditor(e.target, 'ul.checklist > li');
    if (chkLi) {
      const rect = chkLi.getBoundingClientRect();
      if (e.clientX - rect.left <= 26) {
        e.preventDefault();
        RichCore.toggleChecklistItem(chkLi, !!(Store.settings && Store.settings.autoSortChecklist));
        emitChange();
        return;
      }
    }
    if (e.target.tagName === 'IMG' && el.contains(e.target)) selectImg(e.target);
    else clearSelectedImg();
  }

  function onClick(e) {
    const a = closestInEditor(e.target, 'a');
    if (a) {
      e.preventDefault();
      const noteId = a.getAttribute('data-note-id') || ((a.getAttribute('href') || '').startsWith('#note:') ? a.getAttribute('href').slice(6) : '');
      const sec = a.getAttribute('data-sec') || ((a.getAttribute('href') || '').startsWith('#sec:') ? decodeURIComponent(a.getAttribute('href').slice(5)) : '');
      const href = a.getAttribute('href') || '';
      if (noteId && window.App) App.openNoteById(noteId);
      else if (sec) scrollToSection(sec);
      else if (/^(https?:|mailto:)/i.test(href)) Bridge.call('openExternal', { url: href });
    }
  }

  function onDblClick(e) {
    if (e.target && e.target.tagName === 'IMG' && el.contains(e.target)) {
      e.preventDefault();
      openImageLightbox(e.target);
    }
  }

  function openImageLightbox(targetImg) {
    if (typeof MediaViewer === 'undefined' || !targetImg) return;
    if (imgFloatBar) imgFloatBar.hidden = true;
    const imgs = $$('img', el);
    const items = imgs.map(img => {
      const fn = img.getAttribute('data-file') || '';
      const isSketch = img.hasAttribute('data-sketch') || fn.startsWith('sketch_');
      return {
        url: img.getAttribute('src') || img.src,
        fileName: fn,
        name: img.getAttribute('alt') || (isSketch ? '手绘涂鸦' : fn) || '图片',
        isSketch,
        imgEl: img,
      };
    });
    const idx = Math.max(0, imgs.indexOf(targetImg));
    MediaViewer.openImage(items, idx, {
      onEditSketch: !readOnly ? (it) => { if (it && it.imgEl) openSketchModal(it.imgEl); } : null,
    });
  }

  function ensureImgFloatBar() {
    if (imgFloatBar) return imgFloatBar;
    imgFloatBar = h('div', { class: 'img-float-bar', hidden: true });
    imgFloatBar.addEventListener('mousedown', e => e.preventDefault());
    document.body.appendChild(imgFloatBar);
    return imgFloatBar;
  }

  function updateImgFloatBarPos() {
    if (!imgFloatBar || !selectedImg || !el.contains(selectedImg)) {
      if (imgFloatBar) imgFloatBar.hidden = true;
      return;
    }
    const r = selectedImg.getBoundingClientRect();
    const sr = scrollEl.getBoundingClientRect();
    if (r.width === 0 || r.bottom < sr.top + 8 || r.top > sr.bottom - 8) {
      imgFloatBar.hidden = true;
      return;
    }
    imgFloatBar.hidden = false;
    const bw = imgFloatBar.offsetWidth || 220;
    const bh = imgFloatBar.offsetHeight || 32;
    const insideTop = r.height >= bh + 20;
    const top = insideTop
      ? Math.max(sr.top + 6, Math.min(r.bottom - bh - 6, r.top + 8))
      : ((r.top - bh - 6 >= sr.top + 4) ? (r.top - bh - 6) : Math.max(sr.top + 6, r.top + 8));
    const left = Math.max(sr.left + 8, Math.min(r.right - bw - (insideTop ? 8 : 0), window.innerWidth - bw - 10));
    imgFloatBar.style.top = Math.round(top) + 'px';
    imgFloatBar.style.left = Math.round(left) + 'px';
  }

  function renderImgFloatBar(img) {
    const bar = ensureImgFloatBar();
    bar.replaceChildren();
    const fn = img.getAttribute('data-file') || '';
    const isSketch = img.hasAttribute('data-sketch') || fn.startsWith('sketch_');
    const setSize = (cls) => {
      img.classList.remove('img-sm', 'img-md', 'img-lg');
      img.classList.add(cls, 'sel');
      emitChange();
      renderImgFloatBar(img);
      requestAnimationFrame(updateImgFloatBarPos);
    };
    const iconBtn = (name, label, tip, onclick, cls) => h('button', {
      type: 'button', class: 'ifb-icon' + (cls ? ' ' + cls : ''), html: icon(name),
      'aria-label': label, 'data-tip': tip, onclick,
    });
    bar.appendChild(iconBtn('expand', '放大预览', '放大预览 (双击 / 空格)', () => openImageLightbox(img)));
    if (!readOnly) {
      const isSm = img.classList.contains('img-sm');
      const isMd = img.classList.contains('img-md');
      const isLg = img.classList.contains('img-lg') || (!isSm && !isMd);
      bar.append(
        h('span', { class: 'ifb-sep' }),
        h('div', { class: 'ifb-seg', role: 'group', 'aria-label': '图片显示尺寸' },
          h('button', { type: 'button', class: isSm ? 'active' : '', text: '小', 'aria-pressed': String(isSm), 'data-tip': '小图宽度', onclick: () => setSize('img-sm') }),
          h('button', { type: 'button', class: isMd ? 'active' : '', text: '中', 'aria-pressed': String(isMd), 'data-tip': '适中宽度', onclick: () => setSize('img-md') }),
          h('button', { type: 'button', class: isLg ? 'active' : '', text: '原', 'aria-pressed': String(isLg), 'data-tip': '原始宽度', onclick: () => setSize('img-lg') })
        )
      );
      if (isSketch) {
        bar.append(
          h('span', { class: 'ifb-sep' }),
          iconBtn('sketch', '继续编辑涂鸦', '继续编辑涂鸦', () => openSketchModal(img))
        );
      }
    }
    bar.append(
      h('span', { class: 'ifb-sep' }),
      iconBtn('copy', '复制图片', '复制图片 (Ctrl+C)', () => {
        if (typeof MediaViewer !== 'undefined') MediaViewer.copyImageToClipboard(img);
      }),
      iconBtn('download', '另存为', '另存为本地图片', () => {
        if (typeof MediaViewer !== 'undefined') MediaViewer.saveMediaAs({ fileName: fn, name: fn || 'image.png', url: img.getAttribute('src') || img.src });
      })
    );
    if (!readOnly) {
      bar.append(h('span', { class: 'ifb-sep' }), h('button', {
        type: 'button', class: 'ifb-icon danger', html: icon('trash'), 'aria-label': '删除图片', 'data-tip': '删除图片 (Delete)',
        onclick: async () => {
          const owner = currentNote;
          const ok = await UI.confirm('删除图片？', '这张图片将从这篇备忘录中删除。', '删除', true);
          if (!ok || readOnly || owner !== currentNote || !img.isConnected) return;
          img.remove(); clearSelectedImg(); emitChange();
        },
      }));
    }
    updateImgFloatBarPos();
  }

  function selectImg(img) {
    clearSelectedImg();
    selectedImg = img;
    img.classList.add('sel');
    renderImgFloatBar(img);
  }

  function clearSelectedImg() {
    if (selectedImg) selectedImg.classList.remove('sel');
    selectedImg = null;
    if (imgFloatBar) imgFloatBar.hidden = true;
  }

  /* ---------------- 清单批量操作与段落样式 ---------------- */
  async function checklistBatch(action) {
    if (readOnly) return;
    let lists = $$('ul.checklist', el);
    if (!lists.length) { UI.toast('当前备忘录中没有清单'); return; }
    if (action === 'deleteChecked') {
      const checkedCount = lists.reduce((n, ul) => n + Array.from(ul.children).filter(li => li.tagName === 'LI' && li.getAttribute('data-checked') === 'true').length, 0);
      if (!checkedCount) { UI.toast('没有已勾选的项目'); return; }
      const owner = currentNote;
      const ok = await UI.confirm('删除已勾选项目？', '将删除当前备忘录中已勾选的 ' + checkedCount + ' 个待办项。', '删除', true);
      if (!ok || readOnly || owner !== currentNote) return;
      lists = $$('ul.checklist', el);
    }
    lists.forEach(ul => {
      const items = Array.from(ul.children).filter(c => c.tagName === 'LI');
      if (action === 'checkAll') items.forEach(li => li.setAttribute('data-checked', 'true'));
      else if (action === 'uncheckAll') items.forEach(li => li.setAttribute('data-checked', 'false'));
      else if (action === 'deleteChecked') {
        items.filter(li => li.getAttribute('data-checked') === 'true').forEach(li => li.remove());
        if (!ul.children.length) ul.replaceWith(h('div', null, h('br')));
      } else if (action === 'sort') RichCore.sortChecklistUl(ul);
    });
    emitChange();
  }

  function getCurrentFormatState() {
    const sel = window.getSelection();
    const state = {
      block: 'div',
      list: null,
      bold: false, italic: false, underline: false, strike: false,
      highlight: null,
    };
    if (!sel || !sel.rangeCount || !el.contains(sel.anchorNode)) return state;
    try {
      state.bold = document.queryCommandState('bold');
      state.italic = document.queryCommandState('italic');
      state.underline = document.queryCommandState('underline');
      state.strike = document.queryCommandState('strikeThrough');
    } catch (e) { }
    const mk = closestInEditor(sel.anchorNode, 'mark');
    if (mk) {
      const m = (mk.className || '').match(/hl-(\w+)/);
      state.highlight = m ? m[1] : 'orange';
    }
    const li = closestInEditor(sel.anchorNode, 'li');
    if (li && li.parentElement) {
      const p = li.parentElement;
      state.list = p.tagName === 'OL' ? 'ol' : p.classList.contains('checklist') ? 'checklist' : p.classList.contains('dash') ? 'dash' : 'bullet';
    }
    const blk = topBlockOf(sel.anchorNode);
    if (blk) {
      const t = blk.tagName.toLowerCase();
      if (t === 'h1' || t === 'h2' || t === 'h3' || t === 'blockquote') state.block = t;
      else if (blk.classList.contains('mono')) state.block = 'mono';
    }
    return state;
  }

  function setBlockStyle(style) {
    if (readOnly) return;
    el.focus();
    const sel = window.getSelection();
    if (!sel.rangeCount) return;
    const li = closestInEditor(sel.anchorNode, 'li');
    if (li) {
      const ul = li.parentElement;
      const d = h('div');
      while (li.firstChild) d.appendChild(li.firstChild);
      RichCore.splitOutList(ul, li, d);
      RichCore.convertBlockTag(el, d, style, richHooks);
      return;
    }
    const blk = topBlockOf(sel.anchorNode);
    if (blk && blk.tagName !== 'TABLE') RichCore.convertBlockTag(el, blk, style, richHooks);
  }

  function toggleList(kind) {
    if (readOnly) return;
    el.focus();
    RichCore.toggleList(el, kind, richHooks);
  }

  function toggleInline(cmd) {
    if (readOnly) return;
    el.focus();
    document.execCommand(cmd, false, null);
    emitChange();
  }

  function toggleHighlight(color) {
    if (readOnly) return;
    el.focus();
    if (color && color !== 'none') lastHighlightColor = color;
    RichCore.toggleHighlight(el, color, richHooks);
  }

  function indent(outdent) {
    if (readOnly) return;
    el.focus();
    RichCore.indentList(el, outdent);
    emitChange();
  }

  function insertDivider() {
    if (readOnly) return;
    el.focus();
    const sel = window.getSelection();
    const blk = (sel.rangeCount && topBlockOf(sel.anchorNode)) || el.lastElementChild;
    const hr = h('hr');
    const next = h('div', null, h('br'));
    if (blk) blk.after(hr, next);
    else el.append(hr, next);
    RichCore.setCaret(next, 0);
    emitChange();
  }

  /* ---------------- 格式面板（Aa 弹出框） ---------------- */
  function openFormatPopover(btn) {
    if (readOnly || !currentNote) return;
    const keyboardOpen = document.activeElement === btn && btn.matches(':focus-visible');
    const st = getCurrentFormatState();
    const box = h('div', { class: 'fmt-pop' });

    const stylesRow = h('div', { class: 'fmt-styles' },
      [
        { id: 'h1', label: '标题', cls: 's-h1', tip: 'Ctrl+Shift+T' },
        { id: 'h2', label: '小标题', cls: 's-h2', tip: 'Ctrl+Shift+H' },
        { id: 'h3', label: '副标题', cls: 's-h3', tip: 'Ctrl+Shift+J' },
        { id: 'div', label: '正文', cls: '', tip: 'Ctrl+Shift+B' },
        { id: 'mono', label: '等宽', cls: 's-mono', tip: 'Ctrl+Shift+M' },
      ].map(s => h('button', {
        class: s.cls + (st.block === s.id && !st.list ? ' active' : ''),
        text: s.label,
        'data-tip': s.tip,
        onclick: () => { UI.closeMenus(); setBlockStyle(s.id); },
      }))
    );

    const inlineDefs = [
      { key: 'bold', cmd: 'bold', html: '<b>B</b>', tip: '粗体 (Ctrl+B)' },
      { key: 'italic', cmd: 'italic', html: '<i>I</i>', tip: '斜体 (Ctrl+I)' },
      { key: 'underline', cmd: 'underline', html: '<u>U</u>', tip: '下划线 (Ctrl+U)' },
      { key: 'strike', cmd: 'strikeThrough', html: '<s style="font-weight:600">S</s>', tip: '删除线 (Ctrl+Shift+S)' },
    ];
    const inlineBtns = {};
    const refreshInlineBtns = () => {
      const cur = getCurrentFormatState();
      inlineDefs.forEach(d => { inlineBtns[d.key].classList.toggle('active', !!cur[d.key]); });
    };
    const inlineRow = h('div', { class: 'fmt-row' },
      inlineDefs.map(d => {
        const b = h('button', {
          class: 'fmt-btn' + (st[d.key] ? ' active' : ''),
          html: d.html,
          'data-tip': d.tip,
          onclick: () => { toggleInline(d.cmd); refreshInlineBtns(); },
        });
        inlineBtns[d.key] = b;
        return b;
      })
    );

    const hlRow = h('div', { class: 'hl-dots' },
      h('span', { style: { fontSize: '12px', color: 'var(--text-2)' }, text: '高亮' }),
      h('button', { class: 'hl-dot d-none' + (!st.highlight ? ' active' : ''), text: '无', 'data-tip': '清除高亮', onclick: () => { toggleHighlight('none'); UI.closeMenus(); } }),
      HL_COLORS.map(c => h('button', {
        class: 'hl-dot d-' + c.id + (st.highlight === c.id ? ' active' : ''),
        'data-tip': c.name + '高亮',
        onclick: () => { toggleHighlight(c.id); UI.closeMenus(); },
      }))
    );

    const listRow = h('div', { class: 'fmt-row' },
      h('button', { class: 'fmt-btn' + (st.list === 'bullet' ? ' active' : ''), text: '• 列表', 'data-tip': '项目符号列表 (Ctrl+Shift+7)', onclick: () => { UI.closeMenus(); toggleList('bullet'); } }),
      h('button', { class: 'fmt-btn' + (st.list === 'dash' ? ' active' : ''), text: '– 短划', 'data-tip': '短划线列表 (Ctrl+Shift+8)', onclick: () => { UI.closeMenus(); toggleList('dash'); } }),
      h('button', { class: 'fmt-btn' + (st.list === 'ol' ? ' active' : ''), text: '1. 编号', 'data-tip': '编号列表 (Ctrl+Shift+9)', onclick: () => { UI.closeMenus(); toggleList('ol'); } }),
      h('button', { class: 'fmt-btn' + (st.block === 'blockquote' ? ' active' : ''), text: '❝ 引用', 'data-tip': "块引用 (Ctrl+')", onclick: () => { UI.closeMenus(); setBlockStyle(st.block === 'blockquote' ? 'div' : 'blockquote'); } })
    );

    const extraRow = h('div', { class: 'fmt-row' },
      h('button', { class: 'fmt-btn', html: icon('indentL'), 'data-tip': '减少缩进 (Ctrl+[)', onclick: () => indent(true) }),
      h('button', { class: 'fmt-btn', html: icon('indentR'), 'data-tip': '增加缩进 (Ctrl+])', onclick: () => indent(false) }),
      h('button', { class: 'fmt-btn', html: icon('divider'), 'data-tip': '插入分隔线', onclick: () => { UI.closeMenus(); insertDivider(); } }),
      h('button', { class: 'fmt-btn', html: icon('link'), 'data-tip': '添加链接 (Ctrl+K)', onclick: () => { UI.closeMenus(); openAddLinkDialog(); } })
    );

    box.append(stylesRow, inlineRow, hlRow, listRow, extraRow);
    UI.popover(box, btn);
    box.addEventListener('keydown', e => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      UI.closeMenus();
      btn.focus();
    });
    if (keyboardOpen) stylesRow.querySelector('button').focus();
  }

  /* ---------------- 添加链接对话框 ---------------- */
  async function openAddLinkDialog() {
    if (readOnly || !currentNote) return;
    const sel = window.getSelection();
    const savedRange = sel.rangeCount ? sel.getRangeAt(0).cloneRange() : null;
    const selText = savedRange ? savedRange.toString().trim() : '';

    const typeSel = h('select', { class: 'modal-input' },
      h('option', { value: 'url', text: '网页链接 (URL)' }),
      h('option', { value: 'note', text: '其他备忘录' }),
      h('option', { value: 'sec', text: '本篇章节标题 (目录跳转)' })
    );
    const urlInput = h('input', { class: 'modal-input', type: 'text', placeholder: 'https://example.com' });
    const noteSel = h('select', { class: 'modal-input', hidden: true },
      Store.data.notes.filter(n => !n.deletedAt && n.id !== currentNote.id).map(n => h('option', { value: n.id, text: n.title || '新备忘录' }))
    );
    const heads = getHeadingsInCurrentNote();
    const secSel = h('select', { class: 'modal-input', hidden: true },
      heads.length ? heads.map(hd => h('option', { value: hd.text, text: hd.text })) : [h('option', { value: '', text: '（本篇暂无标题章节）' })]
    );
    const titleInput = h('input', { class: 'modal-input', type: 'text', value: selText, placeholder: '显示名称（可选）' });
    const cardChk = h('label', { style: { display: 'flex', alignItems: 'center', gap: '6px', fontSize: '13px', cursor: 'pointer' } },
      h('input', { type: 'checkbox' }),
      '显示为网页预览卡片（自动抓取标题与摘要）'
    );

    typeSel.onchange = () => {
      urlInput.hidden = typeSel.value !== 'url';
      cardChk.hidden = typeSel.value !== 'url';
      noteSel.hidden = typeSel.value !== 'note';
      secSel.hidden = typeSel.value !== 'sec';
    };

    const body = h('div', { class: 'form-grid' }, typeSel, urlInput, noteSel, secSel, titleInput, cardChk);
    const res = await UI.modal({
      title: '添加链接',
      body,
      buttons: [{ label: '取消', value: null }, { label: '添加', primary: true, value: () => ({ type: typeSel.value, url: urlInput.value.trim(), noteId: noteSel.value, sec: secSel.value, label: titleInput.value.trim(), asCard: cardChk.querySelector('input').checked }) }],
      validate: v => {
        if (v.type === 'url' && !v.url) return '请输入网址';
        if (v.type === 'note' && !v.noteId) return '没有可链接的其他备忘录';
        if (v.type === 'sec' && !v.sec) return '本篇还没有标题或小标题章节';
        return null;
      },
    });
    if (!res) return;

    el.focus();
    if (savedRange) {
      const s = window.getSelection();
      s.removeAllRanges();
      s.addRange(savedRange);
    }
    let a;
    if (res.type === 'url') {
      const href = /^(https?:|mailto:)/i.test(res.url) ? res.url : ('https://' + res.url);
      if (res.asCard && /^https?:\/\//i.test(href)) {
        await insertLinkCardAtSelection(href, res.label);
        return;
      }
      a = h('a', { href, text: res.label || res.url });
    } else if (res.type === 'note') {
      const target = Store.getNote(res.noteId);
      const tName = res.label || (target ? target.title : '备忘录');
      a = h('a', { class: 'note-link', href: '#note:' + res.noteId, 'data-note-id': res.noteId, text: tName });
    } else {
      a = h('a', { class: 'sec-link', href: '#sec:' + encodeURIComponent(res.sec), 'data-sec': res.sec, text: res.label || ('§ ' + res.sec) });
    }
    const s2 = window.getSelection();
    if (s2.rangeCount) {
      const r = s2.getRangeAt(0);
      r.deleteContents();
      r.insertNode(a);
      RichCore.setCaretAfter(a);
    } else {
      el.appendChild(a);
    }
    emitChange();
  }

  /* ---------------- 表格与悬浮工具条 ---------------- */
  function buildTableBar() {
    tableBar.append(
      h('button', { text: '+上方行', onclick: () => tableOp('rowBefore') }),
      h('button', { text: '+下方行', onclick: () => tableOp('rowAfter') }),
      h('button', { text: '删行', onclick: () => tableOp('delRow') }),
      h('button', { text: '+左列', onclick: () => tableOp('colBefore') }),
      h('button', { text: '+右列', onclick: () => tableOp('colAfter') }),
      h('button', { text: '删列', onclick: () => tableOp('delCol') }),
      h('button', { class: 'danger', text: '删表', onclick: () => tableOp('delTable') })
    );
    tableBar.addEventListener('mousedown', e => e.preventDefault());
  }

  function insertTable(rows, cols) {
    if (readOnly || !currentNote) return;
    el.focus();
    const tbody = h('tbody');
    for (let r = 0; r < (rows || 2); r++) {
      const tr = h('tr');
      for (let c = 0; c < (cols || 2); c++) tr.appendChild(h('td', null, h('br')));
      tbody.appendChild(tr);
    }
    const tbl = h('table', null, tbody);
    const after = h('div', null, h('br'));
    const sel = window.getSelection();
    const blk = (sel.rangeCount && topBlockOf(sel.anchorNode)) || el.lastElementChild;
    if (blk) blk.after(tbl, after);
    else el.append(tbl, after);
    const firstTd = $('td', tbl);
    if (firstTd) RichCore.setCaret(firstTd, 0);
    updateTableBarPos();
    emitChange();
  }

  function moveTableCell(td, dir) {
    const tbl = td.closest('table');
    const cells = $$('td,th', tbl);
    const idx = cells.indexOf(td);
    if (idx + dir >= 0 && idx + dir < cells.length) {
      RichCore.setCaretEnd(cells[idx + dir]);
    } else if (dir > 0) {
      activeTableCell = td;
      tableOp('rowAfter');
    }
  }

  function tableOp(op) {
    if (!activeTableCell || !el.contains(activeTableCell)) return;
    const td = activeTableCell;
    const tr = td.parentElement;
    const tbody = tr.parentElement;
    const tbl = td.closest('table');
    const colIdx = Array.from(tr.children).indexOf(td);
    const colCount = tr.children.length;

    if (op === 'rowBefore' || op === 'rowAfter') {
      const newTr = h('tr');
      for (let i = 0; i < colCount; i++) newTr.appendChild(h('td', null, h('br')));
      if (op === 'rowBefore') tr.before(newTr); else tr.after(newTr);
      RichCore.setCaret(newTr.children[Math.min(colIdx, newTr.children.length - 1)], 0);
    } else if (op === 'delRow') {
      if (tbody.children.length <= 1) { tbl.remove(); activeTableCell = null; tableBar.hidden = true; emitChange(); return; }
      const nextTr = tr.nextElementSibling || tr.previousElementSibling;
      tr.remove();
      if (nextTr) RichCore.setCaret(nextTr.children[Math.min(colIdx, nextTr.children.length - 1)], 0);
    } else if (op === 'colBefore' || op === 'colAfter') {
      Array.from(tbody.children).forEach(row => {
        const ref = row.children[colIdx];
        const ntd = h('td', null, h('br'));
        if (op === 'colBefore') ref.before(ntd); else ref.after(ntd);
      });
    } else if (op === 'delCol') {
      if (colCount <= 1) { tbl.remove(); activeTableCell = null; tableBar.hidden = true; emitChange(); return; }
      Array.from(tbody.children).forEach(row => { if (row.children[colIdx]) row.children[colIdx].remove(); });
      const curRow = tbody.children[0];
      if (curRow && curRow.children[0]) RichCore.setCaret(curRow.children[Math.max(0, colIdx - 1)], 0);
    } else if (op === 'delTable') {
      const next = tbl.nextElementSibling || h('div', null, h('br'));
      if (!next.parentNode) tbl.after(next);
      tbl.remove();
      activeTableCell = null;
      tableBar.hidden = true;
      RichCore.setCaret(next, 0);
    }
    updateTableBarPos();
    emitChange();
  }

  function onSelectionChange() {
    if (selRaf) return;
    selRaf = requestAnimationFrame(() => {
      selRaf = 0;
      const sel = window.getSelection();
      if (!sel || !sel.rangeCount || !el.contains(sel.anchorNode) || readOnly) {
        activeTableCell = null;
        if (tableBar) tableBar.hidden = true;
        return;
      }
      if (!pendingEmitTimer) rememberSelection();
      const td = closestInEditor(sel.anchorNode, 'td,th');
      activeTableCell = td;
      updateTableBarPos();
    });
  }

  function updateTableBarPos() {
    if (!activeTableCell || !el.contains(activeTableCell) || readOnly) {
      tableBar.hidden = true;
      return;
    }
    const tbl = activeTableCell.closest('table');
    const r = tbl.getBoundingClientRect();
    const sr = scrollEl.getBoundingClientRect();
    if (r.bottom < sr.top || r.top > sr.bottom) { tableBar.hidden = true; return; }
    tableBar.hidden = false;
    const barW = tableBar.offsetWidth || 320;
    const top = r.top - 36 >= sr.top ? (r.top - 36) : Math.min(sr.bottom - 36, r.bottom + 4);
    tableBar.style.left = Math.max(sr.left + 12, Math.min(r.left, window.innerWidth - barW - 12)) + 'px';
    tableBar.style.top = top + 'px';
  }

  /* ---------------- 图片、附件、链接卡片与涂鸦 ---------------- */
  async function insertImagesFromPicker() {
    if (readOnly || !currentNote) return;
    const owner = currentNote;
    const files = await Bridge.call('pickImages', { privateMedia: Store.isFolderProtected(owner.folderId) });
    if (owner !== currentNote || readOnly || !files || !files.length) return;
    el.focus();
    for (const f of files) insertImgElement(f.url, f.fileName, false);
    emitChange();
  }

  function imageBlock(src, fileName, isSketch) {
    const attrs = { src, 'data-file': fileName || '', class: isSketch ? 'img-lg' : 'img-md', loading: 'lazy', decoding: 'async' };
    if (isSketch) attrs['data-sketch'] = 'true';
    const img = h('img', attrs);
    if (typeof MediaViewer !== 'undefined') MediaViewer.attachImageFallback(img);
    return h('div', null, img);
  }

  function insertImgElement(src, fileName, isSketch) {
    const after = h('div', null, h('br'));
    const sel = window.getSelection();
    const blk = (sel.rangeCount && el.contains(sel.anchorNode) && topBlockOf(sel.anchorNode)) || el.lastElementChild;
    const block = imageBlock(src, fileName, isSketch);
    if (blk) blk.after(block, after);
    else el.append(block, after);
    RichCore.setCaret(after, 0);
  }

  async function insertFilesFromPicker() {
    if (readOnly || !currentNote) return;
    const owner = currentNote;
    const files = await Bridge.call('pickFiles', { privateMedia: Store.isFolderProtected(owner.folderId) });
    if (owner !== currentNote || readOnly || !files || !files.length) return;
    el.focus();
    for (const f of files) {
      const ext = (f.ext || '').toLowerCase();
      if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp'].includes(ext)) {
        insertImgElement(f.url, f.fileName, false);
      } else {
        insertAttachmentCard(f);
      }
    }
    emitChange();
  }

  function attachmentCard(f) {
    const ext = (f.ext || '').toLowerCase();
    return h('div', {
      class: 'att-card',
      contenteditable: 'false',
      'data-file': f.fileName || '',
      'data-url': f.url || '',
      'data-name': f.origName || f.fileName || '附件',
      'data-size': String(f.size || 0),
      'data-ext': ext,
      'data-expanded': 'false',
    });
  }

  function insertAttachmentCard(f) {
    const card = attachmentCard(f);
    const after = h('div', null, h('br'));
    const sel = window.getSelection();
    const blk = (sel.rangeCount && el.contains(sel.anchorNode) && topBlockOf(sel.anchorNode)) || el.lastElementChild;
    if (blk) blk.after(card, after);
    else el.append(card, after);
    hydrateRichCards();
    RichCore.setCaret(after, 0);
  }

  async function insertLinkCardAtSelection(url, customTitle, replaceNode) {
    let host = url;
    try { host = new URL(url).hostname; } catch (e) { }
    const card = h('div', {
      class: 'link-card',
      contenteditable: 'false',
      'data-url': url,
      'data-title': customTitle || '正在获取网页信息…',
      'data-desc': '',
      'data-host': host,
    });
    const after = h('div', null, h('br'));
    if (replaceNode && el.contains(replaceNode)) {
      const blk = topBlockOf(replaceNode);
      if (blk && blk.textContent.trim() === replaceNode.textContent.trim()) {
        blk.replaceWith(card, after);
      } else {
        replaceNode.remove();
        if (blk) blk.after(card, after); else el.append(card, after);
      }
    } else {
      const sel = window.getSelection();
      const blk = (sel.rangeCount && el.contains(sel.anchorNode) && topBlockOf(sel.anchorNode)) || el.lastElementChild;
      if (blk) blk.after(card, after); else el.append(card, after);
    }
    hydrateRichCards();
    emitChange();

    try {
      const meta = await Bridge.call('fetchUrlMeta', { url });
      if (el.contains(card) && meta) {
        card.setAttribute('data-title', customTitle || meta.title || host);
        card.setAttribute('data-desc', meta.desc || '');
        card.setAttribute('data-host', meta.host || host);
        card.innerHTML = '';
        hydrateRichCards();
        emitChange();
      }
    } catch (e) { }
  }

  function openSketchModal(targetImg) {
    return EditorSketch.open(targetImg, {
      getCurrentNote: () => currentNote,
      isReadOnly: () => readOnly,
      onSaved: (img, saved) => {
        if (img && el.contains(img)) {
          img.src = saved.url;
          img.setAttribute('data-file', saved.fileName);
          img.setAttribute('data-sketch', 'true');
        } else {
          el.focus();
          insertImgElement(saved.url, saved.fileName, true);
        }
        emitChange();
      },
    });
  }

  async function saveFileBlobToMedia(file, owner) {
    const dataUrl = await new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(fr.result);
      fr.onerror = fr.onabort = () => reject(new Error('无法读取图片。'));
      fr.readAsDataURL(file);
    });
    const m = String(dataUrl).match(/^data:image\/([a-zA-Z0-9+]+);base64,(.+)$/);
    if (!m) return null;
    let ext = m[1].toLowerCase().replace('jpeg', 'jpg');
    if (!['png', 'jpg', 'gif', 'webp', 'bmp'].includes(ext)) ext = 'png';
    if (owner !== currentNote || readOnly) return null;
    return Bridge.call('saveMedia', { ext, base64: m[2], privateMedia: Store.isFolderProtected(owner.folderId) });
  }

  async function onPaste(e) {
    if (readOnly || !currentNote) return;
    const owner = currentNote;
    const cd = e.clipboardData;
    if (!cd) return;
    const imgFiles = Array.from(cd.files || []).filter(f => f.type.startsWith('image/'));
    if (imgFiles.length) {
      e.preventDefault();
      for (const f of imgFiles) {
        const saved = await saveFileBlobToMedia(f, owner);
        if (owner !== currentNote || readOnly) return;
        if (saved) insertImgElement(saved.url, saved.fileName);
      }
      emitChange();
      return;
    }
    const html = cd.getData('text/html');
    if (html) {
      e.preventDefault();
      const clean = sanitizeHtml(html);
      document.execCommand('insertHTML', false, clean);
      refreshStructure();
      emitChange();
      return;
    }
    const text = cd.getData('text/plain');
    if (text) {
      e.preventDefault();
      document.execCommand('insertText', false, text);
    }
  }

  async function saveAnyFileBlobToMedia(file, owner) {
    const dataUrl = await new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(fr.result);
      fr.onerror = fr.onabort = () => reject(new Error('无法读取附件。'));
      fr.readAsDataURL(file);
    });
    const idx = String(dataUrl).indexOf(';base64,');
    if (idx < 0) return null;
    if (owner !== currentNote || readOnly) return null;
    return Bridge.call('saveFile', { origName: file.name || 'attachment.bin', base64: String(dataUrl).slice(idx + 8), privateMedia: Store.isFolderProtected(owner.folderId) });
  }

  function handleFileDrag(e) {
    const transfer = e.dataTransfer;
    if (!transfer) return;
    const inside = scrollEl.contains(e.target);
    if (inside && transfer.types.includes('application/x-memo-item')) {
      e.preventDefault();
      transfer.dropEffect = 'none';
      return;
    }
    if (!transfer.types.includes('Files')) return;
    e.preventDefault();
    const editable = inside && currentNote && !readOnly && scrollEl.getClientRects().length > 0;
    transfer.dropEffect = editable ? 'copy' : 'none';
    scrollEl.classList.toggle('file-drop-target', !!editable && e.type !== 'drop');
    if (editable && e.type === 'drop') trackTransfer(e);
  }

  async function onDrop(e) {
    const owner = currentNote;
    const files = Array.from(e.dataTransfer.files);
    if (!files.length) return;
    const before = Array.from(el.children).find(block => {
      const rect = block.getBoundingClientRect();
      return rect.height > 0 && e.clientY < rect.top + rect.height / 2;
    });
    const blocks = [];
    for (const f of files) {
      const hasImageType = /^image\/(?:png|jpe?g|gif|webp|bmp)$/i.test(f.type);
      const isImage = hasImageType || /\.(?:png|jpe?g|gif|webp|bmp)$/i.test(f.name);
      const saved = hasImageType ? await saveFileBlobToMedia(f, owner) : await saveAnyFileBlobToMedia(f, owner);
      if (owner !== currentNote || readOnly || !scrollEl.getClientRects().length) return;
      if (!saved) throw new Error('无法读取“' + f.name + '”');
      blocks.push(isImage ? imageBlock(saved.url, saved.fileName, false) : attachmentCard(saved));
    }
    if (before && before.parentNode !== el) return;
    el.focus({ preventScroll: true });
    RichCore.setCaret(el, before ? Array.prototype.indexOf.call(el.childNodes, before) : el.childNodes.length);
    rememberSelection();
    const after = h('div', null, h('br'));
    const batch = document.createDocumentFragment();
    batch.append(...blocks, after);
    el.insertBefore(batch, before || null);
    refreshStructure();
    RichCore.setCaret(after, 0);
    emitChange();
  }

  function trackTransfer(e) {
    const transfer = e.type === 'paste' ? onPaste(e) : onDrop(e);
    pendingTransfers.add(transfer);
    transfer.catch(error => UI.toast('未能插入附件：' + error.message))
      .finally(() => pendingTransfers.delete(transfer));
  }

  /* ---------------- 编辑器右键菜单 ---------------- */
  function onContextMenu(e) {
    if (!currentNote) return;
    e.preventDefault();
    const items = [];
    if (e.target.tagName === 'IMG' && el.contains(e.target)) {
      const img = e.target;
      selectImg(img);
      const fn = img.getAttribute('data-file') || '';
      const isSketch = img.hasAttribute('data-sketch') || fn.startsWith('sketch_');
      items.push(
        { label: '大图预览', icon: 'image', action: () => openImageLightbox(img) },
        { label: '复制图片', icon: 'copy', action: () => { if (typeof MediaViewer !== 'undefined') MediaViewer.copyImageToClipboard(img); } },
        { label: '另存为…', icon: 'download', action: () => { if (typeof MediaViewer !== 'undefined') MediaViewer.saveMediaAs({ fileName: fn, name: fn || 'image.png', url: img.getAttribute('src') || img.src }); } },
        (Bridge.isWV2 && fn) ? { label: '用系统默认查看器打开', icon: 'share', action: () => { if (typeof MediaViewer !== 'undefined') MediaViewer.openMediaFile(fn, fn); } } : null,
        { sep: true }
      );
      if (isSketch && !readOnly) {
        items.push({ label: '继续编辑涂鸦…', icon: 'sketch', action: () => openSketchModal(img) }, { sep: true });
      }
      items.push(
        { header: '图片显示尺寸' },
        { label: '小图', checked: img.classList.contains('img-sm'), action: () => { img.className = 'img-sm sel'; emitChange(); renderImgFloatBar(img); } },
        { label: '适中', checked: img.classList.contains('img-md'), action: () => { img.className = 'img-md sel'; emitChange(); renderImgFloatBar(img); } },
        { label: '原始宽度', checked: img.classList.contains('img-lg') || (!img.classList.contains('img-sm') && !img.classList.contains('img-md')), action: () => { img.className = 'img-lg sel'; emitChange(); renderImgFloatBar(img); } },
        { sep: true },
        { label: '删除图片', icon: 'trash', danger: true, disabled: readOnly, action: async () => {
          const owner = currentNote;
          const ok = await UI.confirm('删除图片？', '这张图片将从这篇备忘录中删除。', '删除', true);
          if (!ok || readOnly || owner !== currentNote || !img.isConnected) return;
          img.remove(); clearSelectedImg(); emitChange();
        } }
      );
      UI.menu(items, e.clientX, e.clientY);
      return;
    }
    const ctxLink = !readOnly && closestInEditor(e.target, 'a[href]');
    if (ctxLink && /^https?:\/\//i.test(ctxLink.getAttribute('href') || '')) {
      items.push(
        { label: '转为网页预览卡片', icon: 'globe', action: () => insertLinkCardAtSelection(ctxLink.getAttribute('href'), ctxLink.textContent.trim(), ctxLink) },
        { sep: true }
      );
    }
    if (!readOnly) {
      items.push(
        { label: '段落与文字格式…', icon: 'format', action: () => $('#btn-format').click() },
        { label: '添加链接…', icon: 'link', shortcut: 'Ctrl+K', action: () => openAddLinkDialog() },
        { label: '插入清单', icon: 'checklist', shortcut: 'Ctrl+Shift+L', action: () => toggleList('checklist') },
        { label: '插入表格', icon: 'table', action: () => insertTable(2, 2) },
        { label: '插入 PDF / 文件附件…', icon: 'paperclip', action: () => insertFilesFromPicker() },
        { label: '新建手绘涂鸦…', icon: 'sketch', action: () => openSketchModal(null) },
        { label: '插入分隔线', icon: 'divider', action: () => insertDivider() },
      );
      if ($('ul.checklist', el)) {
        items.push(
          { sep: true },
          {
            label: '清单操作', icon: 'checkCircle', submenu: [
              { label: '全部勾选', action: () => checklistBatch('checkAll') },
              { label: '全部取消勾选', action: () => checklistBatch('uncheckAll') },
              { label: '将已勾选项移到底部', action: () => checklistBatch('sort') },
              { sep: true },
              { label: '删除已勾选项目', danger: true, action: () => checklistBatch('deleteChecked') },
            ]
          }
        );
      }
      if ($('h1, h2, h3', el)) {
        items.push(
          { sep: true },
          { label: '折叠所有章节', icon: 'collapse', action: () => collapseAllSections(true) },
          { label: '展开所有章节', icon: 'expand', action: () => collapseAllSections(false) }
        );
      }
      items.push({ sep: true });
    }
    items.push({ label: '在备忘录中查找…', icon: 'search', shortcut: 'Ctrl+F', action: () => openFindBar(false) });
    UI.menu(items, e.clientX, e.clientY);
  }

  function openFindBar(withReplace, initialQuery) { if (finder) finder.open(withReplace, initialQuery); }
  function closeFindBar() { if (finder) finder.close(); }
  function runFind(query) { if (finder) finder.run(query); }

  return {
    init,
    load,
    syncExternalHtml,
    flushPendingChange,
    get currentNoteId() { return currentNote && currentNote.id; },
    undo, redo, canUndo, canRedo, clearHistory,
    getCleanHtml,
    finishTransfers: () => { flushPendingChange(); return Promise.all(pendingTransfers); },
    updatePaper,
    focusEnd,
    openFormatPopover,
    setBlockStyle,
    toggleList,
    toggleInline,
    toggleHighlight,
    insertTable,
    insertImagesFromPicker,
    insertFilesFromPicker,
    openSketchModal,
    insertDivider,
    checklistBatch,
    collapseAllSections,
    openAddLinkDialog,
    openFindBar,
    closeFindBar,
    runFind,
  };
})();
