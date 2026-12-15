/*!
 * MetaWipe core — lossless metadata scanner & stripper for JPEG, PNG and WebP.
 * Works in browsers and Node. No dependencies. Image pixels are never re-encoded:
 * metadata segments/chunks are simply dropped from the container.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.MetaWipe = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ---------- helpers ----------
  const ascii = (u8, s, n) => {
    let r = '';
    for (let i = s; i < Math.min(s + n, u8.length); i++) r += String.fromCharCode(u8[i]);
    return r;
  };
  const startsWith = (u8, s, str) => ascii(u8, s, str.length) === str;
  const u32be = (u8, p) => ((u8[p] << 24) | (u8[p + 1] << 16) | (u8[p + 2] << 8) | u8[p + 3]) >>> 0;
  const u32le = (u8, p) => ((u8[p + 3] << 24) | (u8[p + 2] << 16) | (u8[p + 1] << 8) | u8[p]) >>> 0;
  const concat = (parts) => {
    let n = 0;
    for (const p of parts) n += p.length;
    const out = new Uint8Array(n);
    let o = 0;
    for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
  };
  const clip = (s, n = 90) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
  const clean = (s) => s.replace(/[\u0000-\u001f]+/g, ' ').trim();
  const kb = (n) => (n < 1024 ? n + ' B' : (n / 1024).toFixed(n < 10240 ? 1 : 0) + ' KB');

  // ---------- AI-provenance detection ----------
  // Generator names / markers found in EXIF, XMP, PNG text and comments.
  const AI_RE = /trainedAlgorithmicMedia|compositeSynthetic|algorithmicMedia|c2pa|contentcredentials|midjourney|dall[\s·.\-]?e|openai|stable[\s_-]?diffusion|sdxl|comfyui|automatic1111|invokeai|novelai|firefly|leonardo\.?ai|ideogram|imagen|gemini|nano[\s-]?banana|flux|runway|sora|dreamstudio|civitai|synthid|ai[\s-]generated|generated (?:by|with) ai/i;
  const AI_KEYS = new Set(['parameters', 'prompt', 'workflow', 'invokeai_metadata', 'invokeai_graph', 'sd-metadata', 'dream', 'generation_data', 'negative_prompt', 'seed']);
  const isAI = (s) => AI_RE.test(s);

  function detectType(u8) {
    if (u8.length > 3 && u8[0] === 0xff && u8[1] === 0xd8 && u8[2] === 0xff) return 'jpeg';
    if (u8.length > 8 && u32be(u8, 0) === 0x89504e47 && u32be(u8, 4) === 0x0d0a1a0a) return 'png';
    if (u8.length > 12 && startsWith(u8, 0, 'RIFF') && startsWith(u8, 8, 'WEBP')) return 'webp';
    return null;
  }
  const MIME = { jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
  const EXT = { jpeg: 'jpg', png: 'png', webp: 'webp' };

  // ---------- EXIF (TIFF) parser ----------
  const TAGS_IFD0 = {
    0x010e: 'ImageDescription', 0x010f: 'Make', 0x0110: 'Model', 0x0112: 'Orientation',
    0x0131: 'Software', 0x0132: 'DateTime', 0x013b: 'Artist', 0x013c: 'HostComputer', 0x8298: 'Copyright',
  };
  const TAGS_EXIF = {
    0x829a: 'ExposureTime', 0x829d: 'FNumber', 0x8827: 'ISO', 0x9003: 'DateTimeOriginal',
    0x9004: 'DateTimeDigitized', 0x920a: 'FocalLength', 0x927c: 'MakerNote', 0x9286: 'UserComment',
    0xa420: 'ImageUniqueID', 0xa430: 'CameraOwnerName', 0xa431: 'BodySerialNumber',
    0xa433: 'LensMake', 0xa434: 'LensModel', 0xa435: 'LensSerialNumber',
  };
  const RISK = {
    Artist: 'high', CameraOwnerName: 'high', BodySerialNumber: 'high', LensSerialNumber: 'high',
    ImageUniqueID: 'high', HostComputer: 'high',
    Make: 'med', Model: 'med', LensModel: 'med', LensMake: 'med', DateTime: 'med', DateTimeOriginal: 'med',
    DateTimeDigitized: 'med', ImageDescription: 'med', UserComment: 'med', MakerNote: 'med', Copyright: 'med',
    Software: 'low',
  };
  const TYPE_SIZE = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8 };

  function parseExif(u8, start, end) {
    const out = { fields: [], orientation: 1, gps: null, thumbnail: false, other: 0 };
    if (end - start < 8) return out;
    const dv = new DataView(u8.buffer, u8.byteOffset + start, end - start);
    const bom = dv.getUint16(0);
    if (bom !== 0x4949 && bom !== 0x4d4d) return out;
    const le = bom === 0x4949;
    if (dv.getUint16(2, le) !== 42) return out;
    const gpsRaw = {};
    let gpsCount = 0;

    const readVal = (type, count, valPos) => {
      const unit = TYPE_SIZE[type];
      if (!unit || count < 1) return null;
      const size = unit * count;
      const off = size <= 4 ? valPos : dv.getUint32(valPos, le);
      if (off + size > dv.byteLength) return null;
      const n = Math.min(count, 32);
      switch (type) {
        case 2: {
          let s = '';
          for (let i = 0; i < count; i++) { const c = dv.getUint8(off + i); if (!c) break; s += String.fromCharCode(c); }
          return s;
        }
        case 1: case 7:
          if (count > 16) return { bytes: count };
          return Array.from({ length: n }, (_, i) => dv.getUint8(off + i));
        case 3: return Array.from({ length: n }, (_, i) => dv.getUint16(off + i * 2, le));
        case 4: return Array.from({ length: n }, (_, i) => dv.getUint32(off + i * 4, le));
        case 9: return Array.from({ length: n }, (_, i) => dv.getInt32(off + i * 4, le));
        case 5: return Array.from({ length: n }, (_, i) => {
          const d = dv.getUint32(off + i * 8 + 4, le);
          return d ? dv.getUint32(off + i * 8, le) / d : 0;
        });
        case 10: return Array.from({ length: n }, (_, i) => {
          const d = dv.getInt32(off + i * 8 + 4, le);
          return d ? dv.getInt32(off + i * 8, le) / d : 0;
        });
        default: return null;
      }
    };
    const fmt = (v) => {
      if (v == null) return '';
      if (typeof v === 'string') return clip(clean(v));
      if (v.bytes) return v.bytes + ' bytes';
      const f = v.map((x) => (Number.isInteger(x) ? x : +x.toFixed(4)));
      return f.length === 1 ? String(f[0]) : f.join(', ');
    };

    const seen = new Set();
    const readIFD = (off, group, depth) => {
      if (depth > 3 || seen.has(off) || off + 2 > dv.byteLength) return;
      seen.add(off);
      const n = dv.getUint16(off, le);
      for (let i = 0; i < n; i++) {
        const e = off + 2 + i * 12;
        if (e + 12 > dv.byteLength) break;
        const tag = dv.getUint16(e, le), type = dv.getUint16(e + 2, le), count = dv.getUint32(e + 4, le);
        if (group === 'IFD0' && tag === 0x8769) { readIFD(dv.getUint32(e + 8, le), 'Exif', depth + 1); continue; }
        if (group === 'IFD0' && tag === 0x8825) { readIFD(dv.getUint32(e + 8, le), 'GPS', depth + 1); continue; }
        if (group === 'GPS') {
          gpsCount++;
          if (tag >= 1 && tag <= 4) gpsRaw[tag] = readVal(type, count, e + 8);
          continue;
        }
        if (group === 'IFD1') {
          if (tag === 0x0201 || tag === 0x0202) out.thumbnail = true;
          continue;
        }
        const name = (group === 'IFD0' ? TAGS_IFD0 : TAGS_EXIF)[tag];
        if (!name) { out.other++; continue; }
        const v = readVal(type, count, e + 8);
        if (name === 'Orientation' && v && v[0] >= 1 && v[0] <= 8) out.orientation = v[0];
        out.fields.push({ group, name, value: name === 'MakerNote' ? kb(count) : fmt(v), risk: RISK[name] || 'low' });
      }
      if (group === 'IFD0') {
        const next = dv.getUint32(off + 2 + n * 12, le);
        if (next) readIFD(next, 'IFD1', depth + 1);
      }
    };
    try { readIFD(dv.getUint32(4, le), 'IFD0', 0); } catch (_) { /* truncated EXIF: keep what we have */ }

    if (gpsCount) {
      const dms = (a) => (Array.isArray(a) && a.length >= 3 ? a[0] + a[1] / 60 + a[2] / 3600 : null);
      const lat = dms(gpsRaw[2]), lon = dms(gpsRaw[4]);
      if (lat != null && lon != null) {
        out.gps = {
          lat: +(lat * (gpsRaw[1] === 'S' ? -1 : 1)).toFixed(5),
          lon: +(lon * (gpsRaw[3] === 'W' ? -1 : 1)).toFixed(5),
        };
      }
      out.gpsCount = gpsCount;
    }
    return out;
  }

  // Turn an EXIF parse into report items.
  function exifItems(ex, items) {
    if (ex.gps) items.push({ source: 'EXIF', name: 'GPS location', value: ex.gps.lat + ', ' + ex.gps.lon, risk: 'high' });
    else if (ex.gpsCount) items.push({ source: 'EXIF', name: 'GPS data', value: ex.gpsCount + ' fields', risk: 'high' });
    const orientationOnly = ex.fields.length === 1 && ex.fields[0].name === 'Orientation' && !ex.gps && !ex.thumbnail && !ex.other;
    if (orientationOnly) {
      items.push({ source: 'EXIF', name: 'Orientation', value: ex.fields[0].value, risk: 'low', benign: true });
      return;
    }
    for (const f of ex.fields) items.push({ source: 'EXIF', name: f.name, value: f.value, risk: f.risk, ai: isAI(f.value) || undefined });
    if (ex.thumbnail) items.push({ source: 'EXIF', name: 'Embedded thumbnail', value: 'preview image of the original', risk: 'med' });
    if (ex.other) items.push({ source: 'EXIF', name: 'Other technical tags', value: ex.other + ' tags', risk: 'low' });
  }

  // ---------- JPEG ----------
  function jpegSegments(u8) {
    const segs = [{ m: 0xd8, s: 0, e: 2 }];
    const n = u8.length;
    let p = 2;
    while (p < n) {
      if (u8[p] !== 0xff) { segs.push({ trailing: true, s: p, e: n }); break; }
      const m = u8[p + 1];
      if (m === 0xff) { p++; continue; }
      if (m === 0xd9) {
        segs.push({ m, s: p, e: p + 2 });
        p += 2;
        if (p < n) segs.push({ trailing: true, s: p, e: n });
        break;
      }
      if (m === 0x01 || (m >= 0xd0 && m <= 0xd8)) { segs.push({ m, s: p, e: p + 2 }); p += 2; continue; }
      if (p + 4 > n) break;
      const e = Math.min(p + 2 + ((u8[p + 2] << 8) | u8[p + 3]), n);
      segs.push({ m, s: p, e });
      p = e;
      if (m === 0xda) {
        let q = p;
        while (q < n - 1) {
          if (u8[q] === 0xff) {
            const b = u8[q + 1];
            if (b !== 0x00 && b !== 0xff && !(b >= 0xd0 && b <= 0xd7)) break;
          }
          q++;
        }
        if (q >= n - 1) q = n;
        segs.push({ entropy: true, s: p, e: q });
        p = q;
      }
    }
    return segs;
  }

  function scanJpeg(u8) {
    const items = [];
    let exif = null;
    for (const g of jpegSegments(u8)) {
      if (g.trailing) { items.push({ source: 'File', name: 'Trailing data', value: kb(g.e - g.s) + ' after end of image', risk: 'med' }); continue; }
      if (g.entropy || !g.m) continue;
      const m = g.m, d = g.s + 4;
      if (m === 0xe1 && startsWith(u8, d, 'Exif\0\0')) {
        const ex = parseExif(u8, d + 6, g.e);
        if (!exif) exif = ex;
        exifItems(ex, items);
      } else if (m === 0xe1 && startsWith(u8, d, 'http://ns.adobe.com/')) {
        const ai = isAI(ascii(u8, d, g.e - d));
        items.push({ source: 'XMP', name: 'XMP packet', value: kb(g.e - g.s) + (ai ? ' · contains AI-generation markers' : ' (editing history, authorship, keywords)'), risk: ai ? 'high' : 'med', ai: ai || undefined });
      } else if (m === 0xeb && /jumb|c2pa/i.test(ascii(u8, d, 48))) {
        items.push({ source: 'C2PA', name: 'Content Credentials (C2PA)', value: kb(g.e - g.s) + ' signed provenance manifest', risk: 'high', ai: true });
      } else if (m === 0xed) {
        items.push({ source: 'IPTC', name: 'Photoshop / IPTC block', value: kb(g.e - g.s) + ' (captions, credits, keywords)', risk: 'med' });
      } else if (m === 0xfe) {
        { const txt = ascii(u8, d, g.e - d); items.push({ source: 'Comment', name: 'JPEG comment', value: clip(clean(txt)), risk: 'med', ai: isAI(txt) || undefined }); }
      } else if (m === 0xe2 && startsWith(u8, d, 'ICC_PROFILE\0')) {
        items.push({ source: 'ICC', name: 'Color profile', value: kb(g.e - g.s), risk: 'low', benign: true, optional: true });
      } else if (m === 0xe2 && startsWith(u8, d, 'MPF\0')) {
        items.push({ source: 'File', name: 'Multi-picture data', value: kb(g.e - g.s), risk: 'low' });
      } else if (m === 0xe0) {
        if (!startsWith(u8, d, 'JFIF\0')) items.push({ source: 'File', name: 'JFIF extension', value: kb(g.e - g.s), risk: 'low' });
        else if (g.e - g.s > 18 && (u8[g.s + 16] || u8[g.s + 17])) items.push({ source: 'File', name: 'JFIF thumbnail', value: kb(g.e - g.s), risk: 'med' });
      } else if (m >= 0xe1 && m <= 0xef && m !== 0xee) {
        items.push({ source: 'File', name: 'Application data (APP' + (m - 0xe0) + ')', value: clip(clean(ascii(u8, d, 16))) + ' · ' + kb(g.e - g.s), risk: 'low' });
      }
    }
    return { items, exif };
  }

  function stripJpeg(u8, o) {
    const segs = jpegSegments(u8);
    let orientation = 1;
    for (const g of segs) {
      if (g.m === 0xe1 && startsWith(u8, g.s + 4, 'Exif\0\0')) { orientation = parseExif(u8, g.s + 10, g.e).orientation; break; }
    }
    const out = [];
    let insertAt = 1; // right after SOI unless a JFIF header comes first
    for (const g of segs) {
      if (g.trailing) continue;
      if (g.entropy || !g.m) { out.push(u8.subarray(g.s, g.e)); continue; }
      const m = g.m, d = g.s + 4;
      if (m >= 0xe0 && m <= 0xef) {
        if (m === 0xe0 && startsWith(u8, d, 'JFIF\0')) {
          let seg = u8.subarray(g.s, g.e);
          if (g.e - g.s > 18 || u8[g.s + 16] || u8[g.s + 17]) { // drop embedded thumbnail
            seg = u8.slice(g.s, g.s + 18);
            seg[2] = 0; seg[3] = 16; seg[16] = 0; seg[17] = 0;
          }
          out.push(seg);
          insertAt = out.length;
        } else if (m === 0xe2 && o.keepICC && startsWith(u8, d, 'ICC_PROFILE\0')) out.push(u8.subarray(g.s, g.e));
        else if (m === 0xee && startsWith(u8, d, 'Adobe')) out.push(u8.subarray(g.s, g.e)); // affects colour decoding
        continue;
      }
      if (m === 0xfe) continue;
      out.push(u8.subarray(g.s, g.e));
    }
    // Re-insert a minimal EXIF block that carries only the orientation so photos don't turn sideways.
    if (o.keepOrientation && orientation > 1) {
      const seg = new Uint8Array([
        0xff, 0xe1, 0x00, 0x22, 0x45, 0x78, 0x69, 0x66, 0x00, 0x00,
        0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08,
        0x00, 0x01, 0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00, orientation, 0x00, 0x00,
        0x00, 0x00, 0x00, 0x00,
      ]);
      out.splice(insertAt, 0, seg);
    }
    return concat(out);
  }

  // ---------- PNG ----------
  function pngChunks(u8) {
    const chunks = [];
    let p = 8;
    while (p + 12 <= u8.length) {
      const len = u32be(u8, p), type = ascii(u8, p + 4, 4), e = p + 12 + len;
      if (e > u8.length) break;
      chunks.push({ type, s: p, e, ds: p + 8, de: p + 8 + len });
      p = e;
      if (type === 'IEND') break;
    }
    return { chunks, trailing: p < u8.length ? { s: p, e: u8.length } : null };
  }
  const PNG_KEEP = new Set(['IHDR', 'PLTE', 'IDAT', 'IEND', 'tRNS', 'gAMA', 'cHRM', 'sRGB', 'sBIT', 'bKGD', 'hIST', 'pHYs', 'cICP', 'acTL', 'fcTL', 'fdAT']);

  function scanPng(u8) {
    const items = [];
    let exif = null;
    const { chunks, trailing } = pngChunks(u8);
    for (const c of chunks) {
      const t = c.type;
      if (t === 'tEXt') {
        const z = u8.indexOf(0, c.ds);
        const key = ascii(u8, c.ds, Math.min(z < 0 ? 0 : z - c.ds, 80));
        const val = ascii(u8, z + 1, c.de - z - 1);
        const ai = AI_KEYS.has(key.toLowerCase()) || isAI(key + ' ' + val);
        items.push({ source: 'PNG text', name: key || 'Text', value: ai ? 'AI generation data · ' + clip(clean(val), 60) : clip(clean(val)), risk: ai ? 'high' : 'med', ai: ai || undefined });
      } else if (t === 'zTXt') {
        const z = u8.indexOf(0, c.ds);
        items.push({ source: 'PNG text', name: ascii(u8, c.ds, Math.min(z < 0 ? 0 : z - c.ds, 80)) || 'Text', value: 'compressed text', risk: 'med' });
      } else if (t === 'iTXt') {
        const z = u8.indexOf(0, c.ds);
        const key = ascii(u8, c.ds, Math.min(z < 0 ? 0 : z - c.ds, 80)) || 'Text';
        const isXmp = key === 'XML:com.adobe.xmp';
        const ai = AI_KEYS.has(key.toLowerCase()) || isAI(ascii(u8, c.ds, c.de - c.ds));
        items.push({ source: isXmp ? 'XMP' : 'PNG text', name: isXmp ? 'XMP packet' : key, value: kb(c.de - c.ds) + (ai ? ' · contains AI-generation markers' : ''), risk: ai ? 'high' : 'med', ai: ai || undefined });
      } else if (t === 'caBX') {
        items.push({ source: 'C2PA', name: 'Content Credentials (C2PA)', value: kb(c.de - c.ds) + ' signed provenance manifest', risk: 'high', ai: true });
      } else if (t === 'eXIf') {
        const ex = parseExif(u8, c.ds, c.de);
        if (!exif) exif = ex;
        exifItems(ex, items);
      } else if (t === 'tIME') {
        items.push({ source: 'PNG', name: 'Last-modified time', value: u8[c.ds] * 256 + u8[c.ds + 1] + '-' + u8[c.ds + 2] + '-' + u8[c.ds + 3], risk: 'med' });
      } else if (t === 'iCCP') {
        items.push({ source: 'ICC', name: 'Color profile', value: kb(c.de - c.ds), risk: 'low', benign: true, optional: true });
      } else if (!PNG_KEEP.has(t) && /^[a-z]/.test(t)) {
        items.push({ source: 'PNG', name: 'Private chunk "' + t + '"', value: kb(c.e - c.s), risk: 'low' });
      }
    }
    if (trailing) items.push({ source: 'File', name: 'Trailing data', value: kb(trailing.e - trailing.s) + ' after end of image', risk: 'med' });
    return { items, exif };
  }

  function stripPng(u8, o) {
    const { chunks } = pngChunks(u8);
    const out = [u8.subarray(0, 8)];
    for (const c of chunks) {
      if (PNG_KEEP.has(c.type) || (o.keepICC && c.type === 'iCCP')) out.push(u8.subarray(c.s, c.e));
    }
    return concat(out);
  }

  // ---------- WebP ----------
  function webpChunks(u8) {
    const end = Math.min(u8.length, u32le(u8, 4) + 8);
    const chunks = [];
    let p = 12;
    while (p + 8 <= end) {
      const type = ascii(u8, p, 4), size = u32le(u8, p + 4);
      const ds = p + 8, de = Math.min(ds + size, u8.length);
      chunks.push({ type, s: p, ds, de, e: Math.min(ds + size + (size & 1), u8.length) });
      p = ds + size + (size & 1);
    }
    return { chunks, trailing: end < u8.length ? { s: end, e: u8.length } : null };
  }

  function scanWebp(u8) {
    const items = [];
    let exif = null;
    const { chunks, trailing } = webpChunks(u8);
    for (const c of chunks) {
      if (c.type === 'EXIF') {
        const s = startsWith(u8, c.ds, 'Exif\0\0') ? c.ds + 6 : c.ds;
        const ex = parseExif(u8, s, c.de);
        if (!exif) exif = ex;
        exifItems(ex, items);
      } else if (c.type === 'XMP ') {
        const ai = isAI(ascii(u8, c.ds, c.de - c.ds));
        items.push({ source: 'XMP', name: 'XMP packet', value: kb(c.de - c.ds) + (ai ? ' · contains AI-generation markers' : ''), risk: ai ? 'high' : 'med', ai: ai || undefined });
      } else if (c.type === 'C2PA') {
        items.push({ source: 'C2PA', name: 'Content Credentials (C2PA)', value: kb(c.de - c.ds) + ' signed provenance manifest', risk: 'high', ai: true });
      } else if (c.type === 'ICCP') {
        items.push({ source: 'ICC', name: 'Color profile', value: kb(c.de - c.ds), risk: 'low', benign: true, optional: true });
      }
    }
    if (trailing) items.push({ source: 'File', name: 'Trailing data', value: kb(trailing.e - trailing.s), risk: 'med' });
    return { items, exif };
  }

  function stripWebp(u8, o) {
    const { chunks } = webpChunks(u8);
    const body = [];
    for (const c of chunks) {
      const keep = ['VP8 ', 'VP8L', 'VP8X', 'ALPH', 'ANIM', 'ANMF'].includes(c.type) || (o.keepICC && c.type === 'ICCP');
      if (!keep) continue;
      let seg = u8.subarray(c.s, c.e);
      if (seg.length & 1) seg = concat([seg, new Uint8Array(1)]);
      if (c.type === 'VP8X') {
        seg = seg.slice();
        seg[8] &= ~(0x08 | 0x04 | (o.keepICC ? 0 : 0x20)); // clear EXIF, XMP (and ICC) flags
      }
      body.push(seg);
    }
    const size = 4 + body.reduce((a, b) => a + b.length, 0);
    const head = new Uint8Array(12);
    head.set([0x52, 0x49, 0x46, 0x46, size & 255, (size >> 8) & 255, (size >> 16) & 255, (size >>> 24) & 255, 0x57, 0x45, 0x42, 0x50]);
    return concat([head, ...body]);
  }

  // ---------- public API ----------
  const SCANNERS = { jpeg: scanJpeg, png: scanPng, webp: scanWebp };
  const STRIPPERS = { jpeg: stripJpeg, png: stripPng, webp: stripWebp };

  /** Inspect an image: returns { type, items[], gps, orientation }. */
  function scan(u8) {
    const type = detectType(u8);
    if (!type) throw new Error('Unsupported format — MetaWipe handles JPEG, PNG and WebP.');
    const { items, exif } = SCANNERS[type](u8);
    return { type, items, gps: exif ? exif.gps : null, orientation: exif ? exif.orientation : 1 };
  }

  /** Strip metadata. opts: { keepOrientation = true, keepICC = true }. */
  function strip(u8, opts) {
    const o = Object.assign({ keepOrientation: true, keepICC: true }, opts);
    const type = detectType(u8);
    if (!type) throw new Error('Unsupported format — MetaWipe handles JPEG, PNG and WebP.');
    const data = STRIPPERS[type](u8, o);
    return { type, mime: MIME[type], ext: EXT[type], data };
  }

  // ---------- ZIP (store only) ----------
  const CRC = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
    return t;
  })();
  const crc32 = (u8) => { let c = 0xffffffff; for (let i = 0; i < u8.length; i++) c = CRC[(c ^ u8[i]) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };

  /** files: [{ name, data: Uint8Array }] -> Uint8Array (.zip) */
  function zip(files) {
    const enc = new TextEncoder();
    const locals = [], centrals = [];
    let offset = 0;
    const d = new Date();
    const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
    const date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
    for (const f of files) {
      const name = enc.encode(f.name), crc = crc32(f.data), size = f.data.length;
      const lh = new DataView(new ArrayBuffer(30));
      lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true);
      lh.setUint16(10, time, true); lh.setUint16(12, date, true);
      lh.setUint32(14, crc, true); lh.setUint32(18, size, true); lh.setUint32(22, size, true); lh.setUint16(26, name.length, true);
      locals.push(new Uint8Array(lh.buffer), name, f.data);
      const ch = new DataView(new ArrayBuffer(46));
      ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint16(8, 0x0800, true);
      ch.setUint16(12, time, true); ch.setUint16(14, date, true);
      ch.setUint32(16, crc, true); ch.setUint32(20, size, true); ch.setUint32(24, size, true); ch.setUint16(28, name.length, true);
      ch.setUint32(42, offset, true);
      centrals.push(new Uint8Array(ch.buffer), name);
      offset += 30 + name.length + size;
    }
    const cdSize = centrals.reduce((a, b) => a + b.length, 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
    end.setUint32(12, cdSize, true); end.setUint32(16, offset, true);
    return concat([...locals, ...centrals, new Uint8Array(end.buffer)]);
  }

  return { scan, strip, zip, detectType, formatSize: kb };
});
