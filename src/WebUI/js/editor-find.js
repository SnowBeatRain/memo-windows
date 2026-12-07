/* 篇内查找与替换模块（安全跳过不可编辑卡片与数学结果节点） */
'use strict';

const EditorFind = (function () {
  function create(opts) {
    let findHits = [];
    let findIdx = -1;

    function init() {
      const inp = $('#find-input');
      const repRow = $('#replace-row');
      inp.addEventListener('input', () => run(inp.value));
      inp.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); step(e.shiftKey ? -1 : 1); }
        else if (e.key === 'Escape') { e.preventDefault(); close(); }
      });
      $('#replace-input').addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); replaceOne(); }
        else if (e.key === 'Escape') { e.preventDefault(); close(); }
      });
      $('#find-prev').innerHTML = icon('chevU');
      $('#find-next').innerHTML = icon('chevD');
      $('#find-prev').onclick = () => step(-1);
      $('#find-next').onclick = () => step(1);
      $('#find-toggle-replace').onclick = () => { repRow.hidden = !repRow.hidden; if (!repRow.hidden) $('#replace-input').focus(); };
      $('#find-done').onclick = () => close();
      $('#replace-one').onclick = () => replaceOne();
      $('#replace-all').onclick = () => replaceAll();
    }

    function open(withReplace, initialQuery) {
      if (!opts.hasNote()) return;
      const ro = opts.isReadOnly();
      $('#findbar').hidden = false;
      $('#replace-row').hidden = !withReplace || ro;
      $('#find-toggle-replace').hidden = ro;
      const inp = $('#find-input');
      if (initialQuery != null) inp.value = initialQuery;
      inp.focus();
      inp.select();
      run(inp.value);
    }

    function close() {
      $('#findbar').hidden = true;
      clear();
      $('#find-count').textContent = '';
    }

    function clear() {
      const el = opts.getEl();
      if (!el) return;
      opts.setSuppressInput(true);
      $$('span.find-hit', el).forEach(sp => {
        const p = sp.parentNode;
        if (!p) return;
        while (sp.firstChild) p.insertBefore(sp.firstChild, sp);
        p.removeChild(sp);
        p.normalize();
      });
      opts.setSuppressInput(false);
      findHits = [];
      findIdx = -1;
    }

    function run(query) {
      clear();
      const el = opts.getEl();
      const q = (query || '').trim();
      if (!el || !q) { $('#find-count').textContent = ''; return; }
      opts.setSuppressInput(true);
      const lq = q.toLowerCase();
      const textNodes = [];
      (function collect(node) {
        for (let c = node.firstChild; c; c = c.nextSibling) {
          if (c.nodeType === 3) {
            textNodes.push(c);
          } else if (c.nodeType === 1) {
            // Never search or replace inside non-editable rich cards, fold gutters, or computed math spans.
            if (c.getAttribute('contenteditable') === 'false' ||
                c.classList.contains('sec-fold-gutter') ||
                c.classList.contains('att-card') ||
                c.classList.contains('link-card') ||
                c.classList.contains('math-res')) continue;
            collect(c);
          }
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
      opts.setSuppressInput(false);
      if (findHits.length) {
        findIdx = 0;
        highlightCurrent();
      } else {
        $('#find-count').textContent = '0 项';
      }
    }

    function highlightCurrent() {
      findHits.forEach((sp, i) => sp.classList.toggle('current', i === findIdx));
      if (findHits[findIdx]) {
        const hiddenParent = findHits[findIdx].closest('.sec-hidden');
        if (hiddenParent) opts.expandAllSections();
        findHits[findIdx].scrollIntoView({ behavior: 'smooth', block: 'center' });
        $('#find-count').textContent = (findIdx + 1) + ' / ' + findHits.length;
      }
    }

    function step(delta) {
      if (!findHits.length) return;
      findIdx = (findIdx + delta + findHits.length) % findHits.length;
      highlightCurrent();
    }

    function replaceOne() {
      if (opts.isReadOnly() || !findHits.length || findIdx < 0) return;
      const sp = findHits[findIdx];
      const rep = $('#replace-input').value;
      opts.setSuppressInput(true);
      sp.replaceWith(document.createTextNode(rep));
      opts.setSuppressInput(false);
      opts.emitChange();
      const prevIdx = findIdx;
      run($('#find-input').value);
      if (findHits.length) {
        findIdx = Math.min(prevIdx, findHits.length - 1);
        highlightCurrent();
      }
    }

    function replaceAll() {
      if (opts.isReadOnly() || !findHits.length) return;
      const rep = $('#replace-input').value;
      const n = findHits.length;
      opts.setSuppressInput(true);
      findHits.forEach(sp => sp.replaceWith(document.createTextNode(rep)));
      opts.setSuppressInput(false);
      findHits = [];
      findIdx = -1;
      $('#find-count').textContent = '已替换 ' + n + ' 处';
      opts.emitChange();
    }

    return { init, open, close, clear, run };
  }

  return { create };
})();
