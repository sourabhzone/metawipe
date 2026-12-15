(function () {
  'use strict';
  const MW = window.MetaWipe;
  const $ = (id) => document.getElementById(id);
  const drop = $('drop'), input = $('file'), list = $('list'), summary = $('summary');
  const opts = { keepOrientation: true, keepICC: true };
  const entries = [];
  let seq = 0;

  const el = (tag, props, ...kids) => {
    const n = document.createElement(tag);
    for (const k in props || {}) {
      if (k === 'class') n.className = props[k];
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), props[k]);
      else if (k === 'html') n.innerHTML = props[k]; // only used with static strings below
      else n.setAttribute(k, props[k]);
    }
    for (const kid of kids.flat()) if (kid != null) n.append(kid);
    return n;
  };
  const ICON = {
    dl: '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v11m0 0l-4-4m4 4l4-4M5 20h14"/></svg>',
    x: '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  };
  const size = MW.formatSize;

  let toastTimer;
  function toast(msg) {
    const t = $('toast');
    t.textContent = msg; t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (t.hidden = true), 3200);
  }

  // ---- adding files ----
  function addFiles(files) {
    const imgs = [...files].filter((f) => f && (f.type.startsWith('image/') || /\.(jpe?g|png|webp)$/i.test(f.name)));
    if (!imgs.length) return toast('No images found — try JPEG, PNG or WebP.');
    for (const file of imgs) {
      const e = { id: ++seq, file, status: 'working', thumb: URL.createObjectURL(file) };
      entries.push(e);
      process(e);
    }
    render();
  }

  async function process(e) {
    e.status = 'working';
    try {
      const buf = new Uint8Array(await e.file.arrayBuffer());
      e.before = MW.scan(buf);
      const res = MW.strip(buf, opts);
      e.after = MW.scan(res.data);
      e.out = res;
      e.blob = new Blob([res.data], { type: res.mime });
      e.inSize = buf.length;
      e.outSize = res.data.length;
      e.verified = e.after.items.every((i) => i.benign);
      e.status = 'done';
    } catch (err) {
      e.status = 'error';
      e.error = err.message || String(err);
    }
    render();
  }

  // ---- rendering ----
  const RISK_LABEL = { high: 'High risk', med: 'Identifying', low: 'Technical' };
  const cleanName = (e) => e.file.name.replace(/\.[^.]+$/, '') + '-clean.' + (e.out ? e.out.ext : 'jpg');

  function chipsFor(e) {
    const items = e.before.items.filter((i) => !(i.benign && i.optional && opts.keepICC) && !(i.benign && !i.optional));
    const wrap = el('div', { class: 'chips' });
    if (!items.length) { wrap.append(el('span', { class: 'chip ok' }, 'No metadata found')); return wrap; }
    const gps = items.find((i) => i.name === 'GPS location' || i.name === 'GPS data');
    if (gps) wrap.append(el('span', { class: 'chip high' }, 'GPS location'));
    if (items.some((i) => i.ai)) wrap.append(el('span', { class: 'chip ai' }, 'AI tags'));
    const rest = items.filter((i) => i !== gps && !i.ai);
    const counts = { high: 0, med: 0, low: 0 };
    for (const i of rest) counts[i.risk]++;
    for (const r of ['high', 'med', 'low']) if (counts[r]) wrap.append(el('span', { class: 'chip ' + r }, counts[r] + ' ' + RISK_LABEL[r].toLowerCase()));
    return wrap;
  }

  // Orientation (JPEG) and the ICC profile are kept when their options are on.
  function isRemoved(e, i) {
    if (i.name === 'Orientation' && e.before.type === 'jpeg' && opts.keepOrientation && e.before.orientation > 1) return false;
    if (i.benign && i.optional) return !opts.keepICC;
    return true;
  }

  function detailTable(e) {
    const rows = e.before.items.map((i) => {
      const gone = isRemoved(e, i);
      return el('tr', null,
        el('td', null, i.name, el('div', { class: 'src' }, i.source, i.ai ? el('span', { class: 'aitag' }, 'AI') : null)),
        el('td', null, i.value),
        el('td', { class: gone ? 'gone' : 'kept' }, gone ? 'Removed' : 'Kept'));
    });
    return el('details', { class: 'more' },
      el('summary', null, e.before.items.length + ' metadata item' + (e.before.items.length === 1 ? '' : 's') + ' found — see details'),
      el('div', { class: 'tbl-wrap' }, el('table', { class: 'tbl' }, el('tbody', null, rows))));
  }

  function card(e) {
    const side = el('div', { class: 'side' });
    const meta = el('div', { class: 'meta' }, el('div', { class: 'name', title: e.file.name }, e.file.name));
    if (e.status === 'working') {
      meta.append(el('div', { class: 'sub' }, 'Cleaning…'));
      side.append(el('div', { class: 'spinner' }));
    } else if (e.status === 'error') {
      meta.append(el('div', { class: 'err' }, e.error));
      side.append(el('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Remove', onclick: () => removeEntry(e), html: ICON.x }));
    } else {
      const saved = e.inSize - e.outSize;
      const sub = el('div', { class: 'sub' },
        el('span', null, size(e.inSize)), el('span', { class: 'arrow' }, '→'), el('span', null, size(e.outSize)),
        saved > 0 ? el('span', null, '(−' + size(saved) + ')') : null);
      meta.append(sub, chipsFor(e));
      if (e.verified) meta.lastChild.append(el('span', { class: 'chip ok' }, 'Verified clean'));
      side.append(el('div', { class: 'btns' },
        el('button', { class: 'btn sm primary', type: 'button', onclick: () => download(e.blob, cleanName(e)), html: ICON.dl + ' Save' }),
        el('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Remove ' + e.file.name, title: 'Remove', onclick: () => removeEntry(e), html: ICON.x })));
    }
    const li = el('li', { class: 'card' },
      el('div', { class: 'row' }, el('img', { class: 'thumb', src: e.thumb, alt: '', loading: 'lazy' }), meta, side));
    if (e.status === 'done' && e.before.items.length) li.append(detailTable(e));
    return li;
  }

  function render() {
    // keep <details> open state across re-renders
    const open = new Set([...list.querySelectorAll('li[data-id] details[open]')].map((d) => d.closest('li').dataset.id));
    list.replaceChildren(...entries.map((e) => { const c = card(e); c.dataset.id = e.id; if (open.has(String(e.id))) c.querySelector('details')?.setAttribute('open', ''); return c; }));
    const done = entries.filter((e) => e.status === 'done');
    summary.hidden = !entries.length;
    $('sFiles').textContent = entries.length;
    $('sItems').textContent = done.reduce((n, e) => n + e.before.items.filter((i) => isRemoved(e, i)).length, 0);
    $('sSaved').textContent = size(Math.max(0, done.reduce((n, e) => n + e.inSize - e.outSize, 0)));
    $('btnZipLbl').textContent = done.length > 1 ? 'Download all (.zip)' : 'Download';
    $('btnZip').disabled = !done.length;
  }

  // ---- actions ----
  function download(blob, name) {
    const url = URL.createObjectURL(blob);
    const a = el('a', { href: url, download: name });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }
  function removeEntry(e) {
    URL.revokeObjectURL(e.thumb);
    entries.splice(entries.indexOf(e), 1);
    render();
  }
  $('btnZip').addEventListener('click', async () => {
    const done = entries.filter((e) => e.status === 'done');
    if (!done.length) return;
    if (done.length === 1) return download(done[0].blob, cleanName(done[0]));
    const used = new Set();
    const files = [];
    for (const e of done) {
      let name = cleanName(e), n = 1;
      while (used.has(name)) name = cleanName(e).replace(/(\.[^.]+)$/, '-' + ++n + '$1');
      used.add(name);
      files.push({ name, data: e.out.data });
    }
    download(new Blob([MW.zip(files)], { type: 'application/zip' }), 'metawipe-clean.zip');
  });
  $('btnClear').addEventListener('click', () => {
    for (const e of entries) URL.revokeObjectURL(e.thumb);
    entries.length = 0;
    render();
  });
  $('optOrient').addEventListener('change', (ev) => { opts.keepOrientation = ev.target.checked; entries.forEach(process); render(); });
  $('optIcc').addEventListener('change', (ev) => { opts.keepICC = ev.target.checked; entries.forEach(process); render(); });

  // ---- input wiring ----
  drop.addEventListener('click', () => input.click());
  drop.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); input.click(); } });
  input.addEventListener('change', () => { addFiles(input.files); input.value = ''; });
  ['dragenter', 'dragover'].forEach((t) => window.addEventListener(t, (ev) => { ev.preventDefault(); drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach((t) => window.addEventListener(t, (ev) => {
    ev.preventDefault();
    if (t === 'drop' || ev.relatedTarget === null) drop.classList.remove('over');
  }));
  window.addEventListener('drop', (ev) => addFiles(ev.dataTransfer.files));
  window.addEventListener('paste', (ev) => addFiles([...(ev.clipboardData?.files || [])]));
})();
