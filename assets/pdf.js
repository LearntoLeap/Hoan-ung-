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

  // HTML phần "chứng từ đi kèm" của một phiếu (ảnh từng dòng + minh chứng chuyển tiền)
  async function bundleHTML(d) {
    const F = App.Flow, D = App.Docs, money = U.money || ((n) => U.groupThousand(n) + ' đ');
    if (!F || !F.bundle) return '';
    const b = await F.bundle(d);
    const isPic = (x) => x.blob && (x.kind === 'image' || !x.kind);
    const files = [];
    const pics = (arr) => {   // arr: [{src, cap}] → các hàng 2 ảnh
      let h = '';
      for (let i = 0; i < arr.length; i += 2) {
        h += '<div class="pdf-blk" style="display:flex;gap:14px;padding:6px 0;align-items:flex-start">' + arr.slice(i, i + 2).map((p) =>
          '<figure style="flex:1;margin:0;text-align:center;border:1px solid #ddd;border-radius:6px;padding:6px;background:#fafafa"><img src="' + esc(p.src) + '" style="max-width:100%;max-height:560px;object-fit:contain"><figcaption style="font-size:12px;color:#444;margin-top:4px">' + esc(p.cap) + '</figcaption></figure>').join('') +
          (arr.length - i === 1 ? '<div style="flex:1"></div>' : '') + '</div>';
      }
      return h;
    };
    const H = (t, sub) => '<div class="pdf-blk" style="padding:10px 0 4px;border-bottom:2px solid #6B3DBE;margin-bottom:4px"><div style="font-size:17px;font-weight:700;color:#6B3DBE">' + esc(t) + '</div>' + (sub ? '<div style="font-size:12.5px;color:#555;margin-top:2px">' + sub + '</div>' : '') + '</div>';
    const T = (t) => '<div class="pdf-blk" style="font-size:13.5px;padding:8px 0 2px"><b>' + t + '</b></div>';
    let body = '', nImg = 0;
    // chứng từ từng dòng
    const lineParts = b.lines.filter((l) => l.list.length).map((l) => {
      const p = l.list.filter(isPic).map((im, k, a) => ({ src: App.imgURL(im), cap: 'Dòng ' + (l.i + 1) + ' · ảnh ' + (k + 1) + '/' + a.length + (im.name ? ' · ' + im.name : '') }));
      l.list.filter((x) => !isPic(x)).forEach((f) => files.push('Dòng ' + (l.i + 1) + ': ' + (f.name || 'tệp')));
      nImg += p.length;
      return T('Dòng ' + (l.i + 1) + ': ' + esc(l.it.noiDung || '') + ' — ' + money(D.lineTotal(l.it)) + (l.it.ngayChi ? ' · ' + esc(U.fmtDate(l.it.ngayChi)) : '') + ' · Hoá đơn: ' + esc((F.HD_T || {})[l.hd || ''] || 'chưa khai báo')) + pics(p);
    });
    if (lineParts.length) body += H('I. Chứng từ, hoá đơn từng dòng chi') + lineParts.join('');
    const noEv = b.lines.filter((l) => !l.list.length).map((l) => l.i + 1);
    if (d.type !== 'TU' && noEv.length) body += '<div class="pdf-blk" style="font-size:12.5px;color:#a15c00;padding:4px 0">Dòng chưa có ảnh chứng từ: ' + noEv.join(', ') + '</div>';
    if (b.general.length) {
      const gp = b.general.filter(isPic).map((im, k) => ({ src: App.imgURL(im), cap: 'Tệp chung ' + (k + 1) + (im.name ? ' · ' + im.name : '') }));
      b.general.filter((x) => !isPic(x)).forEach((f) => files.push('Tệp chung: ' + (f.name || 'tệp')));
      nImg += gp.length;
      if (gp.length) body += T('Tệp đính kèm chung') + pics(gp);
    }
    const msgPart = (list, title) => {
      if (!list.length) return '';
      const p = [];
      let txt = '';
      list.forEach((m) => {
        const x = m.data || {}, who = (x.name || '') + ' · ' + U.fmtDateTime(m.at);
        if (x.img) p.push({ src: x.img, cap: (x.text || '') + ' — ' + who });
        else if (x.file) files.push(title + ': ' + (x.fname || x.file.name || 'tệp'));
        else txt += '<div style="font-size:12.5px;padding:2px 0">• ' + esc(x.text || '') + ' <i style="color:#777">(' + esc(who) + ')</i></div>';
      });
      nImg += p.length;
      return T(esc(title)) + (txt ? '<div class="pdf-blk">' + txt + '</div>' : '') + pics(p);
    };
    const rv = b.rv || {}, pd = rv.paid, tp = rv.topup, rf = rv.refund;
    let money2 = '';
    if (pd && pd.at) money2 += '<div class="pdf-blk" style="font-size:12.5px">Kế toán duyệt chi ngày ' + esc(U.fmtDate(pd.at)) + ' · ' + money(pd.amount) + (pd.ref ? ' · Mã GD ' + esc(pd.ref) : '') + '</div>';
    if (tp && tp.ok) money2 += '<div class="pdf-blk" style="font-size:12.5px">Công ty chuyển trả chênh lệch cho nhân sự ngày ' + esc(U.fmtDate(tp.at)) + ' · ' + money(tp.amount) + (tp.ref ? ' · Mã GD ' + esc(tp.ref) : '') + '</div>';
    if (rf && rf.ok) money2 += '<div class="pdf-blk" style="font-size:12.5px">Kế toán xác nhận đã nhận tiền nộp lại ngày ' + esc(U.fmtDate(rf.at)) + ' · ' + money(rf.amount) + (rf.ref ? ' · Mã GD ' + esc(rf.ref) : '') + '</div>';
    const mp = msgPart(b.pay, 'Minh chứng chi tiền của kế toán') + msgPart(b.back, 'Minh chứng hoàn tiền của nhân sự');
    if (mp || money2) body += H('II. Minh chứng chuyển tiền') + money2 + mp;
    if (files.length) body += T('Tệp đính kèm dạng PDF / khác (xem trong app)') + '<div class="pdf-blk" style="font-size:12.5px">' + files.map((f) => '• ' + esc(f)).join('<br>') + '</div>';
    if (!body) return '';
    const st = D.settle ? D.settle(d) : null;
    const head = H('HỒ SƠ ĐỐI SOÁT — CHỨNG TỪ KÈM THEO PHIẾU ' + (d.soPhieu || ''),
      esc((d.nguoiDeNghi || d._ownerName || '') + ' · ' + (d.noiDung || '')) + '<br>Tổng phiếu <b>' + money(D.total(d)) + '</b>' +
      (d.type === 'HU' && st && st.has ? ' · đã tạm ứng ' + money(st.adv) + ' (' + esc(d.tuSoPhieu || '') + ') · chênh lệch ' + money(Math.abs(st.adv - st.total)) + (st.adv > st.total ? ' nhân sự nộp lại' : st.adv < st.total ? ' công ty chuyển trả' : '') : '') +
      (rv.soSo ? ' · Số vào sổ ' + esc(rv.soSo) : '') + ' · ' + nImg + ' ảnh chứng từ');
    return head + body;
  }

  // Một tờ phiếu → PDF A4 dọc đúng mẫu; opts.bundle: kèm chứng từ + minh chứng chuyển tiền phía sau (1 file để đối soát)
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
        let html = '';
        try { html = await bundleHTML(d); } catch (e) { console.warn('bundle', e); App.toast('Không tải được chứng từ đi kèm — chỉ xuất tờ phiếu', 'err'); }
        if (html) {
          const w2 = host(794, '<div class="rp-doc" style="padding:0 4px;font-family:Arial,sans-serif;color:#111">' + html + '</div>');
          await imagesReady(w2);
          await flowBlocks(pdf, Array.from(w2.querySelectorAll('.pdf-blk')), h2c, 210, 297, 10, true);
          w2.remove();
          const n = pdf.getNumberOfPages();
          for (let i = 2; i <= n; i++) { pdf.setPage(i); pdf.setFontSize(7); pdf.setTextColor(140); pdf.text(String(d.soPhieu || ''), 10, 293); pdf.text('Learn to Leap - Chung tu kem theo - Trang ' + i + '/' + n, 200, 293, { align: 'right' }); }
        }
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

  App.PDF = { doc, report, shareSheet, canShareFiles, bundleHTML };
})();
