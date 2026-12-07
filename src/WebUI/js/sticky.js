/* 桌面便利贴页面：零门槛所见即所得富文本编辑、隐藏式 Markdown 快捷输入、多便签切换与无损 HTML 同步 */
'use strict';
(function () {
  const host = window.chrome && window.chrome.webview;
  const post = msg => { if (host) host.postMessage(msg); };
  const q = s => document.querySelector(s);

  const bar = q('#st-bar');
  const switcherBtn = q('#st-switcher-btn');
  const titleEl = q('#st-title');
  const switcherChev = q('#st-switcher-chev');
  const newBtn = q('#st-new');
  const colorBtn = q('#st-color');
  const pinBtn = q('#st-pin');
  const openBtn = q('#st-open');
  const collapseBtn = q('#st-collapse');

  const ed = q('#st-editor');
  const lockState = q('#st-lock-state');
  const lockMsg = q('#st-lock-msg');
  const unlockOpenBtn = q('#st-unlock-open');
  const drawer = q('#st-drawer');
  const drawerQuery = q('#st-drawer-query');
  const drawerNewBtn = q('#st-drawer-new');
  const drawerList = q('#st-drawer-list');
  const foot = q('#st-foot');
  const tools = q('#st-tools');
  const todoBadge = q('#st-todo-badge');
  const statusEl = q('#st-status');
  const hintEl = q('#st-hint');

  const BLOCK_RE = /^(DIV|P|H[1-6]|UL|OL|BLOCKQUOTE|TABLE|HR|PRE)$/;
  const COLORS = [
    { id: 'butter',   name: '经典暖黄', swatch: '#F5C431' },
    { id: 'paper',    name: '极简纯白', swatch: '#EAE8E1' },
    { id: 'mint',     name: '薄荷清绿', swatch: '#3CB87E' },
    { id: 'sky',      name: '晴空浅蓝', swatch: '#4B96F3' },
    { id: 'lavender', name: '柔雾淡紫', swatch: '#966BE8' },
    { id: 'rose',     name: '樱花浅粉', swatch: '#E86186' },
  ];

  let currentNoteId = null;
  let currentColor = 'butter';
  let currentPinned = false;
  let prevExpanded = false;
  let openingFocusUntil = 0;
  let editable = false;
  let autoSortChecklist = true;
  let composing = false;
  let suppressInput = false;
  let statusTimer = 0;
  let editSeq = 0;
  let lastSentHtml = '';
  let pendingFocusNew = false;
  let allNotes = [];
  let undoStack = [];
  let redoStack = [];
  let lastGroupType = null;
  let lastGroupTime = 0;

  document.execCommand('defaultParagraphSeparator', false, 'div');

  /* ---------------- 图标初始化 ---------------- */
  function initIcons() {
    switcherChev.innerHTML = icon('chevD');
    newBtn.innerHTML = icon('plus');
    pinBtn.innerHTML = icon('pin');
    openBtn.innerHTML = '<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 4.5h5.5V10M19.5 4.5L11 13M10 5.5H6.5a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V14"/></svg>';
    collapseBtn.innerHTML = '<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14"/></svg>';
    q('#st-lock-icon').innerHTML = icon('lock');
    q('#st-drawer-search-ic').innerHTML = icon('search');
    tools.querySelector('[data-action="dash"]').innerHTML = icon('list');
    tools.querySelector('[data-action="checklist"]').innerHTML = icon('checklist');
    tools.querySelector('[data-action="undo"]').innerHTML = icon('undo');
  }

  /* ---------------- 选区与撤销栈 ---------------- */
  function selectionPoint(node, offset) {
    const path = [];
    let cur = node;
    while (cur && cur !== ed) {
      if (!cur.parentNode) return null;
      path.unshift(Array.prototype.indexOf.call(cur.parentNode.childNodes, cur));
      cur = cur.parentNode;
    }
    return cur === ed ? { path, offset } : null;
  }

  function currentSelection() {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || !ed.contains(sel.anchorNode) || !ed.contains(sel.focusNode)) return null;
    const anchor = selectionPoint(sel.anchorNode, sel.anchorOffset);
    const focus = selectionPoint(sel.focusNode, sel.focusOffset);
    return anchor && focus ? { anchor, focus } : null;
  }

  function restorePoint(pt) {
    let node = ed;
    for (const idx of pt.path) {
      if (idx < 0 || idx >= node.childNodes.length) break;
      node = node.childNodes[idx];
    }
    const max = node.nodeType === 3 ? node.length : node.childNodes.length;
    return [node, Math.min(pt.offset, max)];
  }

  function resetHistory(html) {
    undoStack = [{ html: html || '', selection: null }];
    redoStack = [];
    lastGroupType = null;
    updateUndoBtn();
  }

  function pushHistory(html, groupType) {
    if (!undoStack.length) {
      resetHistory(html);
      return;
    }
    if (undoStack[undoStack.length - 1].html === html) return;
    const now = Date.now();
    const sel = currentSelection();
    const merge = groupType && groupType === lastGroupType && undoStack.length > 1 && (now - lastGroupTime < 850);
    if (merge) {
      undoStack[undoStack.length - 1] = { html, selection: sel };
    } else {
      undoStack.push({ html, selection: sel });
      if (undoStack.length > 50) undoStack.shift();
    }
    redoStack = [];
    lastGroupType = groupType || null;
    lastGroupTime = now;
    updateUndoBtn();
  }

  function applyHistoryEntry(entry) {
    if (!entry) return;
    suppressInput = true;
    ed.innerHTML = entry.html || '<div><br></div>';
    hydrateBody();
    suppressInput = false;
    ed.focus();
    if (entry.selection) {
      try {
        window.getSelection().setBaseAndExtent(...restorePoint(entry.selection.anchor), ...restorePoint(entry.selection.focus));
      } catch (e) {
        caretToEnd(ed.lastElementChild || ed);
      }
    } else {
      caretToEnd(ed.lastElementChild || ed);
    }
    lastGroupType = null;
    updateUndoBtn();
    sendCurrentHtml(true);
  }

  function undo() {
    if (!editable || undoStack.length <= 1) return;
    redoStack.push(undoStack.pop());
    applyHistoryEntry(undoStack[undoStack.length - 1]);
  }

  function redo() {
    if (!editable || !redoStack.length) return;
    const entry = redoStack.pop();
    undoStack.push(entry);
    applyHistoryEntry(entry);
  }

  function updateUndoBtn() {
    const btn = tools.querySelector('[data-action="undo"]');
    if (btn) btn.disabled = !editable || undoStack.length <= 1;
  }

  /* ---------------- DOM 工具与清洗 ---------------- */
  function topBlockOf(node) {
    if (!node) return null;
    if (node === ed) {
      const sel = window.getSelection();
      if (sel && sel.rangeCount) {
        const off = Math.min(sel.anchorOffset, Math.max(0, ed.childNodes.length - 1));
        const child = ed.childNodes[off];
        if (child && child.nodeType === 1 && BLOCK_RE.test(child.tagName)) return child;
      }
      return ed.firstElementChild || null;
    }
    if (node.nodeType === 3 && node.parentNode === ed) {
      const d = document.createElement('div');
      const sel = window.getSelection();
      const off = sel && sel.anchorNode === node ? sel.anchorOffset : 0;
      node.replaceWith(d);
      d.appendChild(node);
      if (sel && document.activeElement === ed) {
        try { setCaret(node, off); } catch (e) { }
      }
      return d;
    }
    let cur = node.nodeType === 3 ? node.parentNode : node;
    while (cur && cur !== ed && cur.parentNode !== ed) cur = cur.parentNode;
    return (cur && cur.parentNode === ed) ? cur : null;
  }

  function closestInEd(node, selector) {
    const start = node && (node.nodeType === 3 ? node.parentElement : node);
    if (!start) return null;
    const m = start.closest(selector);
    return (m && ed.contains(m)) ? m : null;
  }

  function setCaret(node, offset) {
    const r = document.createRange();
    r.setStart(node, offset);
    r.collapse(true);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(r);
  }

  function caretToEnd(node) {
    const r = document.createRange();
    r.selectNodeContents(node);
    r.collapse(false);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(r);
  }

  function setCaretAfter(node) {
    const r = document.createRange();
    r.setStartAfter(node);
    r.collapse(true);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(r);
  }

  function wrapBareTopNodes(root) {
    let line = null;
    for (const n of Array.from(root.childNodes)) {
      if (n.nodeType === 1 && BLOCK_RE.test(n.tagName)) { line = null; continue; }
      if (!line) { line = document.createElement('div'); root.insertBefore(line, n); }
      line.appendChild(n);
    }
  }

  function getCleanHtml() {
    const clone = ed.cloneNode(true);
    wrapBareTopNodes(clone);
    for (const g of clone.querySelectorAll('.sec-fold-gutter')) g.remove();
    for (const hidden of clone.querySelectorAll('.sec-hidden')) hidden.classList.remove('sec-hidden');
    for (const selImg of clone.querySelectorAll('img.sel')) selImg.classList.remove('sel');
    for (const c of clone.querySelectorAll('.att-card, .link-card')) {
      c.innerHTML = '';
      c.setAttribute('contenteditable', 'false');
    }
    for (const sp of clone.querySelectorAll('span.find-hit')) {
      const p = sp.parentNode;
      if (!p) continue;
      while (sp.firstChild) p.insertBefore(sp.firstChild, sp);
      p.removeChild(sp);
      p.normalize();
    }
    return clone.innerHTML;
  }

  function hydrateBody() {
    // Merge adjacent identical lists just like main editor.js
    for (const ch of Array.from(ed.children)) {
      if ((ch.tagName === 'UL' || ch.tagName === 'OL') && ch.previousElementSibling) {
        const prev = ch.previousElementSibling;
        if (prev.tagName === ch.tagName && prev.className === ch.className) {
          while (ch.firstChild) prev.appendChild(ch.firstChild);
          ch.remove();
        }
      }
    }
    for (const g of ed.querySelectorAll('.sec-fold-gutter')) g.remove();
    for (const hidden of ed.querySelectorAll('.sec-hidden')) hidden.classList.remove('sec-hidden');
    for (const card of ed.querySelectorAll('.att-card')) {
      card.setAttribute('contenteditable', 'false');
      if (!card.firstElementChild) {
        const name = card.getAttribute('data-name') || card.getAttribute('data-file') || '附件';
        card.innerHTML = '<span class="st-card-ic">' + icon('paperclip') + '</span><span class="st-card-txt">' + esc(name) + '</span>';
      }
    }
    for (const card of ed.querySelectorAll('.link-card')) {
      card.setAttribute('contenteditable', 'false');
      if (!card.firstElementChild) {
        const label = card.getAttribute('data-title') || card.getAttribute('data-url') || '网页链接';
        card.innerHTML = '<span class="st-card-ic">' + icon('globe') + '</span><span class="st-card-txt">' + esc(label) + '</span>';
      }
    }
    updateMetaIndicators();
  }

  let lockedOut = false;

  function updateFooterVisibility() {
    foot.hidden = lockedOut || !drawer.hidden;
  }

  function updateMetaIndicators() {
    const isEmpty = editable && !ed.textContent.trim() && !ed.querySelector('img,li,hr,table,.att-card,.link-card,h1,h2,h3,blockquote,.mono');
    ed.classList.toggle('is-empty', isEmpty);
    const items = ed.querySelectorAll('ul.checklist > li');
    if (items.length > 0) {
      let done = 0;
      for (const li of items) if (li.getAttribute('data-checked') === 'true') done++;
      todoBadge.textContent = done + '/' + items.length;
      todoBadge.hidden = false;
    } else {
      todoBadge.hidden = true;
    }
  }

  function renderHtml(html) {
    suppressInput = true;
    ed.innerHTML = (html && html.trim()) ? html : '<div><br></div>';
    hydrateBody();
    if (editable && !ed.firstElementChild) ed.innerHTML = '<div><br></div>';
    suppressInput = false;
    updateMetaIndicators();
    updateFormatButtons();
  }

  /* ---------------- 同步发送与接收 ---------------- */
  function sendCurrentHtml(skipHistory, groupType) {
    updateMetaIndicators();
    updateFormatButtons();
    if (!editable) return;
    const html = getCleanHtml();
    if (!skipHistory) pushHistory(html, groupType);
    if (html === lastSentHtml && currentNoteId) return;
    lastSentHtml = html;
    const seq = ++editSeq;
    clearTimeout(statusTimer);
    statusEl.classList.remove('fade', 'error');
    statusEl.textContent = '保存中…';
    post({ type: 'editHtml', noteId: currentNoteId, html, seq });
  }

  function applyColor(color) {
    currentColor = COLORS.some(c => c.id === color) ? color : 'butter';
    document.documentElement.setAttribute('data-sticky-color', currentColor);
  }

  function updatePinState(pinned) {
    currentPinned = !!pinned;
    pinBtn.classList.toggle('active', currentPinned);
    pinBtn.setAttribute('aria-pressed', String(currentPinned));
    pinBtn.setAttribute('data-tip', currentPinned ? '取消固定前端（恢复自动贴边）' : '固定在屏幕前端');
  }

  function onState(m) {
    autoSortChecklist = m.autoSortChecklist !== false;
    updatePinState(m.pinned);
    if (Array.isArray(m.notes)) {
      allNotes = m.notes;
      if (!drawer.hidden) renderDrawerList();
    }

    const n = m.note || {};
    const prevNoteId = currentNoteId;
    const nextId = n.id || null;
    const switchedNote = nextId !== prevNoteId;
    currentNoteId = nextId;

    applyColor(n.color || 'butter');
    titleEl.textContent = n.title || '桌面便利贴';

    const lockedBlocked = !!m.sealed || !!n.lockedBlocked;
    lockedOut = lockedBlocked;
    editable = !lockedBlocked && n.editable !== false;
    ed.contentEditable = editable ? 'true' : 'false';
    ed.classList.toggle('readonly', !editable);
    lockState.hidden = !lockedBlocked;
    if (lockedBlocked) lockMsg.textContent = n.hint || '已锁定，请先在备忘录中解锁';
    updateFooterVisibility();
    hintEl.textContent = (!lockedBlocked && n.hint) ? n.hint : '';
    hintEl.hidden = !hintEl.textContent;

    if (!lockedBlocked) {
      const incoming = n.html || '';
      const ackSeq = typeof n.ackSeq === 'number' ? n.ackSeq : -1;
      const createdFromHere = switchedNote && prevNoteId === null && nextId !== null && ackSeq > 0;
      if (createdFromHere) {
        lastSentHtml = incoming;
        if (ackSeq >= editSeq && incoming !== getCleanHtml()) {
          renderHtml(incoming);
          resetHistory(getCleanHtml());
        }
      } else if (switchedNote) {
        lastSentHtml = incoming;
        renderHtml(incoming);
        resetHistory(getCleanHtml());
        if (pendingFocusNew) {
          pendingFocusNew = false;
          setTimeout(() => {
            if (!editable) return;
            ed.focus();
            const first = ed.firstElementChild;
            if (first) setCaret(first, 0);
          }, 20);
        }
      } else if (ackSeq < editSeq && document.activeElement === ed) {
        // Newer local edits are still in flight; keep local DOM untouched.
      } else if (incoming !== lastSentHtml) {
        lastSentHtml = incoming;
        renderHtml(incoming);
        if (!undoStack.length || undoStack[undoStack.length - 1].html !== getCleanHtml()) {
          pushHistory(getCleanHtml(), null);
        }
      }
    }
    updateUndoBtn();
  }

  function onStatus(saved) {
    clearTimeout(statusTimer);
    statusEl.classList.remove('fade');
    statusEl.classList.toggle('error', !saved);
    statusEl.textContent = saved ? '已保存' : '保存失败';
    if (saved) statusTimer = setTimeout(() => statusEl.classList.add('fade'), 1500);
  }

  /* ---------------- 格式控制（与主编辑器一致） ---------------- */
  function updateFormatButtons() {
    const sel = window.getSelection();
    const inEd = sel && sel.rangeCount && ed.contains(sel.anchorNode);
    let isHeading = false, isBold = false, isHl = false, listKind = null;
    if (inEd) {
      const blk = topBlockOf(sel.anchorNode);
      if (blk && /^H[1-3]$/.test(blk.tagName)) isHeading = true;
      try {
        isBold = !!closestInEd(sel.anchorNode, 'b, strong') || (!isHeading && document.queryCommandState('bold'));
      } catch (e) { }
      isHl = !!closestInEd(sel.anchorNode, 'mark');
      const li = closestInEd(sel.anchorNode, 'li');
      if (li && li.parentElement) {
        const p = li.parentElement;
        listKind = p.tagName === 'OL' ? 'ol' : p.classList.contains('checklist') ? 'checklist' : 'dash';
      }
    }
    tools.querySelector('[data-action="h1"]').classList.toggle('active', isHeading && !listKind);
    tools.querySelector('[data-action="bold"]').classList.toggle('active', isBold);
    tools.querySelector('[data-action="highlight"]').classList.toggle('active', isHl);
    tools.querySelector('[data-action="dash"]').classList.toggle('active', listKind === 'dash');
    tools.querySelector('[data-action="checklist"]').classList.toggle('active', listKind === 'checklist');
    updateUndoBtn();
  }

  function ensureSelectionInEd() {
    if (document.activeElement !== ed) {
      ed.focus();
      caretToEnd(ed.lastElementChild || ed);
    }
    const sel = window.getSelection();
    if (!sel.rangeCount || !ed.contains(sel.anchorNode)) {
      caretToEnd(ed.lastElementChild || ed);
    }
  }

  function convertBlockTag(blk, tag) {
    if (!blk || !ed.contains(blk) || blk.tagName === 'TABLE') return;
    const next = document.createElement(tag === 'mono' ? 'div' : tag);
    if (tag === 'mono') next.className = 'mono';
    while (blk.firstChild) next.appendChild(blk.firstChild);
    if (!next.textContent && !next.querySelector('br,img')) next.appendChild(document.createElement('br'));
    blk.replaceWith(next);
    caretToEnd(next);
    sendCurrentHtml(false);
  }

  function toggleHeading() {
    if (!editable) return;
    ensureSelectionInEd();
    const sel = window.getSelection();
    const li = closestInEd(sel.anchorNode, 'li');
    if (li) {
      const ul = li.parentElement;
      const h1 = document.createElement('h1');
      while (li.firstChild) h1.appendChild(li.firstChild);
      if (!h1.firstChild) h1.appendChild(document.createElement('br'));
      splitOutList(ul, li, h1);
      caretToEnd(h1);
      sendCurrentHtml(false);
      return;
    }
    const blk = topBlockOf(sel.anchorNode);
    if (!blk || blk.tagName === 'TABLE') return;
    convertBlockTag(blk, /^H[1-3]$/.test(blk.tagName) ? 'div' : 'h1');
  }

  function toggleBold() {
    if (!editable) return;
    ensureSelectionInEd();
    document.execCommand('bold', false, null);
    sendCurrentHtml(false);
  }

  function toggleHighlight() {
    if (!editable) return;
    ensureSelectionInEd();
    const sel = window.getSelection();
    if (!sel.rangeCount) return;
    const mk = closestInEd(sel.anchorNode, 'mark');
    if (mk) {
      const p = mk.parentNode;
      while (mk.firstChild) p.insertBefore(mk.firstChild, mk);
      p.removeChild(mk);
      p.normalize();
      sendCurrentHtml(false);
      return;
    }
    const r = sel.getRangeAt(0);
    if (r.collapsed) return;
    const mark = h('mark', { class: 'hl-orange' });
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
    sendCurrentHtml(false);
  }

  function splitOutList(list, li, node) {
    const rest = list.cloneNode(false);
    while (li.nextSibling) rest.appendChild(li.nextSibling);
    li.remove();
    list.after(node);
    if (rest.firstChild) node.after(rest);
    if (!list.firstChild) list.remove();
  }

  function toggleList(kind) {
    if (!editable) return;
    ensureSelectionInEd();
    const sel = window.getSelection();
    const li = closestInEd(sel.anchorNode, 'li');
    if (li && li.parentElement) {
      const parent = li.parentElement;
      const curKind = parent.tagName === 'OL' ? 'ol' : parent.classList.contains('checklist') ? 'checklist' : parent.classList.contains('dash') ? 'dash' : 'bullet';
      if (curKind === kind) {
        const div = document.createElement('div');
        while (li.firstChild) div.appendChild(li.firstChild);
        if (!div.firstChild) div.appendChild(document.createElement('br'));
        splitOutList(parent, li, div);
        caretToEnd(div);
        sendCurrentHtml(false);
        return;
      }
      const newList = kind === 'ol' ? document.createElement('ol') : h('ul', { class: kind });
      for (const item of Array.from(parent.children)) {
        if (item.tagName === 'LI') {
          if (kind === 'checklist') { if (!item.hasAttribute('data-checked')) item.setAttribute('data-checked', 'false'); }
          else item.removeAttribute('data-checked');
        }
        newList.appendChild(item);
      }
      parent.replaceWith(newList);
      caretToEnd(li);
      sendCurrentHtml(false);
      return;
    }
    const blk = topBlockOf(sel.anchorNode);
    if (!blk || blk.tagName === 'TABLE') return;
    const ul = kind === 'ol' ? document.createElement('ol') : h('ul', { class: kind });
    const newLi = h('li', kind === 'checklist' ? { 'data-checked': 'false' } : null);
    const hasContent = blk.textContent.trim().length > 0 || !!blk.querySelector('img');
    if (hasContent) {
      while (blk.firstChild) newLi.appendChild(blk.firstChild);
    } else {
      newLi.appendChild(document.createElement('br'));
    }
    ul.appendChild(newLi);
    blk.replaceWith(ul);
    hydrateBody();
    if (hasContent) caretToEnd(newLi); else setCaret(newLi, 0);
    sendCurrentHtml(false);
  }

  function sortChecklistUl(ul) {
    const items = Array.from(ul.children).filter(c => c.tagName === 'LI');
    const unchecked = items.filter(c => c.getAttribute('data-checked') !== 'true');
    const checked = items.filter(c => c.getAttribute('data-checked') === 'true');
    unchecked.concat(checked).forEach(c => ul.appendChild(c));
  }

  function toggleChecklistItem(li) {
    const checked = li.getAttribute('data-checked') !== 'true';
    li.setAttribute('data-checked', checked ? 'true' : 'false');
    if (autoSortChecklist && li.parentElement) sortChecklistUl(li.parentElement);
    sendCurrentHtml(false);
  }

  function indentList(outdent) {
    if (!editable) return;
    const sel = window.getSelection();
    const li = sel.anchorNode && closestInEd(sel.anchorNode, 'li');
    const parentClass = li && li.parentElement ? li.parentElement.className : '';
    document.execCommand(outdent ? 'outdent' : 'indent', false, null);
    if (parentClass) {
      const newLi = sel.anchorNode && closestInEd(sel.anchorNode, 'li');
      if (newLi && newLi.parentElement && newLi.parentElement.tagName === 'UL' && !newLi.parentElement.className) {
        newLi.parentElement.className = parentClass;
      }
    }
    sendCurrentHtml(false);
  }

  /* ---------------- 键盘与隐式 Markdown 快捷输入 ---------------- */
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
    const convertBlock = (tag) => {
      pre.deleteContents();
      if (!blk.textContent && !blk.querySelector('br')) blk.appendChild(document.createElement('br'));
      convertBlockTag(blk, tag);
    };
    const convertList = (kind, checked) => {
      pre.deleteContents();
      const ul = kind === 'ol' ? document.createElement('ol') : h('ul', { class: kind });
      const li = h('li', kind === 'checklist' ? { 'data-checked': checked ? 'true' : 'false' } : null);
      while (blk.firstChild) li.appendChild(blk.firstChild);
      if (!li.textContent && !li.querySelector('br')) li.appendChild(document.createElement('br'));
      ul.appendChild(li);
      blk.replaceWith(ul);
      setCaret(li, 0);
      hydrateBody();
      sendCurrentHtml(false);
    };
    const map = {
      '#': () => convertBlock('h1'),
      '##': () => convertBlock('h2'),
      '###': () => convertBlock('h3'),
      '>': () => convertBlock('blockquote'),
      '-': () => convertList('dash'),
      '*': () => convertList('bullet'),
      '+': () => convertList('bullet'),
      '1.': () => convertList('ol'),
      '[]': () => convertList('checklist', false),
      '[ ]': () => convertList('checklist', false),
      '[x]': () => convertList('checklist', true),
      '[X]': () => convertList('checklist', true),
    };
    if (map[prefix]) { map[prefix](); return true; }
    return false;
  }

  function tryAutoHrOrFence() {
    const sel = window.getSelection();
    if (!sel.rangeCount || !sel.isCollapsed) return false;
    const blk = topBlockOf(sel.anchorNode);
    if (!blk || blk.tagName !== 'DIV' || blk.classList.contains('mono')) return false;
    const txt = blk.textContent.trim();
    if (txt === '---' || txt === '***') {
      const hr = document.createElement('hr');
      const next = h('div', null, h('br'));
      blk.replaceWith(hr, next);
      setCaret(next, 0);
      sendCurrentHtml(false);
      return true;
    }
    if (txt === '```') {
      blk.className = 'mono';
      blk.innerHTML = '<br>';
      setCaret(blk, 0);
      sendCurrentHtml(false);
      return true;
    }
    return false;
  }

  function tryAutoUrlBeforeCaret() {
    const sel = window.getSelection();
    if (!sel.rangeCount || !sel.isCollapsed) return;
    const node = sel.anchorNode;
    if (!node || node.nodeType !== 3 || closestInEd(node, 'a')) return;
    const off = sel.anchorOffset;
    const before = node.nodeValue.slice(0, off);
    const m = before.match(/(https?:\/\/[^\s<>()]+)$/i);
    if (!m) return;
    const url = m[1];
    const r = document.createRange();
    r.setStart(node, off - url.length);
    r.setEnd(node, off);
    r.deleteContents();
    const a = h('a', { href: url, text: url });
    r.insertNode(a);
    setCaretAfter(a);
  }

  function handleListEnter(li, range) {
    const txt = li.textContent.replace(/\u200b/g, '').trim();
    const ul = li.parentElement;
    if (!txt && !li.querySelector('img')) {
      const div = h('div', null, h('br'));
      splitOutList(ul, li, div);
      setCaret(div, 0);
      sendCurrentHtml(false);
      return;
    }
    const isChecklist = ul && ul.classList.contains('checklist');
    if (!isChecklist) return false;
    const tail = range.cloneRange();
    tail.selectNodeContents(li);
    tail.setStart(range.endContainer, range.endOffset);
    const frag = tail.extractContents();
    if (!li.textContent.trim() && !li.querySelector('br,img')) li.appendChild(document.createElement('br'));
    const newLi = h('li', { 'data-checked': 'false' });
    if (frag.textContent || frag.querySelector('img,br')) newLi.appendChild(frag);
    else newLi.appendChild(document.createElement('br'));
    li.after(newLi);
    setCaret(newLi, 0);
    sendCurrentHtml(false);
    return true;
  }

  /* ---------------- 便利贴列表抽屉 & 颜色面板 ---------------- */
  function openDrawer(open) {
    const show = open == null ? drawer.hidden : !!open;
    drawer.hidden = !show;
    switcherBtn.setAttribute('aria-expanded', String(show));
    updateFooterVisibility();
    if (show) {
      post({ type: 'activate' });
      drawerQuery.value = '';
      renderDrawerList();
      setTimeout(() => drawerQuery.focus(), 10);
    }
  }

  function renderDrawerList() {
    const query = (drawerQuery.value || '').trim().toLowerCase();
    const filtered = allNotes.filter(n => !query ||
      (n.title || '').toLowerCase().includes(query) ||
      (n.preview || '').toLowerCase().includes(query));
    const pinnedList = filtered.filter(n => n.pinned);
    const otherList = filtered.filter(n => !n.pinned);

    drawerList.replaceChildren();
    if (!filtered.length) {
      drawerList.appendChild(h('div', { class: 'st-drawer-empty', text: query ? '没有匹配的备忘录' : '暂无其他备忘录' }));
      return;
    }

    const appendSection = (label, items, canUnpin) => {
      if (!items.length) return;
      drawerList.appendChild(h('div', { class: 'st-drawer-sec', text: label }));
      for (const n of items) {
        const col = COLORS.find(c => c.id === n.color) || COLORS[0];
        const isCur = n.id === currentNoteId;
        const row = h('div', {
          class: 'st-drawer-item' + (isCur ? ' active' : ''),
          onclick: () => {
            openDrawer(false);
            post({ type: 'selectNote', noteId: n.id });
          },
        },
          h('span', { class: 'st-di-dot', style: { background: col.swatch } }),
          h('div', { class: 'st-di-body' },
            h('div', { class: 'st-di-title', text: n.title || '新备忘录' }),
            h('div', { class: 'st-di-prev', text: n.preview || '无附加文本' })
          ),
          n.todoTotal > 0 ? h('span', { class: 'st-di-badge', text: n.todoDone + '/' + n.todoTotal }) : null,
          canUnpin ? h('button', {
            type: 'button',
            class: 'st-di-unpin',
            html: icon('x'),
            'data-tip': '从桌面便利贴移除',
            onclick: e => {
              e.stopPropagation();
              post({ type: 'unpinNote', noteId: n.id });
            },
          }) : null
        );
        drawerList.appendChild(row);
      }
    };

    appendSection('已钉在桌面', pinnedList, true);
    appendSection('备忘录库', otherList, false);
  }

  function openColorPopover() {
    const pop = h('div', { class: 'st-color-pop' });
    for (const c of COLORS) {
      pop.appendChild(h('button', {
        type: 'button',
        class: 'st-swatch' + (c.id === currentColor ? ' active' : ''),
        style: { background: c.swatch },
        'aria-label': c.name,
        'data-tip': c.name,
        onclick: () => {
          applyColor(c.id);
          UI.closeMenus(0);
          post({ type: 'setColor', noteId: currentNoteId, color: c.id });
        },
      }));
    }
    UI.popover(pop, colorBtn, { cls: 'st-color-menu', alignRight: true });
  }

  /* ---------------- 事件绑定 ---------------- */
  function bindEvents() {
    for (const btn of tools.querySelectorAll('button[data-action]')) {
      btn.addEventListener('mousedown', e => e.preventDefault());
      btn.addEventListener('click', () => {
        const act = btn.dataset.action;
        if (act === 'h1') toggleHeading();
        else if (act === 'bold') toggleBold();
        else if (act === 'highlight') toggleHighlight();
        else if (act === 'dash') toggleList('dash');
        else if (act === 'checklist') toggleList('checklist');
        else if (act === 'undo') undo();
      });
    }

    ed.addEventListener('beforeinput', e => {
      if (e.inputType === 'historyUndo' || e.inputType === 'historyRedo') {
        if (e.cancelable) {
          e.preventDefault();
          if (e.inputType === 'historyUndo') undo(); else redo();
        }
      }
    });

    ed.addEventListener('mousedown', e => {
      const li = e.target.closest && e.target.closest('ul.checklist > li');
      if (editable && li && e.clientX - li.getBoundingClientRect().left <= 26) {
        e.preventDefault();
        toggleChecklistItem(li);
        return;
      }
      if (editable && e.target === ed) {
        const last = ed.lastElementChild;
        if (last && e.clientY > last.getBoundingClientRect().bottom) {
          e.preventDefault();
          ed.focus();
          if (last.tagName === 'TABLE' || last.tagName === 'HR') {
            const d = h('div', null, h('br'));
            ed.appendChild(d);
            setCaret(d, 0);
          } else {
            caretToEnd(last);
          }
        }
      }
    });

    ed.addEventListener('click', e => {
      const card = e.target.closest && e.target.closest('.att-card, .link-card');
      if (card) {
        e.preventDefault();
        if (card.classList.contains('link-card')) {
          const u = card.getAttribute('data-url');
          if (u) post({ type: 'openExternal', url: u });
        } else {
          post({ type: 'open', noteId: currentNoteId });
        }
        return;
      }
      const a = e.target.closest && e.target.closest('a');
      if (a) {
        e.preventDefault();
        const linkedId = a.getAttribute('data-note-id') || ((a.getAttribute('href') || '').startsWith('#note:') ? a.getAttribute('href').slice(6) : '');
        const href = a.getAttribute('href') || '';
        if (linkedId) post({ type: 'open', noteId: linkedId });
        else if (/^(https?:|mailto:)/i.test(href)) post({ type: 'openExternal', url: href });
        else post({ type: 'open', noteId: currentNoteId });
      }
    });

    ed.addEventListener('keydown', e => {
      if (!editable || e.isComposing) return;
      const mod = e.ctrlKey || e.metaKey;
      if (mod && !e.altKey) {
        const k = e.key.toLowerCase();
        if (k === 'z' || (k === 'y' && !e.shiftKey)) {
          e.preventDefault();
          if (k === 'y' || e.shiftKey) redo(); else undo();
          return;
        }
        if (e.shiftKey) {
          const uk = e.key.toUpperCase();
          if (uk === 'T') { e.preventDefault(); toggleHeading(); return; }
          if (uk === 'L') { e.preventDefault(); toggleList('checklist'); return; }
          if (uk === '7' || e.code === 'Digit7') { e.preventDefault(); toggleList('bullet'); return; }
          if (uk === '8' || e.code === 'Digit8') { e.preventDefault(); toggleList('dash'); return; }
          if (uk === '9' || e.code === 'Digit9') { e.preventDefault(); toggleList('ol'); return; }
          if (uk === 'E') { e.preventDefault(); toggleHighlight(); return; }
        } else {
          if (k === 'b') { e.preventDefault(); toggleBold(); return; }
        }
      }

      if (e.key === 'Tab') {
        const sel = window.getSelection();
        if (sel.anchorNode && closestInEd(sel.anchorNode, 'li')) {
          e.preventDefault();
          indentList(e.shiftKey);
          return;
        }
        e.preventDefault();
        document.execCommand('insertText', false, '    ');
        return;
      }

      if (e.key === ' ') {
        if (tryAutoMarkdownPrefix()) { e.preventDefault(); return; }
        tryAutoUrlBeforeCaret();
      }

      if (e.key === 'Enter' && !e.shiftKey) {
        tryAutoUrlBeforeCaret();
        if (tryAutoHrOrFence()) { e.preventDefault(); return; }
        const sel = window.getSelection();
        if (sel.rangeCount && sel.isCollapsed) {
          const li = closestInEd(sel.anchorNode, 'li');
          if (li && handleListEnter(li, sel.getRangeAt(0)) !== false) {
            e.preventDefault();
            return;
          }
          const hd = closestInEd(sel.anchorNode, 'h1, h2, h3');
          if (hd && hd.parentElement === ed) {
            const r = sel.getRangeAt(0);
            const tail = r.cloneRange();
            tail.selectNodeContents(hd);
            tail.setStart(r.endContainer, r.endOffset);
            if (tail.toString().trim() === '') {
              e.preventDefault();
              const div = h('div', null, h('br'));
              hd.after(div);
              setCaret(div, 0);
              sendCurrentHtml(false);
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
          if (blk && (/^H[1-3]$/.test(blk.tagName) || blk.tagName === 'BLOCKQUOTE' || blk.classList.contains('mono'))) {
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
    });

    ed.addEventListener('paste', e => {
      if (!editable) return;
      const cd = e.clipboardData;
      if (!cd) return;
      const html = cd.getData('text/html');
      if (html) {
        e.preventDefault();
        document.execCommand('insertHTML', false, sanitizeHtml(html));
        hydrateBody();
        sendCurrentHtml(false);
        return;
      }
      const text = cd.getData('text/plain');
      if (text) {
        e.preventDefault();
        document.execCommand('insertText', false, text);
      }
    });

    ed.addEventListener('drop', e => e.preventDefault());
    ed.addEventListener('compositionstart', () => { composing = true; });
    ed.addEventListener('compositionend', () => {
      composing = false;
      sendCurrentHtml(false, 'composition');
    });
    ed.addEventListener('input', e => {
      if (suppressInput || !editable) return;
      if (!ed.firstChild) {
        ed.innerHTML = '<div><br></div>';
        setCaret(ed.firstChild, 0);
      }
      hydrateBody();
      if (!composing) {
        const g = (e.inputType === 'insertText' || e.inputType === 'deleteContentBackward') ? e.inputType : null;
        sendCurrentHtml(false, g);
      }
    });

    document.addEventListener('selectionchange', () => {
      if (document.activeElement === ed) updateFormatButtons();
    });

    // Header actions
    switcherBtn.addEventListener('click', () => openDrawer());
    drawerQuery.addEventListener('input', () => renderDrawerList());
    drawerQuery.addEventListener('keydown', e => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); openDrawer(false); }
    });

    const triggerNew = () => {
      openDrawer(false);
      pendingFocusNew = true;
      post({ type: 'activate' });
      post({ type: 'createNote', color: currentColor });
    };
    newBtn.addEventListener('click', triggerNew);
    drawerNewBtn.addEventListener('click', triggerNew);

    colorBtn.addEventListener('click', e => {
      e.stopPropagation();
      openColorPopover();
    });
    pinBtn.addEventListener('click', () => {
      post({ type: 'togglePinOnTop', pinned: !currentPinned });
    });
    openBtn.addEventListener('click', () => post({ type: 'open', noteId: currentNoteId }));
    unlockOpenBtn.addEventListener('click', () => post({ type: 'open', noteId: currentNoteId }));
    collapseBtn.addEventListener('click', () => post({ type: 'dismiss' }));

    // Drag header & resize edges
    bar.addEventListener('mousedown', e => {
      if (e.button !== 0 || e.target.closest('button')) return;
      e.preventDefault();
      post({ type: 'dragStart' });
    });
    for (const handle of document.querySelectorAll('.st-resize[data-dir]')) {
      handle.addEventListener('mousedown', e => {
        if (e.button !== 0) return;
        e.preventDefault();
        post({ type: 'resizeStart', dir: handle.dataset.dir });
      });
    }
    window.addEventListener('mouseup', () => {
      post({ type: 'dragEnd' });
      post({ type: 'resizeEnd' });
    });

    document.addEventListener('keydown', e => {
      if (e.key === 'Tab') openingFocusUntil = 0;
      if (e.key === 'Escape' && !composing) {
        e.preventDefault();
        if (UI.isMenuOpen()) { UI.closeMenus(0); return; }
        if (!drawer.hidden) { openDrawer(false); return; }
        ed.blur();
        post({ type: 'escape' });
      }
    });
    switcherBtn.addEventListener('focus', () => {
      if (Date.now() > openingFocusUntil) return;
      openingFocusUntil = 0;
      if (editable && drawer.hidden) ed.focus({ preventScroll: true });
      else switcherBtn.blur();
    });
    document.addEventListener('contextmenu', e => { if (!ed.contains(e.target)) e.preventDefault(); });
  }

  if (host) {
    host.addEventListener('message', ev => {
      const m = ev.data;
      if (!m || typeof m !== 'object') return;
      if (m.type === 'theme') document.documentElement.setAttribute('data-theme', m.dark ? 'dark' : 'light');
      else if (m.type === 'state') onState(m);
      else if (m.type === 'status') onStatus(!!m.saved);
      else if (m.type === 'viewState') {
        updatePinState(!!m.pinned);
        const exp = !!m.expanded;
        if (exp && !prevExpanded) {
          openingFocusUntil = Date.now() + 300;
          if (editable && drawer.hidden) ed.focus({ preventScroll: true });
          else if (document.activeElement && document.activeElement.closest('.st-bar')) document.activeElement.blur();
        }
        prevExpanded = exp;
      }
    });
  }

  initIcons();
  bindEvents();
  post({ type: 'ready' });
})();
