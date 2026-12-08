/* 内置手绘涂鸦画板（HiDPI 适配 + 轻量矢量笔迹撤销栈 + 快捷键） */
'use strict';

const EditorSketch = (function () {
  const LOGICAL_W = 880;
  const LOGICAL_H = 480;

  async function open(targetImg, hooks) {
    const owner = hooks.getCurrentNote();
    if (hooks.isReadOnly() || !owner) return;

    const dpr = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
    let tool = 'pen'; // pen | marker | eraser | line | rect | arrow
    let color = '#2B2E2A';
    let size = 3.5;

    let baseImage = null;
    let baseCleared = false;
    const strokes = [];
    const redoStrokes = [];
    let activeStroke = null;

    const canvas = h('canvas', { width: String(LOGICAL_W * dpr), height: String(LOGICAL_H * dpr) });
    const ctx = canvas.getContext('2d');

    if (targetImg && targetImg.src) {
      baseImage = await new Promise((resolve) => {
        const im = new Image();
        im.crossOrigin = 'anonymous';
        im.onload = () => resolve(im);
        im.onerror = () => resolve(null);
        im.src = targetImg.src;
      });
    }

    function drawStroke(st) {
      if (st.tool === 'clear') {
        ctx.save();
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, LOGICAL_W, LOGICAL_H);
        ctx.restore();
        return;
      }
      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      if (st.tool === 'pen' || st.tool === 'eraser' || st.tool === 'marker') {
        const pts = st.points;
        if (!pts || !pts.length) { ctx.restore(); return; }
        ctx.globalAlpha = st.tool === 'marker' ? 0.32 : 1;
        ctx.strokeStyle = st.tool === 'eraser' ? '#FFFFFF' : st.color;
        ctx.lineWidth = st.tool === 'eraser' ? st.size * 5 : (st.tool === 'marker' ? st.size * 4.5 : st.size);
        ctx.beginPath();
        ctx.moveTo(pts[0].x, pts[0].y);
        if (pts.length === 1) {
          ctx.lineTo(pts[0].x + 0.01, pts[0].y + 0.01);
        } else {
          for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
        }
        ctx.stroke();
      } else {
        ctx.strokeStyle = st.color;
        ctx.lineWidth = st.size;
        ctx.beginPath();
        if (st.tool === 'line' || st.tool === 'arrow') {
          ctx.moveTo(st.x1, st.y1);
          ctx.lineTo(st.x2, st.y2);
          if (st.tool === 'arrow') {
            const ang = Math.atan2(st.y2 - st.y1, st.x2 - st.x1);
            const hl = 12 + st.size * 1.5;
            ctx.moveTo(st.x2, st.y2);
            ctx.lineTo(st.x2 - hl * Math.cos(ang - Math.PI / 6), st.y2 - hl * Math.sin(ang - Math.PI / 6));
            ctx.moveTo(st.x2, st.y2);
            ctx.lineTo(st.x2 - hl * Math.cos(ang + Math.PI / 6), st.y2 - hl * Math.sin(ang + Math.PI / 6));
          }
          ctx.stroke();
        } else if (st.tool === 'rect') {
          ctx.strokeRect(st.x1, st.y1, st.x2 - st.x1, st.y2 - st.y1);
        }
      }
      ctx.restore();
    }

    function redraw() {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, LOGICAL_W, LOGICAL_H);
      if (baseImage && !baseCleared) {
        const scale = Math.min(LOGICAL_W / baseImage.width, LOGICAL_H / baseImage.height, 1);
        const w = baseImage.width * scale, hh = baseImage.height * scale;
        ctx.drawImage(baseImage, (LOGICAL_W - w) / 2, (LOGICAL_H - hh) / 2, w, hh);
      }
      for (const st of strokes) drawStroke(st);
      if (activeStroke) drawStroke(activeStroke);
    }

    redraw();

    const toolDefs = [
      { id: 'pen', label: '钢笔' },
      { id: 'marker', label: '马克笔' },
      { id: 'line', label: '直线' },
      { id: 'arrow', label: '箭头' },
      { id: 'rect', label: '矩形' },
      { id: 'eraser', label: '橡皮' },
    ];
    const colors = ['#2B2E2A', '#C85A3B', '#D08B46', '#D8B366', '#6B8068', '#5B7A8C', '#886D99'];

    const toolBtns = toolDefs.map(t => h('button', {
      type: 'button',
      class: 'sk-tool' + (t.id === tool ? ' active' : ''),
      text: t.label,
      onclick: () => { tool = t.id; toolBtns.forEach((b, i) => b.classList.toggle('active', toolDefs[i].id === tool)); },
    }));

    const swatchBtns = colors.map(c => h('button', {
      type: 'button',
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
      if (!strokes.length) return;
      redoStrokes.push(strokes.pop());
      redraw();
    };
    const doRedo = () => {
      if (!redoStrokes.length) return;
      strokes.push(redoStrokes.pop());
      redraw();
    };
    const doClear = () => {
      strokes.push({ tool: 'clear' });
      redoStrokes.length = 0;
      redraw();
    };

    const bar = h('div', { class: 'sketch-bar' },
      toolBtns,
      h('span', { class: 'tb-sep' }),
      swatchBtns,
      h('span', { class: 'tb-sep' }),
      sizeSel,
      h('div', { class: 'flex1' }),
      h('button', { type: 'button', class: 'sk-tool', text: '撤销', onclick: doUndo }),
      h('button', { type: 'button', class: 'sk-tool', text: '重做', onclick: doRedo }),
      h('button', { type: 'button', class: 'sk-tool', text: '清空', onclick: doClear })
    );

    const pt = (ev) => {
      const r = canvas.getBoundingClientRect();
      return { x: (ev.clientX - r.left) * (LOGICAL_W / r.width), y: (ev.clientY - r.top) * (LOGICAL_H / r.height) };
    };

    canvas.addEventListener('pointerdown', (ev) => {
      ev.preventDefault();
      canvas.setPointerCapture(ev.pointerId);
      const p = pt(ev);
      if (tool === 'pen' || tool === 'marker' || tool === 'eraser') {
        activeStroke = { tool, color, size, points: [p] };
      } else {
        activeStroke = { tool, color, size, x1: p.x, y1: p.y, x2: p.x, y2: p.y };
      }
      redraw();
    });

    canvas.addEventListener('pointermove', (ev) => {
      if (!activeStroke) return;
      const p = pt(ev);
      if (activeStroke.points) {
        activeStroke.points.push(p);
      } else {
        activeStroke.x2 = p.x;
        activeStroke.y2 = p.y;
      }
      redraw();
    });

    const endStroke = () => {
      if (!activeStroke) return;
      strokes.push(activeStroke);
      activeStroke = null;
      redoStrokes.length = 0;
      redraw();
    };
    canvas.addEventListener('pointerup', endStroke);
    canvas.addEventListener('pointercancel', endStroke);

    const onKey = (ev) => {
      if (!(ev.ctrlKey || ev.metaKey) || ev.altKey) return;
      const k = ev.key.toLowerCase();
      if (k === 'z') { ev.preventDefault(); ev.stopPropagation(); if (ev.shiftKey) doRedo(); else doUndo(); }
      else if (k === 'y') { ev.preventDefault(); ev.stopPropagation(); doRedo(); }
    };
    document.addEventListener('keydown', onKey, true);

    const body = h('div', { class: 'form-grid' }, bar, h('div', { class: 'sketch-stage' }, canvas));
    let ok = false;
    try {
      ok = await UI.modal({
        cls: 'sketch-modal',
        title: targetImg ? '编辑手绘涂鸦' : '新建手绘涂鸦',
        body,
        dismissable: false,
        buttons: [
          { label: '取消', value: false },
          { label: targetImg ? '更新涂鸦' : '插入备忘录', primary: true, value: true },
        ],
      });
    } finally {
      document.removeEventListener('keydown', onKey, true);
    }
    if (!ok) return;

    const dataUrl = canvas.toDataURL('image/png');
    const b64 = dataUrl.split(',')[1];
    if (!owner || owner !== hooks.getCurrentNote() || hooks.isReadOnly()) return;
    const saved = await Bridge.call('saveMedia', { ext: 'png', base64: b64, sketch: true, privateMedia: Store.isFolderProtected(owner.folderId) });
    if (owner !== hooks.getCurrentNote() || hooks.isReadOnly() || !saved) return;
    hooks.onSaved(targetImg, saved);
  }

  return { open };
})();
