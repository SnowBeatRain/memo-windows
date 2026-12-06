/* 备忘录 v2 · 富文本编辑器（iOS 18/26/27 特性完整实现） */
'use strict';

const Editor = (function () {
  let el, scrollEl, tableBar, mathGhost;
  let currentNote = null;
  let readOnly = false;
  let suppressInput = false;
  let lastHighlightColor = 'orange';
  let activeTableCell = null;
  let selectedImg = null;
  let pendingMath = null; // { result, range }
  let linkTriggerInfo = null;
  let findHits = [];
  let findIdx = -1;
  const pendingTransfers = new Set();
  // Editor undo is session-local. Each entry contains serialized note content, never live DOM.
  const histories = new Map();
  let history = null;
  let inputGroup = null;
  let lastInput = null;

  const HL_COLORS = [
    { id: 'purple', name: '紫色' },
    { id: 'pink',   name: '粉色' },
    { id: 'orange', name: '橙色' },
    { id: 'mint',   name: '薄荷色' },
    { id: 'blue',   name: '蓝色' },
  ];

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
    el.addEventListener('paste', trackTransfer);
    document.addEventListener('dragenter', handleFileDrag);
    document.addEventListener('dragover', handleFileDrag);
    document.addEventListener('drop', handleFileDrag);
    document.addEventListener('dragleave', e => {
      if (!scrollEl.contains(e.relatedTarget)) scrollEl.classList.remove('file-drop-target');
    });
    document.addEventListener('dragend', () => scrollEl.classList.remove('file-drop-target'));
    el.addEventListener('contextmenu', onContextMenu);

    document.addEventListener('selectionchange', onSelectionChange);
    scrollEl.addEventListener('scroll', () => { updateTableBarPos(); hideMathGhost(); });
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
    initFindBar();
  }

  /* ---------------- 加载与序列化 ---------------- */
  function load(note, html, isReadOnly) {
    clearFindHighlights();
    hideMathGhost();
    clearSelectedImg();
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

  function updatePaper(paper) {
    scrollEl.className = 'note-scroll' + (paper && paper !== 'none' ? ' bg-' + paper : '');
  }

  // 剥离编辑器临时辅助节点（折叠按钮、查找高亮、图片选中态），输出干净 HTML
  function getCleanHtml() {
    const clone = el.cloneNode(true);
    $$('.sec-fold-gutter', clone).forEach(n => n.remove());
    $$('.sec-hidden', clone).forEach(n => n.classList.remove('sec-hidden'));
    $$('img.sel', clone).forEach(n => n.classList.remove('sel'));
    $$('.att-card, .link-card', clone).forEach(c => { c.innerHTML = ''; });
    $$('span.find-hit', clone).forEach(sp => {
      const p = sp.parentNode;
      while (sp.firstChild) p.insertBefore(sp.firstChild, sp);
      p.removeChild(sp);
      p.normalize();
    });
    return clone.innerHTML;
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

  // A DOM range expires when a snapshot is restored. Store endpoints relative to the editor.
  function selectionPoint(node, offset) {
    const path = [];
    while (node !== el) {
      path.unshift(Array.prototype.indexOf.call(node.parentNode.childNodes, node));
      node = node.parentNode;
    }
    return { path, offset };
  }

  function currentSelection() {
    const sel = window.getSelection();
    if (!sel.rangeCount || !el.contains(sel.anchorNode) || !el.contains(sel.focusNode)) return null;
    return { anchor: selectionPoint(sel.anchorNode, sel.anchorOffset), focus: selectionPoint(sel.focusNode, sel.focusOffset) };
  }

  function rememberSelection() {
    const selection = history && currentSelection();
    if (selection) history.entries[history.index].selection = selection;
    return selection;
  }

  function restorePoint(point) {
    let node = el;
    for (const index of point.path) {
      if (index >= node.childNodes.length) break;
      node = node.childNodes[index];
    }
    const limit = node.nodeType === Node.TEXT_NODE ? node.length : node.childNodes.length;
    return [node, Math.min(point.offset, limit)];
  }

  function applyHistory(index) {
    const entry = history.entries[index];
    closeFindBar();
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
      window.getSelection().setBaseAndExtent(...restorePoint(entry.selection.anchor), ...restorePoint(entry.selection.focus));
    } else {
      setCaretEnd(el.lastElementChild || el);
    }
    if (window.App && App.onEditorChange) App.onEditorChange(currentNote, entry.html);
    notifyHistory();
  }

  function undo() { if (canUndo()) applyHistory(history.index - 1); }
  function redo() { if (canRedo()) applyHistory(history.index + 1); }

  function onBeforeInput(e) {
    if (e.inputType === 'historyUndo' || e.inputType === 'historyRedo') {
      if (e.cancelable) {
        e.preventDefault();
        if (e.inputType === 'historyUndo') undo(); else redo();
      }
      return;
    }
    if (!history) return;
    const selection = rememberSelection();
    const type = e.inputType;
    const grouped = ['insertText', 'insertCompositionText', 'deleteContentBackward', 'deleteContentForward'].includes(type);
    inputGroup = grouped ? {
      type,
      merge: lastInput && lastInput.type === type && (type === 'insertCompositionText' ||
        (Date.now() - lastInput.time < 900 && JSON.stringify(selection) === JSON.stringify(lastInput.selection))),
    } : null;
  }

  function emitChange(group) {
    if (suppressInput || readOnly || !currentNote) return;
    const html = getCleanHtml();
    if (history && html !== history.entries[history.index].html) {
      const selection = currentSelection();
      const entry = { html, selection };
      history.entries.splice(history.index + 1);
      if (group && group.merge && history.index > 0) history.entries[history.index] = entry;
      else {
        history.entries.push(entry);
        history.index++;
      }
      // Bound both the number of commands and the cost of retaining large notes.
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
      setCaret(d, 0);
    } else {
      setCaretEnd(last);
    }
  }

  function setCaret(node, offset) {
    const sel = window.getSelection();
    const r = document.createRange();
    r.setStart(node, offset);
    r.collapse(true);
    sel.removeAllRanges();
    sel.addRange(r);
  }

  function setCaretEnd(node) {
    const sel = window.getSelection();
    const r = document.createRange();
    r.selectNodeContents(node);
    r.collapse(false);
    sel.removeAllRanges();
    sel.addRange(r);
  }

  function topBlockOf(node) {
    let cur = node && (node.nodeType === 3 ? node.parentNode : node);
    while (cur && cur !== el && cur.parentNode !== el) cur = cur.parentNode;
    return (cur && cur.parentNode === el) ? cur : null;
  }

  function closestInEditor(node, selector) {
    const start = node && (node.nodeType === 3 ? node.parentElement : node);
    if (!start) return null;
    const m = start.closest(selector);
    return (m && el.contains(m)) ? m : null;
  }

  /* ---------------- 章节折叠（iOS 18 Collapsible Sections） ---------------- */
  function headingLevel(node) {
    if (!node || !node.tagName) return 0;
    const m = node.tagName.match(/^H([1-3])$/);
    return m ? Number(m[1]) : 0;
  }

  function refreshStructure() {
    // 自动合并相邻的同类型列表（例如连续两行分别点击清单按钮）
    Array.from(el.children).forEach(ch => {
      if ((ch.tagName === 'UL' || ch.tagName === 'OL') && ch.previousElementSibling) {
        const prev = ch.previousElementSibling;
        if (prev.tagName === ch.tagName && prev.className === ch.className) {
          while (ch.firstChild) prev.appendChild(ch.firstChild);
          ch.remove();
        }
      }
    });
    // 清理可能被回车复制到正文的折叠按钮
    $$('.sec-fold-gutter', el).forEach(g => {
      if (!headingLevel(g.parentElement)) g.remove();
    });
    // 确保每个 H1/H2/H3 拥有折叠箭头
    $$('h1, h2, h3', el).forEach(hd => {
      if (hd.parentElement !== el) return;
      let btn = hd.querySelector(':scope > .sec-fold-gutter');
      const collapsed = hd.getAttribute('data-collapsed') === 'true';
      if (!btn) {
        btn = h('span', { class: 'sec-fold-gutter', contenteditable: 'false', 'data-tip': collapsed ? '展开章节' : '折叠章节' });
        hd.insertBefore(btn, hd.firstChild);
      }
      btn.innerHTML = icon(collapsed ? 'chevR' : 'chevD');
      btn.setAttribute('data-tip', collapsed ? '展开章节' : '折叠章节');
    });
    hydrateRichCards();
    applyCollapsedVisibility();
  }

  function hydrateRichCards() {
    $$('.att-card', el).forEach(card => {
      if (card.firstElementChild) return;
      card.contentEditable = 'false';
      const fn = card.getAttribute('data-file') || '';
      const url = card.getAttribute('data-url') || '';
      const name = card.getAttribute('data-name') || fn || '附件';
      const size = Number(card.getAttribute('data-size')) || 0;
      const ext = (card.getAttribute('data-ext') || name.split('.').pop() || 'file').toLowerCase();
      const isPdf = ext === 'pdf';
      const expanded = card.getAttribute('data-expanded') === 'true';

      const actions = h('div', { class: 'att-actions' });
      if (isPdf && url) {
        actions.appendChild(h('button', {
          class: 'pill-btn',
          text: expanded ? '收起预览' : '内嵌预览',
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
        class: 'pill-btn', text: '打开',
        onclick: (e) => { e.stopPropagation(); if (fn) Bridge.call('openMediaFile', { fileName: fn }); else if (url) Bridge.call('openExternal', { url }); },
      }));
      if (Bridge.isWV2 && fn) {
        actions.appendChild(h('button', {
          class: 'tb-btn small', html: icon('folder'), 'data-tip': '在文件夹中显示',
          onclick: (e) => { e.stopPropagation(); Bridge.call('revealMediaFile', { fileName: fn }); },
        }));
      }
      if (!readOnly) {
        actions.appendChild(h('button', {
          class: 'tb-btn small', html: icon('trash'), 'data-tip': '移除附件',
          onclick: (e) => { e.stopPropagation(); card.remove(); emitChange(); },
        }));
      }

      card.appendChild(h('div', { class: 'att-card-head' },
        h('div', { class: 'att-badge' + (isPdf ? ' is-pdf' : ''), text: (ext || 'FILE').slice(0, 4) }),
        h('div', { class: 'att-info' },
          h('div', { class: 'att-name', text: name }),
          h('div', { class: 'att-sub', text: (isPdf ? 'PDF 文稿' : (ext.toUpperCase() + ' 文件')) + (size ? ' · ' + fmtBytes(size) : '') })
        ),
        actions
      ));

      if (isPdf && expanded && url) {
        card.appendChild(h('div', { class: 'att-pdf-wrap' },
          h('iframe', { class: 'pdf-frame', src: url })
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
          onclick: (e) => { e.stopPropagation(); lc.remove(); emitChange(); },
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
    $$('h1, h2, h3', el).forEach(hd => {
      if (hd.parentElement !== el) return;
      if (collapse) hd.setAttribute('data-collapsed', 'true');
      else hd.removeAttribute('data-collapsed');
    });
    refreshStructure();
    emitChange();
  }

  /* ---------------- 输入、快捷键与 Markdown 自动转换 ---------------- */
  function onInput(e) {
    if (suppressInput || readOnly) return;
    if (e.inputType === 'historyUndo' || e.inputType === 'historyRedo') {
      // Some editing clients send a non-cancelable history operation.
      if (history) applyHistory(Math.max(0, Math.min(history.entries.length - 1,
        history.index + (e.inputType === 'historyUndo' ? -1 : 1))));
      return;
    }
    if (!el.firstChild) {
      el.innerHTML = '<div><br></div>';
      setCaret(el.firstChild, 0);
    }
    refreshStructure();
    recalcExistingMath();
    checkMathAtCaret();
    checkNoteLinkTrigger();
    emitChange(inputGroup && inputGroup.type === e.inputType ? inputGroup : null);
    inputGroup = null;
  }

  function onKeyDown(e) {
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

    // 数学建议确认
    if (pendingMath && !mathGhost.hidden && (e.key === 'Tab' || e.key === 'Enter')) {
      e.preventDefault();
      acceptMathSuggestion();
      return;
    }

    // 编辑器格式快捷键（对标 Mac / iOS 备忘录）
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
      if (k === 'S') { e.preventDefault(); toggleInline('strikeThrough'); return; }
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

    // 图片选中时按 Delete / Backspace 删除图片
    if (selectedImg && (e.key === 'Backspace' || e.key === 'Delete')) {
      e.preventDefault();
      const next = selectedImg.nextSibling || selectedImg.parentElement;
      selectedImg.remove();
      clearSelectedImg();
      if (next && el.contains(next)) setCaret(next, 0);
      emitChange();
      return;
    }

    // Tab 处理（表格跳转 / 列表缩进 / 制表符）
    if (e.key === 'Tab') {
      const sel = window.getSelection();
      const td = sel.anchorNode && closestInEditor(sel.anchorNode, 'td,th');
      if (td) {
        e.preventDefault();
        moveTableCell(td, e.shiftKey ? -1 : 1);
        return;
      }
      const li = sel.anchorNode && closestInEditor(sel.anchorNode, 'li');
      if (li) {
        e.preventDefault();
        indent(e.shiftKey);
        return;
      }
      e.preventDefault();
      document.execCommand('insertText', false, '    ');
      return;
    }

    // Space：触发行首 Markdown 快捷语法 & 自动链接识别
    if (e.key === ' ') {
      if (tryAutoMarkdownPrefix()) { e.preventDefault(); return; }
      tryAutoUrlBeforeCaret();
    }

    // Enter：标题后自动恢复正文、清单新建项、分隔线快捷语法
    if (e.key === 'Enter' && !e.shiftKey) {
      tryAutoUrlBeforeCaret();
      if (tryAutoHrOrFence()) { e.preventDefault(); return; }
      const sel = window.getSelection();
      if (sel.rangeCount && sel.isCollapsed) {
        const li = closestInEditor(sel.anchorNode, 'ul.checklist > li');
        if (li) {
          e.preventDefault();
          handleChecklistEnter(li, sel.getRangeAt(0));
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
            setCaret(div, 0);
            emitChange();
            return;
          }
        }
      }
    }

    // Backspace：在特殊块行首退回普通正文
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
            convertBlockTag(blk, 'div');
            return;
          }
        }
      }
    }
  }

  function handleChecklistEnter(li, range) {
    const txt = li.textContent.replace(/\u200b/g, '').trim();
    const ul = li.parentElement;
    if (!txt && !li.querySelector('img')) {
      // 空清单项按回车 -> 退出清单变为普通段落
      const div = h('div', null, h('br'));
      if (li.nextElementSibling) {
        const restUl = h('ul', { class: 'checklist' });
        while (li.nextElementSibling) restUl.appendChild(li.nextElementSibling);
        ul.after(div, restUl);
      } else {
        ul.after(div);
      }
      li.remove();
      if (!ul.children.length) ul.remove();
      setCaret(div, 0);
      emitChange();
      return;
    }
    const tail = range.cloneRange();
    tail.selectNodeContents(li);
    tail.setStart(range.endContainer, range.endOffset);
    const frag = tail.extractContents();
    if (!li.textContent.trim() && !li.querySelector('br,img')) li.appendChild(h('br'));
    const newLi = h('li', { 'data-checked': 'false' });
    if (frag.textContent || frag.querySelector('img,br')) newLi.appendChild(frag);
    else newLi.appendChild(h('br'));
    li.after(newLi);
    setCaret(newLi, 0);
    emitChange();
  }

  function tryAutoMarkdownPrefix() {
    const sel = window.getSelection();
    if (!sel.rangeCount || !sel.isCollapsed) return false;
    const r = sel.getRangeAt(0);
    const blk = topBlockOf(r.startContainer);
    if (!blk || blk.tagName === 'UL' || blk.tagName === 'OL' || blk.tagName === 'TABLE') return false;
    const pre = r.cloneRange();
    pre.selectNodeContents(blk);
    pre.setEnd(r.startContainer, r.startOffset);
    const prefix = pre.toString().replace(/\u00a0/g, ' ').replace(/\u200b/g, '');
    const map = {
      '#': () => convertBlockAfterClearingPrefix(blk, pre, 'h1'),
      '##': () => convertBlockAfterClearingPrefix(blk, pre, 'h2'),
      '###': () => convertBlockAfterClearingPrefix(blk, pre, 'h3'),
      '>': () => convertBlockAfterClearingPrefix(blk, pre, 'blockquote'),
      '-': () => convertListAfterClearingPrefix(blk, pre, 'dash'),
      '*': () => convertListAfterClearingPrefix(blk, pre, 'bullet'),
      '+': () => convertListAfterClearingPrefix(blk, pre, 'bullet'),
      '1.': () => convertListAfterClearingPrefix(blk, pre, 'ol'),
      '[]': () => convertListAfterClearingPrefix(blk, pre, 'checklist', false),
      '[ ]': () => convertListAfterClearingPrefix(blk, pre, 'checklist', false),
      '[x]': () => convertListAfterClearingPrefix(blk, pre, 'checklist', true),
      '[X]': () => convertListAfterClearingPrefix(blk, pre, 'checklist', true),
    };
    if (map[prefix]) { map[prefix](); return true; }
    return false;
  }

  function convertBlockAfterClearingPrefix(blk, preRange, style) {
    preRange.deleteContents();
    if (!blk.textContent && !blk.querySelector('br')) blk.appendChild(h('br'));
    convertBlockTag(blk, style);
  }

  function convertListAfterClearingPrefix(blk, preRange, listKind, checked) {
    preRange.deleteContents();
    const ul = listKind === 'ol' ? h('ol') : h('ul', { class: listKind });
    const li = h('li', listKind === 'checklist' ? { 'data-checked': checked ? 'true' : 'false' } : null);
    $$('.sec-fold-gutter', blk).forEach(g => g.remove());
    while (blk.firstChild) li.appendChild(blk.firstChild);
    if (!li.textContent && !li.querySelector('br')) li.appendChild(h('br'));
    ul.appendChild(li);
    blk.replaceWith(ul);
    setCaret(li, 0);
    refreshStructure();
    emitChange();
  }

  function tryAutoHrOrFence() {
    const sel = window.getSelection();
    if (!sel.rangeCount || !sel.isCollapsed) return false;
    const blk = topBlockOf(sel.anchorNode);
    if (!blk || blk.tagName !== 'DIV' || blk.classList.contains('mono')) return false;
    const txt = blk.textContent.trim();
    if (txt === '---' || txt === '***') {
      const hr = h('hr');
      const next = h('div', null, h('br'));
      blk.replaceWith(hr, next);
      setCaret(next, 0);
      emitChange();
      return true;
    }
    if (txt === '```') {
      blk.className = 'mono';
      blk.innerHTML = '<br>';
      setCaret(blk, 0);
      emitChange();
      return true;
    }
    return false;
  }

  function tryAutoUrlBeforeCaret() {
    const sel = window.getSelection();
    if (!sel.rangeCount || !sel.isCollapsed) return;
    const node = sel.anchorNode;
    if (!node || node.nodeType !== 3 || closestInEditor(node, 'a')) return;
    const off = sel.anchorOffset;
    const before = node.nodeValue.slice(0, off);
    const m = before.match(/(https?:\/\/[^\s<>()]+)$/i);
    if (!m) return;
    const url = m[1];
    const start = off - url.length;
    const r = document.createRange();
    r.setStart(node, start);
    r.setEnd(node, off);
    r.deleteContents();
    const a = h('a', { href: url, text: url });
    r.insertNode(a);
    setCaretAfter(a);
  }

  function setCaretAfter(node) {
    const r = document.createRange();
    r.setStartAfter(node);
    r.collapse(true);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(r);
  }

  /* ---------------- 数学备忘录（iOS 18 Math Notes） ---------------- */
  function getEditorLinesBefore(targetBlock) {
    const lines = [];
    for (const child of el.children) {
      if (child === targetBlock) break;
      const clone = child.cloneNode(true);
      $$('.sec-fold-gutter, .math-res', clone).forEach(x => x.remove());
      htmlToText(clone.innerHTML).split('\n').forEach(l => { if (l.trim()) lines.push(l.trim()); });
    }
    return lines;
  }

  function recalcExistingMath() {
    const mathSpans = $$('span.math-res', el);
    if (!mathSpans.length) return;
    const prevLines = [];
    for (const child of el.children) {
      const sp = child.querySelector && child.querySelector('span.math-res');
      if (sp) {
        const clone = child.cloneNode(true);
        $$('.sec-fold-gutter', clone).forEach(x => x.remove());
        const spClone = clone.querySelector('span.math-res');
        if (spClone) {
          // 取 math-res 之前的表达式重新求值
          let exprPart = '';
          (function walk(n) {
            for (let c = n.firstChild; c; c = c.nextSibling) {
              if (c === spClone) return true;
              if (c.nodeType === 3) exprPart += c.nodeValue;
              else if (c.nodeType === 1 && walk(c)) return true;
            }
            return false;
          })(clone);
          const res = MathEval.lineResult(exprPart.trim(), prevLines);
          if (res != null && sp.textContent !== res) sp.textContent = res;
        }
      }
      const c2 = child.cloneNode(true);
      $$('.sec-fold-gutter', c2).forEach(x => x.remove());
      htmlToText(c2.innerHTML).split('\n').forEach(l => { if (l.trim()) prevLines.push(l.trim()); });
    }
  }

  function checkMathAtCaret() {
    hideMathGhost();
    const mode = (Store.settings && Store.settings.mathMode) || 'suggest';
    if (mode === 'off') return;
    const sel = window.getSelection();
    if (!sel.rangeCount || !sel.isCollapsed) return;
    const r = sel.getRangeAt(0);
    const blk = topBlockOf(r.startContainer);
    if (!blk || blk.classList.contains('mono') || blk.querySelector('span.math-res')) return;

    const pre = r.cloneRange();
    pre.selectNodeContents(blk);
    pre.setEnd(r.startContainer, r.startOffset);
    const lineText = pre.toString().replace(/\u200b/g, '').replace(/\u00a0/g, ' ');
    if (!/=\s*$/.test(lineText)) return;

    // 确认光标后没有多余文字
    const post = r.cloneRange();
    post.selectNodeContents(blk);
    post.setStart(r.endContainer, r.endOffset);
    if (post.toString().trim() !== '') return;

    const prevLines = getEditorLinesBefore(blk);
    const res = MathEval.lineResult(lineText, prevLines);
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
    setCaretAfter(space);
    emitChange();
  }

  function hideMathGhost() {
    pendingMath = null;
    if (mathGhost) mathGhost.hidden = true;
  }

  /* ---------------- >> 备忘录与章节快速链接（iOS 17 & iOS 27） ---------------- */
  function checkNoteLinkTrigger() {
    const sel = window.getSelection();
    if (!sel.rangeCount || !sel.isCollapsed) return;
    const node = sel.anchorNode;
    if (!node || node.nodeType !== 3 || closestInEditor(node, 'a')) {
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
    // 本篇章节链接（iOS 27）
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
    // 其他备忘录链接（iOS 17）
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
    setCaretAfter(space);
    emitChange();
  }

  function getHeadingsInCurrentNote() {
    const out = [];
    $$('h1, h2, h3', el).forEach(hd => {
      if (hd.parentElement !== el) return;
      const clone = hd.cloneNode(true);
      $$('.sec-fold-gutter', clone).forEach(g => g.remove());
      const txt = clone.textContent.trim();
      if (txt) out.push({ el: hd, text: txt, level: headingLevel(hd) });
    });
    return out;
  }

  function scrollToSection(secText) {
    const hd = getHeadingsInCurrentNote().find(x => x.text === secText);
    if (!hd) { UI.toast('未找到章节“' + secText + '”'); return; }
    // 如果祖先章节被折叠，先展开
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

  /* ---------------- 点击交互（清单勾选、章节折叠、链接跳转、图片选中） ---------------- */
  function onMouseDown(e) {
    // 折叠箭头点击
    const foldBtn = e.target.closest('.sec-fold-gutter');
    if (foldBtn && el.contains(foldBtn)) {
      e.preventDefault();
      e.stopPropagation();
      toggleHeadingCollapse(foldBtn.parentElement);
      return;
    }
    // 清单圆形复选框点击（li 左侧 26px 勾选区）
    const chkLi = !readOnly && closestInEditor(e.target, 'ul.checklist > li');
    if (chkLi) {
      const rect = chkLi.getBoundingClientRect();
      if (e.clientX - rect.left <= 26) {
        e.preventDefault();
        toggleChecklistItem(chkLi);
        return;
      }
    }
    if (e.target.tagName === 'IMG' && el.contains(e.target)) {
      selectImg(e.target);
    } else {
      clearSelectedImg();
    }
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

  function selectImg(img) {
    clearSelectedImg();
    selectedImg = img;
    img.classList.add('sel');
  }

  function clearSelectedImg() {
    if (selectedImg) selectedImg.classList.remove('sel');
    selectedImg = null;
  }

  /* ---------------- 清单管理 ---------------- */
  function toggleChecklistItem(li) {
    const checked = li.getAttribute('data-checked') !== 'true';
    li.setAttribute('data-checked', checked ? 'true' : 'false');
    if (Store.settings && Store.settings.autoSortChecklist) sortChecklistUl(li.parentElement);
    emitChange();
  }

  function sortChecklistUl(ul) {
    const items = Array.from(ul.children).filter(c => c.tagName === 'LI');
    const unchecked = items.filter(c => c.getAttribute('data-checked') !== 'true');
    const checked = items.filter(c => c.getAttribute('data-checked') === 'true');
    unchecked.concat(checked).forEach(c => ul.appendChild(c));
  }

  function checklistBatch(action) {
    if (readOnly) return;
    const lists = $$('ul.checklist', el);
    if (!lists.length) { UI.toast('当前备忘录中没有清单'); return; }
    lists.forEach(ul => {
      const items = Array.from(ul.children).filter(c => c.tagName === 'LI');
      if (action === 'checkAll') items.forEach(li => li.setAttribute('data-checked', 'true'));
      else if (action === 'uncheckAll') items.forEach(li => li.setAttribute('data-checked', 'false'));
      else if (action === 'deleteChecked') {
        items.filter(li => li.getAttribute('data-checked') === 'true').forEach(li => li.remove());
        if (!ul.children.length) ul.replaceWith(h('div', null, h('br')));
      } else if (action === 'sort') sortChecklistUl(ul);
    });
    emitChange();
  }

  /* ---------------- 格式与段落样式控制 ---------------- */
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

  function convertBlockTag(blk, style) {
    if (!blk || !el.contains(blk)) return;
    $$('.sec-fold-gutter', blk).forEach(g => g.remove());
    let next;
    if (style === 'mono') next = h('div', { class: 'mono' });
    else if (style === 'h1' || style === 'h2' || style === 'h3' || style === 'blockquote') next = h(style);
    else next = h('div');
    while (blk.firstChild) next.appendChild(blk.firstChild);
    if (!next.textContent && !next.querySelector('br,img')) next.appendChild(h('br'));
    blk.replaceWith(next);
    refreshStructure();
    setCaretEnd(next);
    emitChange();
  }

  function setBlockStyle(style) {
    if (readOnly) return;
    el.focus();
    const sel = window.getSelection();
    if (!sel.rangeCount) return;
    const li = closestInEditor(sel.anchorNode, 'li');
    if (li) {
      // 如果在列表中选择标题/正文样式，将该列表项提取为段落块
      const ul = li.parentElement;
      const d = h('div');
      while (li.firstChild) d.appendChild(li.firstChild);
      ul.before(d);
      li.remove();
      if (!ul.children.length) ul.remove();
      convertBlockTag(d, style);
      return;
    }
    const blk = topBlockOf(sel.anchorNode);
    if (blk && blk.tagName !== 'TABLE') convertBlockTag(blk, style);
  }

  function toggleList(kind) {
    if (readOnly) return;
    el.focus();
    const sel = window.getSelection();
    if (!sel.rangeCount) return;
    const li = closestInEditor(sel.anchorNode, 'li');
    if (li && li.parentElement) {
      const parent = li.parentElement;
      const curKind = parent.tagName === 'OL' ? 'ol' : parent.classList.contains('checklist') ? 'checklist' : parent.classList.contains('dash') ? 'dash' : 'bullet';
      if (curKind === kind) {
        // 取消列表 -> 恢复为 div
        const d = h('div');
        while (li.firstChild) d.appendChild(li.firstChild);
        if (!d.firstChild) d.appendChild(h('br'));
        parent.after(d);
        li.remove();
        if (!parent.children.length) parent.remove();
        setCaretEnd(d);
        emitChange();
        return;
      }
      // 切换列表类型
      const newList = kind === 'ol' ? h('ol') : h('ul', { class: kind });
      Array.from(parent.children).forEach(item => {
        if (item.tagName === 'LI') {
          if (kind === 'checklist') { if (!item.hasAttribute('data-checked')) item.setAttribute('data-checked', 'false'); }
          else item.removeAttribute('data-checked');
        }
        newList.appendChild(item);
      });
      parent.replaceWith(newList);
      setCaretEnd(li);
      emitChange();
      return;
    }
    const blk = topBlockOf(sel.anchorNode);
    if (!blk || blk.tagName === 'TABLE') return;
    $$('.sec-fold-gutter', blk).forEach(g => g.remove());
    const listEl = kind === 'ol' ? h('ol') : h('ul', { class: kind });
    const newLi = h('li', kind === 'checklist' ? { 'data-checked': 'false' } : null);
    const hasContent = blk.textContent.trim().length > 0 || !!blk.querySelector('img');
    if (hasContent) {
      while (blk.firstChild) newLi.appendChild(blk.firstChild);
    } else {
      newLi.appendChild(h('br'));
    }
    listEl.appendChild(newLi);
    blk.replaceWith(listEl);
    refreshStructure();
    if (hasContent) setCaretEnd(newLi);
    else setCaret(newLi, 0);
    emitChange();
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
    const sel = window.getSelection();
    if (!sel.rangeCount) return;
    const mk = closestInEditor(sel.anchorNode, 'mark');
    if (mk && (!color || color === 'none' || mk.classList.contains('hl-' + color))) {
      // 移除高亮
      const p = mk.parentNode;
      while (mk.firstChild) p.insertBefore(mk.firstChild, mk);
      p.removeChild(mk);
      p.normalize();
      emitChange();
      return;
    }
    if (!color || color === 'none') return;
    lastHighlightColor = color;
    if (mk) {
      mk.className = 'hl-' + color;
      emitChange();
      return;
    }
    const r = sel.getRangeAt(0);
    if (r.collapsed) return;
    const mark = h('mark', { class: 'hl-' + color });
    try {
      r.surroundContents(mark);
    } catch (e) {
      const frag = r.extractContents();
      mark.appendChild(frag);
      r.insertNode(mark);
    }
    sel.removeAllRanges();
    const nr = document.createRange();
    nr.selectNodeContents(mark);
    sel.addRange(nr);
    emitChange();
  }

  function indent(outdent) {
    if (readOnly) return;
    el.focus();
    const sel = window.getSelection();
    const li = sel.anchorNode && closestInEditor(sel.anchorNode, 'li');
    const parentClass = li && li.parentElement ? li.parentElement.className : '';
    document.execCommand(outdent ? 'outdent' : 'indent', false, null);
    // 保持子列表样式一致
    if (parentClass) {
      const newLi = sel.anchorNode && closestInEditor(sel.anchorNode, 'li');
      if (newLi && newLi.parentElement && newLi.parentElement.tagName === 'UL' && !newLi.parentElement.className) {
        newLi.parentElement.className = parentClass;
      }
    }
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
    setCaret(next, 0);
    emitChange();
  }

  /* ---------------- 格式面板（Aa 弹出框） ---------------- */
  function openFormatPopover(btn) {
    if (readOnly || !currentNote) return;
    const keyboardOpen = document.activeElement === btn && btn.matches(':focus-visible');
    const st = getCurrentFormatState();
    const box = h('div', { class: 'fmt-pop' });

    // 第一行：标题 / 小标题 / 副标题 / 正文 / 等宽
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

    // 第二行：B / I / U / S
    const inlineRow = h('div', { class: 'fmt-row' },
      h('button', { class: 'fmt-btn' + (st.bold ? ' active' : ''), html: '<b>B</b>', 'data-tip': '粗体 (Ctrl+B)', onclick: () => { toggleInline('bold'); openFormatPopover(btn); } }),
      h('button', { class: 'fmt-btn' + (st.italic ? ' active' : ''), html: '<i>I</i>', 'data-tip': '斜体 (Ctrl+I)', onclick: () => { toggleInline('italic'); openFormatPopover(btn); } }),
      h('button', { class: 'fmt-btn' + (st.underline ? ' active' : ''), html: '<u>U</u>', 'data-tip': '下划线 (Ctrl+U)', onclick: () => { toggleInline('underline'); openFormatPopover(btn); } }),
      h('button', { class: 'fmt-btn' + (st.strike ? ' active' : ''), html: '<s>S</s>', 'data-tip': '删除线 (Ctrl+Shift+S)', onclick: () => { toggleInline('strikeThrough'); openFormatPopover(btn); } })
    );

    // 第三行：iOS 18 五色双色调高亮
    const hlRow = h('div', { class: 'hl-dots' },
      h('span', { style: { fontSize: '12px', color: 'var(--text-2)' }, text: '高亮' }),
      h('button', { class: 'hl-dot d-none' + (!st.highlight ? ' active' : ''), text: '无', 'data-tip': '清除高亮', onclick: () => { toggleHighlight('none'); UI.closeMenus(); } }),
      HL_COLORS.map(c => h('button', {
        class: 'hl-dot d-' + c.id + (st.highlight === c.id ? ' active' : ''),
        'data-tip': c.name + '高亮',
        onclick: () => { toggleHighlight(c.id); UI.closeMenus(); },
      }))
    );

    // 第四行：列表、块引用、缩进、分隔线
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

  /* ---------------- 添加链接对话框（网址 / 备忘录 / 本篇章节） ---------------- */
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
      setCaretAfter(a);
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
    if (firstTd) setCaret(firstTd, 0);
    updateTableBarPos();
    emitChange();
  }

  function moveTableCell(td, dir) {
    const tbl = td.closest('table');
    const cells = $$('td,th', tbl);
    const idx = cells.indexOf(td);
    if (idx + dir >= 0 && idx + dir < cells.length) {
      setCaretEnd(cells[idx + dir]);
    } else if (dir > 0) {
      // 在最后一个单元格按 Tab 自动新增一行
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
      setCaret(newTr.children[Math.min(colIdx, newTr.children.length - 1)], 0);
    } else if (op === 'delRow') {
      if (tbody.children.length <= 1) { tbl.remove(); activeTableCell = null; tableBar.hidden = true; emitChange(); return; }
      const nextTr = tr.nextElementSibling || tr.previousElementSibling;
      tr.remove();
      if (nextTr) setCaret(nextTr.children[Math.min(colIdx, nextTr.children.length - 1)], 0);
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
      if (curRow && curRow.children[0]) setCaret(curRow.children[Math.max(0, colIdx - 1)], 0);
    } else if (op === 'delTable') {
      const next = tbl.nextElementSibling || h('div', null, h('br'));
      if (!next.parentNode) tbl.after(next);
      tbl.remove();
      activeTableCell = null;
      tableBar.hidden = true;
      setCaret(next, 0);
    }
    updateTableBarPos();
    emitChange();
  }

  function onSelectionChange() {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || !el.contains(sel.anchorNode) || readOnly) {
      activeTableCell = null;
      if (tableBar) tableBar.hidden = true;
      return;
    }
    rememberSelection();
    const td = closestInEditor(sel.anchorNode, 'td,th');
    activeTableCell = td;
    updateTableBarPos();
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
    const top = r.top - 36 >= sr.top ? (r.top - 36) : Math.min(sr.bottom - 36, r.bottom + 4);
    tableBar.style.left = Math.max(sr.left + 12, Math.min(r.left, window.innerWidth - 360)) + 'px';
    tableBar.style.top = top + 'px';
  }

  /* ---------------- 图片插入、粘贴与拖拽 ---------------- */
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
    const attrs = { src, 'data-file': fileName || '', class: isSketch ? 'img-lg' : 'img-md' };
    if (isSketch) attrs['data-sketch'] = 'true';
    return h('div', null, h('img', attrs));
  }

  function insertImgElement(src, fileName, isSketch) {
    const after = h('div', null, h('br'));
    const sel = window.getSelection();
    const blk = (sel.rangeCount && el.contains(sel.anchorNode) && topBlockOf(sel.anchorNode)) || el.lastElementChild;
    const block = imageBlock(src, fileName, isSketch);
    if (blk) blk.after(block, after);
    else el.append(block, after);
    setCaret(after, 0);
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
      'data-expanded': ext === 'pdf' ? 'true' : 'false',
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
    setCaret(after, 0);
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

  /* ---------------- 内置手绘涂鸦画板 (Sketch Canvas) ---------------- */
  async function openSketchModal(targetImg) {
    const owner = currentNote;
    if (readOnly || !currentNote) return;

    let tool = 'pen'; // pen | marker | eraser | line | rect | arrow
    let color = '#1D1D1F';
    let size = 3.5;
    const undoStack = [];
    const redoStack = [];

    const canvas = h('canvas', { width: '880', height: '480' });
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    if (targetImg && targetImg.src) {
      await new Promise((resolve) => {
        const im = new Image();
        im.crossOrigin = 'anonymous';
        im.onload = () => {
          const scale = Math.min(canvas.width / im.width, canvas.height / im.height, 1);
          const w = im.width * scale, hh = im.height * scale;
          ctx.drawImage(im, (canvas.width - w) / 2, (canvas.height - hh) / 2, w, hh);
          resolve();
        };
        im.onerror = () => resolve();
        im.src = targetImg.src;
      });
    }

    const pushState = () => {
      undoStack.push(ctx.getImageData(0, 0, canvas.width, canvas.height));
      if (undoStack.length > 25) undoStack.shift();
      redoStack.length = 0;
    };
    pushState();

    const toolDefs = [
      { id: 'pen', label: '钢笔' },
      { id: 'marker', label: '马克笔' },
      { id: 'line', label: '直线' },
      { id: 'arrow', label: '箭头' },
      { id: 'rect', label: '矩形' },
      { id: 'eraser', label: '橡皮' },
    ];
    const colors = ['#1D1D1F', '#D70015', '#F58200', '#E0B000', '#159947', '#0066CC', '#7B3FE4'];

    const toolBtns = toolDefs.map(t => h('button', {
      class: 'sk-tool' + (t.id === tool ? ' active' : ''),
      text: t.label,
      onclick: () => { tool = t.id; toolBtns.forEach((b, i) => b.classList.toggle('active', toolDefs[i].id === tool)); },
    }));

    const swatchBtns = colors.map(c => h('button', {
      class: 'sk-swatch' + (c === color ? ' active' : ''),
      style: { background: c },
      onclick: () => {
        color = c;
        if (tool === 'eraser') { tool = 'pen'; toolBtns.forEach((b, i) => b.classList.toggle('active', toolDefs[i].id === tool)); }
        swatchBtns.forEach((b, i) => b.classList.toggle('active', colors[i] === color));
      },
    }));

    const sizeSel = h('select', { style: { width: '72px', height: '28px', fontSize: '12px' } },
      h('option', { value: '2', text: '细线' }),
      h('option', { value: '3.5', text: '中线' }),
      h('option', { value: '7', text: '粗线' })
    );
    sizeSel.value = '3.5';
    sizeSel.onchange = () => { size = Number(sizeSel.value) || 3.5; };

    const doUndo = () => {
      if (undoStack.length <= 1) return;
      redoStack.push(undoStack.pop());
      ctx.putImageData(undoStack[undoStack.length - 1], 0, 0);
    };
    const doRedo = () => {
      if (!redoStack.length) return;
      const st = redoStack.pop();
      undoStack.push(st);
      ctx.putImageData(st, 0, 0);
    };
    const doClear = () => {
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      pushState();
    };

    const bar = h('div', { class: 'sketch-bar' },
      toolBtns,
      h('span', { class: 'tb-sep' }),
      swatchBtns,
      h('span', { class: 'tb-sep' }),
      sizeSel,
      h('div', { class: 'flex1' }),
      h('button', { class: 'sk-tool', text: '撤销', onclick: doUndo }),
      h('button', { class: 'sk-tool', text: '重做', onclick: doRedo }),
      h('button', { class: 'sk-tool', text: '清空', onclick: doClear })
    );

    let drawing = false, sx = 0, sy = 0, baseSnap = null;
    const pt = (ev) => {
      const r = canvas.getBoundingClientRect();
      return { x: (ev.clientX - r.left) * (canvas.width / r.width), y: (ev.clientY - r.top) * (canvas.height / r.height) };
    };

    canvas.addEventListener('pointerdown', (ev) => {
      ev.preventDefault();
      canvas.setPointerCapture(ev.pointerId);
      drawing = true;
      const p = pt(ev);
      sx = p.x; sy = p.y;
      baseSnap = ctx.getImageData(0, 0, canvas.width, canvas.height);
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      if (tool === 'pen' || tool === 'marker' || tool === 'eraser') {
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(sx, sy);
      }
    });

    canvas.addEventListener('pointermove', (ev) => {
      if (!drawing) return;
      const p = pt(ev);
      if (tool === 'pen' || tool === 'eraser') {
        ctx.globalAlpha = 1;
        ctx.strokeStyle = tool === 'eraser' ? '#FFFFFF' : color;
        ctx.lineWidth = tool === 'eraser' ? size * 5 : size;
        ctx.lineTo(p.x, p.y);
        ctx.stroke();
      } else if (tool === 'marker') {
        ctx.putImageData(baseSnap, 0, 0);
        ctx.save();
        ctx.globalAlpha = 0.32;
        ctx.strokeStyle = color;
        ctx.lineWidth = size * 4.5;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.lineTo(p.x, p.y);
        ctx.stroke();
        ctx.restore();
      } else {
        ctx.putImageData(baseSnap, 0, 0);
        ctx.save();
        ctx.strokeStyle = color;
        ctx.lineWidth = size;
        ctx.beginPath();
        if (tool === 'line' || tool === 'arrow') {
          ctx.moveTo(sx, sy);
          ctx.lineTo(p.x, p.y);
          if (tool === 'arrow') {
            const ang = Math.atan2(p.y - sy, p.x - sx);
            const hl = 12 + size * 1.5;
            ctx.moveTo(p.x, p.y);
            ctx.lineTo(p.x - hl * Math.cos(ang - Math.PI / 6), p.y - hl * Math.sin(ang - Math.PI / 6));
            ctx.moveTo(p.x, p.y);
            ctx.lineTo(p.x - hl * Math.cos(ang + Math.PI / 6), p.y - hl * Math.sin(ang + Math.PI / 6));
          }
        } else if (tool === 'rect') {
          ctx.strokeRect(sx, sy, p.x - sx, p.y - sy);
        }
        ctx.stroke();
        ctx.restore();
      }
    });

    const endStroke = () => {
      if (!drawing) return;
      drawing = false;
      try { ctx.restore(); } catch (e) { }
      pushState();
    };
    canvas.addEventListener('pointerup', endStroke);
    canvas.addEventListener('pointercancel', endStroke);

    const body = h('div', { class: 'form-grid' }, bar, h('div', { class: 'sketch-stage' }, canvas));
    const ok = await UI.modal({
      cls: 'sketch-modal',
      title: targetImg ? '编辑手绘涂鸦' : '新建手绘涂鸦',
      body,
      dismissable: false,
      buttons: [
        { label: '取消', value: false },
        { label: targetImg ? '更新涂鸦' : '插入备忘录', primary: true, value: true },
      ],
    });
    if (!ok) return;

    const dataUrl = canvas.toDataURL('image/png');
    const b64 = dataUrl.split(',')[1];
    if (!owner || owner !== currentNote || readOnly) return;
    const saved = await Bridge.call('saveMedia', { ext: 'png', base64: b64, sketch: true, privateMedia: Store.isFolderProtected(owner.folderId) });
    if (owner !== currentNote || readOnly || !saved) return;
    if (targetImg && el.contains(targetImg)) {
      targetImg.src = saved.url;
      targetImg.setAttribute('data-file', saved.fileName);
      targetImg.setAttribute('data-sketch', 'true');
    } else {
      el.focus();
      insertImgElement(saved.url, saved.fileName, true);
    }
    emitChange();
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
    // Stop WebView2 from navigating to a dropped file outside an editable note.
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
    // Attachments are top-level document blocks. Remember their position before
    // reading the files; focus and selection can change while the host saves them.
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
    setCaret(el, before ? Array.prototype.indexOf.call(el.childNodes, before) : el.childNodes.length);
    rememberSelection();
    const after = h('div', null, h('br'));
    const batch = document.createDocumentFragment();
    batch.append(...blocks, after);
    el.insertBefore(batch, before || null);
    refreshStructure();
    setCaret(after, 0);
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
      const isSketch = img.hasAttribute('data-sketch') || (img.getAttribute('data-file') || '').startsWith('sketch_');
      if (isSketch && !readOnly) {
        items.push({ label: '继续编辑涂鸦…', icon: 'sketch', action: () => openSketchModal(img) }, { sep: true });
      }
      items.push(
        { header: '图片显示尺寸' },
        { label: '小图', checked: img.classList.contains('img-sm'), action: () => { img.className = 'img-sm sel'; emitChange(); } },
        { label: '适中', checked: img.classList.contains('img-md'), action: () => { img.className = 'img-md sel'; emitChange(); } },
        { label: '原始宽度', checked: img.classList.contains('img-lg') || (!img.classList.contains('img-sm') && !img.classList.contains('img-md')), action: () => { img.className = 'img-lg sel'; emitChange(); } },
        { sep: true },
        { label: '删除图片', icon: 'trash', danger: true, disabled: readOnly, action: () => { img.remove(); clearSelectedImg(); emitChange(); } }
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

  /* ---------------- 篇内查找与替换 ---------------- */
  function initFindBar() {
    const inp = $('#find-input');
    const repRow = $('#replace-row');
    inp.addEventListener('input', () => runFind(inp.value));
    inp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); stepFind(e.shiftKey ? -1 : 1); }
      else if (e.key === 'Escape') { e.preventDefault(); closeFindBar(); }
    });
    $('#replace-input').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); replaceOne(); }
      else if (e.key === 'Escape') { e.preventDefault(); closeFindBar(); }
    });
    $('#find-prev').innerHTML = icon('chevU');
    $('#find-next').innerHTML = icon('chevD');
    $('#find-prev').onclick = () => stepFind(-1);
    $('#find-next').onclick = () => stepFind(1);
    $('#find-toggle-replace').onclick = () => { repRow.hidden = !repRow.hidden; if (!repRow.hidden) $('#replace-input').focus(); };
    $('#find-done').onclick = () => closeFindBar();
    $('#replace-one').onclick = () => replaceOne();
    $('#replace-all').onclick = () => replaceAll();
  }

  function openFindBar(withReplace, initialQuery) {
    if (!currentNote) return;
    $('#findbar').hidden = false;
    $('#replace-row').hidden = !withReplace || readOnly;
    $('#find-toggle-replace').hidden = readOnly;
    const inp = $('#find-input');
    if (initialQuery != null) inp.value = initialQuery;
    inp.focus();
    inp.select();
    runFind(inp.value);
  }

  function closeFindBar() {
    $('#findbar').hidden = true;
    clearFindHighlights();
    $('#find-count').textContent = '';
  }

  function clearFindHighlights() {
    suppressInput = true;
    $$('span.find-hit', el).forEach(sp => {
      const p = sp.parentNode;
      if (!p) return;
      while (sp.firstChild) p.insertBefore(sp.firstChild, sp);
      p.removeChild(sp);
      p.normalize();
    });
    suppressInput = false;
    findHits = [];
    findIdx = -1;
  }

  function runFind(query) {
    clearFindHighlights();
    const q = (query || '').trim();
    if (!q) { $('#find-count').textContent = ''; return; }
    suppressInput = true;
    const lq = q.toLowerCase();
    const textNodes = [];
    (function collect(node) {
      for (let c = node.firstChild; c; c = c.nextSibling) {
        if (c.nodeType === 3) textNodes.push(c);
        else if (c.nodeType === 1 && !c.classList.contains('sec-fold-gutter')) collect(c);
      }
    })(el);

    for (const tn of textNodes) {
      const val = tn.nodeValue;
      const lower = val.toLowerCase();
      let pos = 0, idx;
      if (lower.indexOf(lq) < 0) continue;
      const frag = document.createDocumentFragment();
      while ((idx = lower.indexOf(lq, pos)) >= 0) {
        if (idx > pos) frag.appendChild(document.createTextNode(val.slice(pos, idx)));
        const sp = h('span', { class: 'find-hit', text: val.slice(idx, idx + q.length) });
        findHits.push(sp);
        frag.appendChild(sp);
        pos = idx + q.length;
      }
      if (pos < val.length) frag.appendChild(document.createTextNode(val.slice(pos)));
      tn.parentNode.replaceChild(frag, tn);
    }
    suppressInput = false;
    if (findHits.length) {
      findIdx = 0;
      highlightCurrentHit();
    } else {
      $('#find-count').textContent = '0 项';
    }
  }

  function highlightCurrentHit() {
    findHits.forEach((sp, i) => sp.classList.toggle('current', i === findIdx));
    if (findHits[findIdx]) {
      // 如果命中点在折叠章节内，自动展开以显示命中位置
      const hiddenParent = findHits[findIdx].closest('.sec-hidden');
      if (hiddenParent) collapseAllSections(false);
      findHits[findIdx].scrollIntoView({ behavior: 'smooth', block: 'center' });
      $('#find-count').textContent = (findIdx + 1) + ' / ' + findHits.length;
    }
  }

  function stepFind(delta) {
    if (!findHits.length) return;
    findIdx = (findIdx + delta + findHits.length) % findHits.length;
    highlightCurrentHit();
  }

  function replaceOne() {
    if (readOnly || !findHits.length || findIdx < 0) return;
    const sp = findHits[findIdx];
    const rep = $('#replace-input').value;
    suppressInput = true;
    sp.replaceWith(document.createTextNode(rep));
    suppressInput = false;
    emitChange();
    const prevIdx = findIdx;
    runFind($('#find-input').value);
    if (findHits.length) {
      findIdx = Math.min(prevIdx, findHits.length - 1);
      highlightCurrentHit();
    }
  }

  function replaceAll() {
    if (readOnly || !findHits.length) return;
    const rep = $('#replace-input').value;
    const n = findHits.length;
    suppressInput = true;
    findHits.forEach(sp => sp.replaceWith(document.createTextNode(rep)));
    suppressInput = false;
    findHits = []; findIdx = -1;
    $('#find-count').textContent = '已替换 ' + n + ' 处';
    emitChange();
  }

  return {
    init,
    load,
    get currentNoteId() { return currentNote && currentNote.id; },
    undo, redo, canUndo, canRedo, clearHistory,
    getCleanHtml,
    finishTransfers: () => Promise.all(pendingTransfers),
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
