/* 导入导出、历史版本预览（含卡片水合）与备忘录统计信息 */
'use strict';

const NoteExportHistory = (function () {
  function create(ctx) {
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
        const renderedBody = await buildSelfContainedExportHtml(html);
        const doc = '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><title>' + esc(note.title) +
          '</title><style>body{font-family:-apple-system,"Microsoft YaHei UI",sans-serif;max-width:740px;margin:32px auto;padding:0 20px;line-height:1.68;color:#2b2e2a;background:#f8f5eb}' +
          'table{border-collapse:collapse}td,th{border:1px solid #d6d0c0;padding:6px 10px}blockquote{border-left:3px solid #859483;margin:8px 0;padding:4px 12px;color:#5b6059;background:rgba(133,148,131,0.09);border-radius:0 6px 6px 0}' +
          'img{max-width:100%;border-radius:8px}mark{background:rgba(229,194,125,0.42);color:#825219;padding:1px 3px;border-radius:3px}' +
          '.export-card{border:1px solid #d6d0c0;border-radius:10px;padding:10px 14px;margin:10px 0;background:#f2eee3;font-size:13px}' +
          '.export-card a{color:#495e47;text-decoration:none;font-weight:600}.export-card small{display:block;color:#5b6059;margin-top:2px}</style></head><body>' +
          renderedBody + '</body></html>';
        const r = await Bridge.call('exportFile', { defaultName: safeName + '.html', content: doc, filter: '网页文件 (*.html)|*.html' });
        if (r && r.saved) UI.toast('已导出 HTML');
      }
    }

    // Inline local https://media.memo/* images as data URIs and render .att-card / .link-card statically for offline HTML viewing.
    async function buildSelfContainedExportHtml(html) {
      const t = document.createElement('template');
      t.innerHTML = html || '';
      const mediaNames = Array.from(extractMediaNamesFromHtml(html));
      let dataUris = {};
      if (Bridge.isWV2 && mediaNames.length) {
        try { dataUris = (await Bridge.call('readMediaDataUris', { names: mediaNames })) || {}; } catch (e) { }
      }
      $$('img', t.content).forEach(im => {
        const src = im.getAttribute('src') || '';
        const fn = im.getAttribute('data-file') || (src.startsWith('https://media.memo/') ? src.slice('https://media.memo/'.length) : '');
        const key = Object.keys(dataUris).find(k => k.toLowerCase() === fn.toLowerCase());
        if (key && dataUris[key]) im.setAttribute('src', dataUris[key]);
      });
      $$('.att-card', t.content).forEach(card => {
        const name = card.getAttribute('data-name') || card.getAttribute('data-file') || '附件';
        const size = Number(card.getAttribute('data-size')) || 0;
        const ext = (card.getAttribute('data-ext') || '').toUpperCase();
        card.replaceWith(h('div', { class: 'export-card' },
          h('strong', { text: '📎 ' + name }),
          h('small', { text: (ext ? ext + ' 附件' : '本地附件') + (size ? ' · ' + fmtBytes(size) : '') })
        ));
      });
      $$('.link-card', t.content).forEach(lc => {
        const url = lc.getAttribute('data-url') || '';
        const title = lc.getAttribute('data-title') || url;
        const desc = lc.getAttribute('data-desc') || '';
        lc.replaceWith(h('div', { class: 'export-card' },
          /^https?:\/\//i.test(url) ? h('a', { href: url, target: '_blank', rel: 'noopener', text: title }) : h('strong', { text: title }),
          desc ? h('small', { text: desc }) : null
        ));
      });
      return t.innerHTML;
    }

    async function showNoteHistoryModal(note) {
      if (!note || note.locked) { UI.toast('锁定备忘录不保留明文历史快照'); return; }
      const snaps = Array.isArray(note.history) ? note.history : [];
      if (!snaps.length) {
        UI.toast('此备忘录暂无早期历史版本（编辑修改后将自动记录）');
        return;
      }

      let selIdx = 0;
      const listBox = h('div', { class: 'hist-list' });
      const prevBox = h('div', { class: 'hist-prev editor' });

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
        // Hydrate empty .att-card and .link-card placeholders in read-only preview.
        RichCore.renderReadonlyCards(prevBox);
        if (typeof MediaViewer !== 'undefined') {
          $$('img', prevBox).forEach(im => MediaViewer.attachImageFallback(im));
        }
      };
      renderSel();
      prevBox.addEventListener('dblclick', (e) => {
        if (e.target && e.target.tagName === 'IMG' && typeof MediaViewer !== 'undefined') {
          const imgs = $$('img', prevBox);
          const items = imgs.map(im => ({ url: im.getAttribute('src') || im.src, fileName: im.getAttribute('data-file') || '', name: im.getAttribute('data-file') || '历史图片' }));
          MediaViewer.openImage(items, Math.max(0, imgs.indexOf(e.target)));
        }
      });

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
      ctx.renderAll(false);
      UI.toast('已恢复到所选历史版本');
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

    function buildImportSubmenu() {
      return [
        { label: '导入文件 (.html / .md / .rtf / .txt / .zip)…', icon: 'doc', action: () => importApple('files') },
        { label: '导入 Apple 隐私导出整包 (.zip)…', icon: 'upload', action: () => importApple('zip') },
        { label: '导入导出文件夹 / .rtfd 包…', icon: 'folder', action: () => importApple('folder') },
      ];
    }

    async function importApple(mode) {
      const nav = ctx.getNav();
      const targetFolder = nav.kind === 'folder' ? nav.id : 'notes';
      if (Store.isFolderSealed(targetFolder) && !(await ctx.ensureUnlockedSession())) return;
      const items = await Bridge.call('importAppleNotes', { mode: mode || 'files', privateMedia: Store.isFolderProtected(targetFolder) });
      if (!items || !items.length) return;
      if (!Store.getFolder(targetFolder) || Store.isFolderSealed(targetFolder)) { UI.toast('文件夹已锁定或已移除，请重新导入。'); return; }
      const created = Store.importParsedNotes(items, targetFolder);
      if (created.length) {
        ctx.selectImportedNote(created[0]);
        UI.toast('成功导入 ' + created.length + ' 条备忘录');
      } else {
        UI.toast('未在所选位置发现可导入的备忘录');
      }
    }

    return { exportNote, showNoteHistoryModal, showNoteInfoModal, buildImportSubmenu, importApple };
  }

  return { create };
})();
