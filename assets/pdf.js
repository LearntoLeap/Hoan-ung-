/* =========================================================================
   pdf.js — Xuất PDF thật (html2canvas + jsPDF) và gửi file qua Zalo /
   ứng dụng khác bằng chia sẻ của hệ điều hành (Web Share), máy không hỗ trợ
   thì tải file về để đính kèm.
   ========================================================================= */
(function () {
  'use strict';
  const App = window.App, esc = U.esc, I = App.icon;

  async function libs() {
    const [h2c, jsp] = await Promise.all([App.ensureLib('html2canvas'), App.ensureLib('jspdf')]);
    return { h2c, JsPDF: jsp.jsPDF };
  }
  // dựng HTML ngoài màn hình rồi chụp thành canvas
  async function snap(el, h2c) {
    return h2c(el, { scale: 2, backgroundColor: '#ffffff', useCORS: true, logging: false, windowWidth: el.scrollWidth });
  }
  function host(width, html) {
    const w = document.createElement('div');
    w.className = 'pdf-host';
    w.style.cssText = 'position:fixed;left:-12000px;top:0;width:' + width + 'px;background:#fff;color:#111;z-index:-1';
    w.innerHTML = html;
    document.body.appendChild(w);
    return w;
  }
  async function imagesReady(root) {
    await Promise.all(Array.from(root.querySelectorAll('img')).map((im) => (im.complete ? 0 : new Promise((r) => { im.onload = r; im.onerror = r; }))));
    try { await document.fonts.ready; } catch (e) {}
  }

  // xếp các khối .pdf-blk vào PDF, tự ngắt trang; khối cao hơn 1 trang thì cắt theo trang
  async function flowBlocks(pdf, blocks, h2c, PW, PH, M, newPage) {
    const cw = PW - 2 * M; let y = M, first = !newPage;
    if (newPage) { pdf.addPage(); first = true; }
    for (const b of blocks) {
      const cv = await snap(b, h2c);
      const k = cw / cv.width, hmm = cv.height * k;
      if (hmm <= PH - 2 * M) {
        if (y + hmm > PH - M && !first) { pdf.addPage(); y = M; }
        pdf.addImage(cv.toDataURL('image/jpeg', 0.88), 'JPEG', M, y, cw, hmm); y += hmm + 3; first = false;
      } else {
        const sliceH = Math.floor((PH - 2 * M) / k);
        for (let sy = 0; sy < cv.height; sy += sliceH) {
          if (!first) { pdf.addPage(); y = M; }
          const h = Math.min(sliceH, cv.height - sy);
          const c2 = document.createElement('canvas'); c2.width = cv.width; c2.height = h;
          c2.getContext('2d').drawImage(cv, 0, sy, cv.width, h, 0, 0, cv.width, h);
          pdf.addImage(c2.toDataURL('image/jpeg', 0.88), 'JPEG', M, M, cw, h * k); y = M + h * k + 3; first = false;
        }
      }
    }
  }

  /* ---- Hồ sơ đối soát: mỗi chứng từ (ảnh, hoặc từng trang của tệp PDF) = 1 trang A4, căn giữa, không cắt ---- */
  const isPdfBytes = (u8) => u8 && u8.length > 4 && u8[0] === 0x25 && u8[1] === 0x50 && u8[2] === 0x44 && u8[3] === 0x46;   // %PDF
  async function toBytes(src) {   // Blob | dataURL | objectURL → Uint8Array
    const b = src instanceof Blob ? src : await (await fetch(src)).blob();
    return new Uint8Array(await b.arrayBuffer());
  }
  async function pdfLib() {
    const lib = await App.ensureLib('pdfjs');
    if (lib && lib.GlobalWorkerOptions && !lib.GlobalWorkerOptions.workerSrc) lib.GlobalWorkerOptions.workerSrc = 'lib/pdf.worker.min.js';
    return lib;
  }
  // tệp PDF → danh sách ảnh JPEG (mỗi trang 1 ảnh)
  async function pdfPages(bytes) {
    const lib = await pdfLib();
    const pdf = await lib.getDocument({ data: bytes, isEvalSupported: false, disableFontFace: false }).promise;
    const out = [];
    for (let p = 1; p <= pdf.numPages; p++) {
      const page = await pdf.getPage(p);
      const v1 = page.getViewport({ scale: 1 }), k = Math.min(2.5, 1800 / Math.max(v1.width, v1.height));
      const vp = page.getViewport({ scale: k });
      const cv = document.createElement('canvas'); cv.width = Math.round(vp.width); cv.height = Math.round(vp.height);
      const g = cv.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, cv.width, cv.height);
      await page.render({ canvasContext: g, viewport: vp }).promise;
      out.push({ data: cv.toDataURL('image/jpeg', 0.9), w: cv.width, h: cv.height });
      page.cleanup();
    }
    try { await pdf.destroy(); } catch (e) {}
    return out;
  }
  // ảnh bất kỳ (blob / dataURL) → JPEG nền trắng, giới hạn 2200px
  async function imgJpeg(src) {
    const url = src instanceof Blob ? URL.createObjectURL(src) : src;
    try {
      const im = await new Promise((res, rej) => { const x = new Image(); x.onload = () => res(x); x.onerror = () => rej(new Error('Không đọc được ảnh')); x.src = url; });
      const k = Math.min(1, 2200 / Math.max(im.naturalWidth, im.naturalHeight));
      const cv = document.createElement('canvas'); cv.width = Math.max(1, Math.round(im.naturalWidth * k)); cv.height = Math.max(1, Math.round(im.naturalHeight * k));
      const g = cv.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, cv.width, cv.height); g.drawImage(im, 0, 0, cv.width, cv.height);
      return { data: cv.toDataURL('image/jpeg', 0.9), w: cv.width, h: cv.height };
    } finally { if (src instanceof Blob) URL.revokeObjectURL(url); }
  }
  // một nguồn chứng từ → các trang ảnh ({data,w,h}); null nếu không đọc được (Word, Excel, zip…)
  async function sourcePages(src, name) {
    if (!src) return null;
    const bytes = await toBytes(src);
    if (isPdfBytes(bytes)) return pdfPages(bytes);
    if (/\.(docx?|xlsx?|csv|txt|zip|rar|pptx?)$/i.test(name || '')) return null;
    try { return [await imgJpeg(new Blob([bytes]))]; } catch (e) { return null; }
  }

  // gom danh sách chứng từ của phiếu theo thứ tự: từng dòng chi → tệp chung → minh chứng chuyển tiền
  async function bundleItems(d) {
    const F = App.Flow, D = App.Docs;
    if (!F || !F.bundle) return { b: null, items: [] };
    const b = await F.bundle(d), items = [];
    const money = (n) => U.groupThousand(n) + ' đ';
    b.lines.forEach((l) => {
      const it = l.it, hd = (F.HD_T || {})[l.hd || ''] || 'chưa khai báo';
      l.list.forEach((im, k) => items.push({
        src: im.blob || null, name: im.name || '', group: 'Chứng từ dòng ' + (l.i + 1),
        title: 'Dòng ' + (l.i + 1) + ': ' + (it.noiDung || ''),
        meta: [money(D.lineTotal(it)), it.ngayChi ? 'Ngày chi ' + U.fmtDate(it.ngayChi) : '', it.soLuong !== '' && it.soLuong != null ? 'SL ' + it.soLuong + ' × ' + U.groupThousand(it.donGia) : '', 'Hoá đơn: ' + hd, it.nguoiThamGia || '', it.ghiChu || ''].filter(Boolean).join(' · '),
        sub: 'Chứng từ ' + (k + 1) + '/' + l.list.length + ' của dòng này' + (im.name ? ' · ' + im.name : '') }));
    });
    b.general.forEach((im, k) => items.push({ src: im.blob || null, name: im.name || '', group: 'Tệp đính kèm chung', title: 'Tệp đính kèm chung ' + (k + 1) + '/' + b.general.length, meta: im.name || '', sub: '' }));
    const msgItems = (list, group) => list.forEach((m) => {
      const x = m.data || {}; const src = x.img || (x.file && x.file.data) || null;
      if (!src) return;
      items.push({ src, name: x.fname || (x.file && x.file.name) || '', group, title: group, meta: x.text || '', sub: (x.name || '') + ' · ' + U.fmtDateTime(m.at) });
    });
    msgItems(b.pay, 'Minh chứng chi tiền của kế toán');
    msgItems(b.back, 'Minh chứng hoàn tiền của nhân sự');
    return { b, items };
  }
  const capHTML = (d, x, idx, n, pg, pn) =>
    '<div style="font-family:Arial,sans-serif;color:#111;padding:2px 2px 8px;border-bottom:2px solid #6B3DBE">' +
    '<div style="display:flex;justify-content:space-between;font-size:12px;color:#6B3DBE;font-weight:700"><span>' + esc(d.soPhieu || '') + ' · ' + esc(x.group) + '</span><span>Chứng từ ' + idx + '/' + n + (pn > 1 ? ' · trang ' + pg + '/' + pn : '') + '</span></div>' +
    '<div style="font-size:17px;font-weight:700;margin-top:4px">' + esc(x.title) + '</div>' +
    (x.meta ? '<div style="font-size:13.5px;margin-top:3px">' + esc(x.meta) + '</div>' : '') +
    (x.sub ? '<div style="font-size:12px;color:#666;margin-top:2px">' + esc(x.sub) + '</div>' : '') + '</div>';

  // phần đầu hồ sơ: tóm tắt + mục lục chứng từ
  function summaryHTML(d, b, items, skipped) {
    const D = App.Docs, money = (n) => U.groupThousand(n) + ' đ', rv = b.rv || {}, st = D.settle ? D.settle(d) : null;
    const pd = rv.paid, tp = rv.topup, rf = rv.refund;
    const row = (k, v) => '<tr><td style="padding:4px 8px;color:#555;width:200px;border-bottom:1px solid #eee">' + k + '</td><td style="padding:4px 8px;border-bottom:1px solid #eee">' + v + '</td></tr>';
    let h = '<div class="pdf-blk" style="font-family:Arial,sans-serif;color:#111"><div style="font-size:20px;font-weight:700;color:#6B3DBE">HỒ SƠ ĐỐI SOÁT — CHỨNG TỪ KÈM THEO</div>' +
      '<div style="font-size:14px;margin:4px 0 10px">Phiếu <b>' + esc(d.soPhieu || '') + '</b> · ' + esc(d.nguoiDeNghi || d._ownerName || '') + '</div><table style="width:100%;border-collapse:collapse;font-size:13px">' +
      row('Nội dung', esc(d.noiDung || '')) + row('Tổng tiền phiếu', '<b>' + money(D.total(d)) + '</b>') +
      (d.type === 'HU' && st && st.has ? row('Quyết toán tạm ứng', esc(d.tuSoPhieu || '') + ' · đã ứng ' + money(st.adv) + ' · chênh lệch ' + money(Math.abs(st.adv - st.total)) + (st.adv > st.total ? ' (nhân sự nộp lại)' : st.adv < st.total ? ' (công ty chuyển trả)' : ' (khớp)')) : '') +
      (rv.soSo ? row('Số vào sổ', esc(rv.soSo)) : '') +
      (pd && pd.at ? row('Kế toán chi', U.fmtDate(pd.at) + ' · ' + money(pd.amount) + (pd.ref ? ' · Mã GD ' + esc(pd.ref) : '')) : '') +
      (tp && tp.ok ? row('Công ty chuyển trả', U.fmtDate(tp.at) + ' · ' + money(tp.amount) + (tp.ref ? ' · Mã GD ' + esc(tp.ref) : '')) : '') +
      (rf && rf.ok ? row('Đã nhận tiền nộp lại', U.fmtDate(rf.at) + ' · ' + money(rf.amount) + (rf.ref ? ' · Mã GD ' + esc(rf.ref) : '')) : '') +
      row('Số chứng từ', items.length + ' tệp (mỗi ảnh / mỗi trang PDF in trên 1 trang)') + '</table>';
    h += '<div style="font-size:14px;font-weight:700;margin:14px 0 4px">Danh mục chứng từ</div><table style="width:100%;border-collapse:collapse;font-size:12.5px">' +
      '<tr style="background:#f1ecfa"><th style="text-align:left;padding:4px 6px;width:34px">#</th><th style="text-align:left;padding:4px 6px">Chứng từ</th><th style="text-align:left;padding:4px 6px">Chi tiết</th></tr>' +
      items.map((x, i) => '<tr><td style="padding:3px 6px;border-bottom:1px solid #eee">' + (i + 1) + '</td><td style="padding:3px 6px;border-bottom:1px solid #eee">' + esc(x.title) + '</td><td style="padding:3px 6px;border-bottom:1px solid #eee;color:#444">' + esc(x.meta) + (x.pages ? ' · ' + x.pages + ' trang' : '') + (x.err ? ' · <b style="color:#b00">' + esc(x.err) + '</b>' : '') + '</td></tr>').join('') + '</table>';
    const noEv = b.lines.filter((l) => !l.list.length && l.hd !== 'khong').map((l) => l.i + 1);
    if (d.type !== 'TU' && noEv.length) h += '<div style="font-size:12.5px;color:#a15c00;margin-top:8px">Dòng chưa có ảnh chứng từ: ' + noEv.join(', ') + '</div>';
    if (skipped.length) h += '<div style="font-size:12.5px;color:#a15c00;margin-top:8px">Tệp không chuyển được thành ảnh (Word / Excel / nén…): ' + skipped.map(esc).join(', ') + '</div>';
    return h + '</div>';
  }

  // thêm các trang chứng từ vào pdf (sau tờ phiếu)
  async function appendBundle(pdf, d, h2c) {
    const { b, items } = await bundleItems(d);
    if (!b || !items.length) return 0;
    const PW = 210, PH = 297, M = 12, FOOT = 8;
    // đọc tất cả chứng từ thành trang ảnh trước để có mục lục đúng số trang
    const skipped = [];
    for (const x of items) {
      try { x.imgs = await sourcePages(x.src, x.name); } catch (e) { console.warn('chung tu', x.name, e); x.imgs = null; }
      if (!x.imgs || !x.imgs.length) { x.err = 'không đọc được tệp'; skipped.push(x.name || x.title); } else x.pages = x.imgs.length > 1 ? x.imgs.length : 0;
    }
    // trang tóm tắt + mục lục
    const w = host(794, '<div class="rp-doc">' + summaryHTML(d, b, items, skipped) + '</div>');
    await flowBlocks(pdf, Array.from(w.querySelectorAll('.pdf-blk')), h2c, PW, PH, M, true);
    w.remove();
    const ok = items.filter((x) => x.imgs && x.imgs.length);
    let idx = 0;
    for (const x of ok) {
      idx++;
      for (let p = 0; p < x.imgs.length; p++) {
        const im = x.imgs[p];
        pdf.addPage();
        // chú thích (vẽ bằng html2canvas để giữ dấu tiếng Việt)
        const cw = host(794, capHTML(d, x, idx, ok.length, p + 1, x.imgs.length));
        const cc = await snap(cw.firstChild, h2c); cw.remove();
        const capW = PW - 2 * M, capH = cc.height * capW / cc.width;
        pdf.addImage(cc.toDataURL('image/jpeg', 0.92), 'JPEG', M, M, capW, capH);
        // ảnh: vừa khung còn lại, giữ tỉ lệ, căn giữa ngang + dọc — không cắt
        const top = M + capH + 4, boxW = PW - 2 * M, boxH = PH - top - M - FOOT;
        const k = Math.min(boxW / im.w, boxH / im.h), iw = im.w * k, ih = im.h * k;
        pdf.addImage(im.data, 'JPEG', (PW - iw) / 2, top + (boxH - ih) / 2, iw, ih);
        x.imgs[p] = null;   // giải phóng bộ nhớ
      }
    }
    return ok.length;
  }

  // Một tờ phiếu → PDF A4 dọc đúng mẫu; opts.bundle: kèm hồ sơ chứng từ phía sau (1 file để in / đối soát)
  async function doc(d, opts) {
    opts = opts || {};
    try {
      const { h2c, JsPDF } = await libs();
      const w = host(794, App.Docs.paperHTML(d));
      const paper = w.querySelector('.paper'); paper.style.boxShadow = 'none'; paper.style.margin = '0';
      await imagesReady(w);
      const cv = await snap(paper, h2c);
      w.remove();
      const pdf = new JsPDF({ unit: 'mm', format: 'a4', orientation: 'portrait', compress: true });
      let iw = 210, ih = cv.height * 210 / cv.width;
      if (ih > 297) { iw = iw * 297 / ih; ih = 297; }
      pdf.addImage(cv.toDataURL('image/jpeg', 0.92), 'JPEG', (210 - iw) / 2, 0, iw, ih);
      if (opts.bundle) {
        try { await appendBundle(pdf, d, h2c); }
        catch (e) { console.warn('bundle', e); App.toast('Không tải được chứng từ đi kèm — chỉ xuất tờ phiếu', 'err'); }
        const n = pdf.getNumberOfPages();
        if (n > 1) for (let i = 2; i <= n; i++) { pdf.setPage(i); pdf.setFontSize(7.5); pdf.setTextColor(140); pdf.text(String(d.soPhieu || ''), 12, 291); pdf.text('Learn to Leap - Ho so doi soat - Trang ' + i + '/' + n, 198, 291, { align: 'right' }); }
      }
      pdf.setProperties({ title: d.soPhieu, creator: 'LtL Tạm ứng & Hoàn ứng' });
      return pdf.output('blob');
    } catch (e) { console.error(e); App.toast('Lỗi tạo PDF: ' + (e.message || e), 'err'); return null; }
  }

  // Báo cáo nhiều khối (.pdf-blk) → PDF nhiều trang, tự ngắt trang giữa các khối
  async function report(html, opts) {
    opts = opts || {};
    try {
      const { h2c, JsPDF } = await libs();
      const land = !!opts.landscape, PW = land ? 297 : 210, PH = land ? 210 : 297, M = 8;
      const w = host(land ? 1123 : 794, '<div class="rp-doc">' + html + '</div>');
      await imagesReady(w);
      const pdf = new JsPDF({ unit: 'mm', format: 'a4', orientation: land ? 'landscape' : 'portrait', compress: true });
      await flowBlocks(pdf, Array.from(w.querySelectorAll('.pdf-blk')), h2c, PW, PH, M, false);
      w.remove();
      const n = pdf.getNumberOfPages();
      for (let i = 1; i <= n; i++) { pdf.setPage(i); pdf.setFontSize(7); pdf.setTextColor(140); pdf.text('Learn to Leap - ' + (opts.footer || 'Bao cao') + ' - Trang ' + i + '/' + n, PW - M, PH - 3, { align: 'right' }); }
      pdf.setProperties({ title: opts.title || 'Báo cáo', creator: 'LtL Tạm ứng & Hoàn ứng' });
      return pdf.output('blob');
    } catch (e) { console.error(e); App.toast('Lỗi tạo PDF: ' + (e.message || e), 'err'); return null; }
  }

  /* ---- Gửi file qua Zalo / ứng dụng khác ----
     items: [{ label, ic, make: async () => ({ blob, name }) }] — file được chuẩn bị trước để
     nút "Gửi" gọi chia sẻ ngay trong thao tác bấm (yêu cầu của trình duyệt). */
  function canShareFiles() {
    try { return !!(navigator.canShare && navigator.share && navigator.canShare({ files: [new File([new Blob(['x'])], 'a.pdf', { type: 'application/pdf' })] })); } catch (e) { return false; }
  }
  function shareSheet(title, items, text) {
    const can = canShareFiles();
    const ov = App.openSheet(App.sheetHead('Gửi qua Zalo / ứng dụng khác', title) +
      '<p class="muted" style="font-size:13px;margin:0 0 10px">' + (can ? 'Bấm <b>Gửi</b> → chọn <b>Zalo</b> (hoặc Messenger, Mail…) trong bảng chia sẻ của máy.' : 'Máy này chưa hỗ trợ chia sẻ file trực tiếp: bấm <b>Tải về</b>, rồi kéo thả / đính kèm file vào Zalo.') + '</p>' +
      items.map((it, i) => '<div class="share-it" data-i="' + i + '"><span class="nt-ic primary">' + I(it.ic || 'file', 18) + '</span><span class="nt-b"><b>' + esc(it.label) + '</b><small class="st">Đang chuẩn bị…</small></span>' +
        '<span class="row" style="gap:6px">' + (can ? '<button class="btn sm" data-sh="send" disabled>' + I('share', 14) + 'Gửi</button>' : '') + '<button class="btn out sm" data-sh="dl" disabled>' + I('download', 14) + 'Tải về</button></span></div>').join('') +
      '<div class="sheet-f"><button class="btn out" data-act="closeTop">Đóng</button></div>', { center: true });
    const files = [];
    items.forEach(async (it, i) => {
      const row = ov.querySelector('.share-it[data-i="' + i + '"]');
      try {
        const r = await it.make();
        if (!r || !r.blob) throw new Error('Không tạo được file');
        files[i] = new File([r.blob], r.name, { type: r.blob.type || 'application/octet-stream' });
        row.querySelector('.st').textContent = r.name + ' · ' + Math.max(1, Math.round(r.blob.size / 1024)) + ' KB';
        row.querySelectorAll('button').forEach((b) => { b.disabled = false; });
      } catch (e) { row.querySelector('.st').textContent = 'Lỗi: ' + (e.message || e); }
    });
    ov.addEventListener('click', async (e) => {
      const b = e.target.closest('[data-sh]'); if (!b) return;
      const i = +b.closest('.share-it').getAttribute('data-i'), f = files[i]; if (!f) return;
      if (b.getAttribute('data-sh') === 'dl') { U.saveBlob(f, f.name); App.toast('Đã tải ' + f.name, 'ok'); return; }
      try { await navigator.share({ files: [f], title: f.name, text: text || '' }); }
      catch (er) { if (er && er.name !== 'AbortError') { U.saveBlob(f, f.name); App.toast('Không mở được chia sẻ — đã tải file về', 'err'); } }
    });
    return ov;
  }

  App.PDF = { doc, report, shareSheet, canShareFiles, bundleItems, sourcePages };
})();
