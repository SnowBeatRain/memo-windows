/* 共享富文本内核：供主编辑器 (editor.js) 与桌面便利贴 (sticky.js) 共同复用 */
'use strict';

const RichCore = (function () {
  const BLOCK_RE = /^(DIV|P|H[1-6]|UL|OL|BLOCKQUOTE|TABLE|HR|PRE)$/;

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

  function setCaretAfter(node) {
    const r = document.createRange();
    r.setStartAfter(node);
    r.collapse(true);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(r);
  }

  function selectionPoint(root, node, offset) {
    const path = [];
    let cur = node;
    while (cur && cur !== root) {
      if (!cur.parentNode) return null;
      let idx = 0;
      for (let p = cur.previousSibling; p; p = p.previousSibling) idx++;
      path.push(idx);
      cur = cur.parentNode;
    }
    if (cur !== root) return null;
    path.reverse();
    return { path, offset };
  }

  function currentSelection(root) {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || !root.contains(sel.anchorNode)) return null;
    const anchor = selectionPoint(root, sel.anchorNode, sel.anchorOffset);
    if (!anchor) return null;
    if (sel.isCollapsed) return { anchor, focus: anchor };
    if (!root.contains(sel.focusNode)) return null;
    const focus = selectionPoint(root, sel.focusNode, sel.focusOffset);
    return focus ? { anchor, focus } : null;
  }

  function restorePoint(root, point) {
    let node = root;
    for (const index of point.path) {
      if (index < 0 || index >= node.childNodes.length) break;
      node = node.childNodes[index];
    }
    const limit = node.nodeType === 3 ? node.length : node.childNodes.length;
    return [node, Math.min(point.offset, limit)];
  }

  function closestInRoot(root, node, selector) {
    const start = node && (node.nodeType === 3 ? node.parentElement : node);
    if (!start) return null;
    const m = start.closest(selector);
    return (m && root.contains(m)) ? m : null;
  }

  function topBlockOf(root, node, wrapBareText) {
    if (!node) return null;
    if (node === root) {
      const sel = window.getSelection();
      if (sel && sel.rangeCount) {
        const off = Math.min(sel.anchorOffset, Math.max(0, root.childNodes.length - 1));
        const child = root.childNodes[off];
        if (child && child.nodeType === 1 && BLOCK_RE.test(child.tagName)) return child;
      }
      return root.firstElementChild || null;
    }
    if (wrapBareText && node.nodeType === 3 && node.parentNode === root) {
      const d = document.createElement('div');
      const sel = window.getSelection();
      const off = sel && sel.anchorNode === node ? sel.anchorOffset : 0;
      node.replaceWith(d);
      d.appendChild(node);
      if (sel && document.activeElement === root) {
        try { setCaret(node, off); } catch (e) { }
      }
      return d;
    }
    let cur = node.nodeType === 3 ? node.parentNode : node;
    while (cur && cur !== root && cur.parentNode !== root) cur = cur.parentNode;
    return (cur && cur.parentNode === root) ? cur : null;
  }

  function mergeAdjacentLists(root) {
    for (const ch of Array.from(root.children)) {
      if ((ch.tagName === 'UL' || ch.tagName === 'OL') && ch.previousElementSibling) {
        const prev = ch.previousElementSibling;
        if (prev.tagName === ch.tagName && prev.className === ch.className) {
          while (ch.firstChild) prev.appendChild(ch.firstChild);
          ch.remove();
        }
      }
    }
  }

  // Splits a list cleanly in-place around `li` so turning a middle item into a paragraph/heading preserves document order.
  function splitOutList(list, li, replacementNode) {
    const rest = list.cloneNode(false);
    while (li.nextSibling) rest.appendChild(li.nextSibling);
    li.remove();
    list.after(replacementNode);
    if (rest.firstChild) replacementNode.after(rest);
    if (!list.firstChild) list.remove();
  }

  function getCleanHtml(root, opts) {
    return serializeCleanHtml(root, opts);
  }

  function convertBlockTag(root, blk, style, hooks) {
    if (!blk || !root.contains(blk) || blk.tagName === 'TABLE') return null;
    $$('.sec-fold-gutter', blk).forEach(g => g.remove());
    let next;
    if (style === 'mono') next = h('div', { class: 'mono' });
    else if (style === 'h1' || style === 'h2' || style === 'h3' || style === 'blockquote') next = h(style);
    else next = h('div');
    while (blk.firstChild) next.appendChild(blk.firstChild);
    if (!next.textContent && !next.querySelector('br,img')) next.appendChild(h('br'));
    blk.replaceWith(next);
    if (hooks && hooks.refresh) hooks.refresh();
    setCaretEnd(next);
    if (hooks && hooks.emit) hooks.emit();
    return next;
  }

  function toggleList(root, kind, hooks) {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return false;
    const li = closestInRoot(root, sel.anchorNode, 'li');
    if (li && li.parentElement) {
      const parent = li.parentElement;
      const curKind = parent.tagName === 'OL' ? 'ol' : parent.classList.contains('checklist') ? 'checklist' : parent.classList.contains('dash') ? 'dash' : 'bullet';
      if (curKind === kind) {
        const div = h('div');
        while (li.firstChild) div.appendChild(li.firstChild);
        if (!div.firstChild) div.appendChild(h('br'));
        splitOutList(parent, li, div);
        setCaretEnd(div);
        if (hooks && hooks.emit) hooks.emit();
        return true;
      }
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
      if (hooks && hooks.emit) hooks.emit();
      return true;
    }

    const blk = topBlockOf(root, sel.anchorNode, hooks && hooks.wrapBareText);
    if (!blk || blk.tagName === 'TABLE') return false;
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
    if (hooks && hooks.refresh) hooks.refresh();
    if (hasContent) setCaretEnd(newLi);
    else setCaret(newLi, 0);
    if (hooks && hooks.emit) hooks.emit();
    return true;
  }

  function toggleHighlight(root, color, hooks) {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return false;
    const mk = closestInRoot(root, sel.anchorNode, 'mark');
    if (mk && (!color || color === 'none' || mk.classList.contains('hl-' + color))) {
      const p = mk.parentNode;
      while (mk.firstChild) p.insertBefore(mk.firstChild, mk);
      p.removeChild(mk);
      p.normalize();
      if (hooks && hooks.emit) hooks.emit();
      return true;
    }
    if (!color || color === 'none') return false;
    if (mk) {
      mk.className = 'hl-' + color;
      if (hooks && hooks.emit) hooks.emit();
      return true;
    }
    const r = sel.getRangeAt(0);
    if (r.collapsed) return false;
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
    if (hooks && hooks.emit) hooks.emit();
    return true;
  }

  function sortChecklistUl(ul) {
    const items = Array.from(ul.children).filter(c => c.tagName === 'LI');
    const unchecked = items.filter(c => c.getAttribute('data-checked') !== 'true');
    const checked = items.filter(c => c.getAttribute('data-checked') === 'true');
    unchecked.concat(checked).forEach(c => ul.appendChild(c));
  }

  function toggleChecklistItem(li, autoSort) {
    const checked = li.getAttribute('data-checked') !== 'true';
    li.setAttribute('data-checked', checked ? 'true' : 'false');
    if (autoSort && li.parentElement) sortChecklistUl(li.parentElement);
  }

  function indentList(root, outdent) {
    const sel = window.getSelection();
    const li = sel.anchorNode && closestInRoot(root, sel.anchorNode, 'li');
    const parentClass = li && li.parentElement ? li.parentElement.className : '';
    document.execCommand(outdent ? 'outdent' : 'indent', false, null);
    if (parentClass) {
      const newLi = sel.anchorNode && closestInRoot(root, sel.anchorNode, 'li');
      if (newLi && newLi.parentElement && newLi.parentElement.tagName === 'UL' && !newLi.parentElement.className) {
        newLi.parentElement.className = parentClass;
      }
    }
  }

  function tryAutoMarkdownPrefix(root, hooks) {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || !sel.isCollapsed) return false;
    const r = sel.getRangeAt(0);
    const blk = topBlockOf(root, r.startContainer, hooks && hooks.wrapBareText);
    if (!blk || blk.tagName === 'UL' || blk.tagName === 'OL' || blk.tagName === 'TABLE') return false;
    const pre = r.cloneRange();
    pre.selectNodeContents(blk);
    pre.setEnd(r.startContainer, r.startOffset);
    const prefix = pre.toString().replace(/\u00a0/g, ' ').replace(/\u200b/g, '');
    const convertBlock = (style) => {
      pre.deleteContents();
      if (!blk.textContent && !blk.querySelector('br')) blk.appendChild(h('br'));
      convertBlockTag(root, blk, style, hooks);
    };
    const convertList = (listKind, checked) => {
      pre.deleteContents();
      const ul = listKind === 'ol' ? h('ol') : h('ul', { class: listKind });
      const li = h('li', listKind === 'checklist' ? { 'data-checked': checked ? 'true' : 'false' } : null);
      $$('.sec-fold-gutter', blk).forEach(g => g.remove());
      while (blk.firstChild) li.appendChild(blk.firstChild);
      if (!li.textContent && !li.querySelector('br')) li.appendChild(h('br'));
      ul.appendChild(li);
      blk.replaceWith(ul);
      setCaret(li, 0);
      if (hooks && hooks.refresh) hooks.refresh();
      if (hooks && hooks.emit) hooks.emit();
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

  function tryAutoHrOrFence(root, hooks) {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || !sel.isCollapsed) return false;
    const blk = topBlockOf(root, sel.anchorNode, hooks && hooks.wrapBareText);
    if (!blk || blk.tagName !== 'DIV' || blk.classList.contains('mono')) return false;
    const txt = blk.textContent.trim();
    if (txt === '---' || txt === '***') {
      const hr = h('hr');
      const next = h('div', null, h('br'));
      blk.replaceWith(hr, next);
      setCaret(next, 0);
      if (hooks && hooks.emit) hooks.emit();
      return true;
    }
    if (txt === '```') {
      blk.className = 'mono';
      blk.innerHTML = '<br>';
      setCaret(blk, 0);
      if (hooks && hooks.emit) hooks.emit();
      return true;
    }
    return false;
  }

  function tryAutoUrlBeforeCaret(root) {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || !sel.isCollapsed) return false;
    const node = sel.anchorNode;
    if (!node || node.nodeType !== 3 || closestInRoot(root, node, 'a')) return false;
    const off = sel.anchorOffset;
    const before = node.nodeValue.slice(0, off);
    const m = before.match(/(https?:\/\/[^\s<>()]+)$/i);
    if (!m) return false;
    const url = m[1];
    const r = document.createRange();
    r.setStart(node, off - url.length);
    r.setEnd(node, off);
    r.deleteContents();
    const a = h('a', { href: url, text: url });
    r.insertNode(a);
    setCaretAfter(a);
    return true;
  }

  function handleChecklistEnter(li, range, hooks) {
    const txt = li.textContent.replace(/\u200b/g, '').trim();
    const ul = li.parentElement;
    if (!txt && !li.querySelector('img')) {
      const div = h('div', null, h('br'));
      splitOutList(ul, li, div);
      setCaret(div, 0);
      if (hooks && hooks.emit) hooks.emit();
      return true;
    }
    const isChecklist = ul && ul.classList.contains('checklist');
    if (!isChecklist) return false;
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
    if (hooks && hooks.emit) hooks.emit();
    return true;
  }

  // Hydrates empty stored .att-card / .link-card shells in read-only contexts (e.g. history preview & HTML export).
  function renderReadonlyCards(container) {
    $$('.att-card', container).forEach(card => {
      if (card.firstElementChild) return;
      const fn = card.getAttribute('data-file') || '';
      const name = card.getAttribute('data-name') || fn || '附件';
      const size = Number(card.getAttribute('data-size')) || 0;
      const ext = (card.getAttribute('data-ext') || name.split('.').pop() || 'file').toLowerCase();
      const isPdf = ext === 'pdf';
      card.appendChild(h('div', { class: 'att-card-head' },
        h('div', { class: 'att-badge' + (isPdf ? ' is-pdf' : ''), text: (ext || 'FILE').slice(0, 4) }),
        h('div', { class: 'att-info' },
          h('div', { class: 'att-name', text: name }),
          h('div', { class: 'att-sub', text: (isPdf ? 'PDF 文稿' : (ext.toUpperCase() + ' 文件')) + (size ? ' · ' + fmtBytes(size) : '') })
        )
      ));
    });
    $$('.link-card', container).forEach(lc => {
      if (lc.firstElementChild) return;
      const url = lc.getAttribute('data-url') || '';
      const title = lc.getAttribute('data-title') || url;
      const desc = lc.getAttribute('data-desc') || '';
      let host = lc.getAttribute('data-host') || '';
      if (!host) { try { host = new URL(url).hostname; } catch (e) { host = url; } }
      lc.append(
        h('div', { class: 'lc-icon', html: icon('globe') }),
        h('div', { class: 'lc-body' },
          h('div', { class: 'lc-title', text: title }),
          desc ? h('div', { class: 'lc-desc', text: desc }) : null,
          h('div', { class: 'lc-host', text: host })
        )
      );
    });
  }

  return {
    BLOCK_RE,
    setCaret,
    setCaretEnd,
    setCaretAfter,
    selectionPoint,
    currentSelection,
    restorePoint,
    closestInRoot,
    topBlockOf,
    mergeAdjacentLists,
    splitOutList,
    getCleanHtml,
    convertBlockTag,
    toggleList,
    toggleHighlight,
    sortChecklistUl,
    toggleChecklistItem,
    indentList,
    tryAutoMarkdownPrefix,
    tryAutoHrOrFence,
    tryAutoUrlBeforeCaret,
    handleChecklistEnter,
    renderReadonlyCards,
  };
})();
