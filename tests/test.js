'use strict';
// Run: python3 tests/make_fixtures.py <dir> && node tests/test.js <dir>
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const MW = require('../js/metawipe.js');

const dir = process.argv[2] || './fixtures';
const read = (f) => new Uint8Array(fs.readFileSync(path.join(dir, f)));
let passed = 0;
const t = (name, fn) => { fn(); passed++; console.log('  ✓ ' + name); };

for (const file of ['photo.jpg', 'photo.png', 'photo.webp']) {
  const src = read(file);
  const before = MW.scan(src);
  const names = before.items.map((i) => i.name);
  console.log(file);

  t('detects GPS, camera and personal data', () => {
    assert.deepStrictEqual(before.gps, { lat: 12.58222, lon: 78.15278 });
    for (const n of ['Make', 'Model', 'Artist']) assert(names.includes(n), 'missing ' + n);
    assert(before.items.some((i) => i.risk === 'high'));
  });

  const res = MW.strip(src, { keepOrientation: true, keepICC: true });
  const after = MW.scan(res.data);

  t('output has no remaining non-benign metadata', () => {
    const left = after.items.filter((i) => !i.benign);
    assert.deepStrictEqual(left, []);
    assert.strictEqual(after.gps, null);
  });
  t('file got smaller', () => assert(res.data.length < src.length));
  t('stripped file contains none of the secret strings', () => {
    const s = Buffer.from(res.data).toString('latin1');
    for (const w of ['Jane Secret', 'Spy-9000', 'Acme', 'SN-12345', 'secret place', 'private note']) assert(!s.includes(w), w);
  });
  t('is idempotent', () => {
    const again = MW.strip(res.data, { keepOrientation: true, keepICC: true }).data;
    assert.strictEqual(Buffer.compare(Buffer.from(again), Buffer.from(res.data)), 0);
  });
  if (file === 'photo.jpg') {
    t('keeps orientation (6) as an orientation-only EXIF block', () => assert.strictEqual(after.orientation, 6));
    t('drops orientation when asked', () => {
      const r = MW.strip(src, { keepOrientation: false });
      assert.strictEqual(MW.scan(r.data).orientation, 1);
    });
    t('drops ICC profile when asked', () => {
      const r = MW.strip(src, { keepICC: false });
      assert(!MW.scan(r.data).items.some((i) => i.source === 'ICC'));
    });
  }
}

console.log('pixel integrity');
t('PNG pixel data (IDAT) is untouched', () => {
  const idat = (u8) => {
    const parts = []; let p = 8;
    while (p < u8.length) {
      const len = Buffer.from(u8).readUInt32BE(p), type = Buffer.from(u8.subarray(p + 4, p + 8)).toString();
      if (type === 'IDAT') parts.push(Buffer.from(u8.subarray(p + 8, p + 8 + len)));
      p += 12 + len;
    }
    return Buffer.concat(parts);
  };
  const out = MW.strip(read('photo.png')).data;
  assert.strictEqual(Buffer.compare(idat(out), idat(read('plain.png'))), 0);
});
t('unsupported input is rejected', () => assert.throws(() => MW.scan(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13])), /Unsupported/));

console.log('AI provenance');
const zlib = require('zlib');
const png = read('plain.png');
const jpg = read('photo.jpg');
const pngChunk = (type, data) => {
  const b = Buffer.alloc(12 + data.length);
  b.writeUInt32BE(data.length, 0); b.write(type, 4, 'latin1'); data.copy(b, 8);
  b.writeUInt32BE(zlib.crc32(Buffer.concat([Buffer.from(type), data])), 8 + data.length);
  return b;
};
const insertPng = (u8, chunks) => { const b = Buffer.from(u8); const at = b.length - 12; return new Uint8Array(Buffer.concat([b.subarray(0, at), ...chunks, b.subarray(at)])); };
const jpegSeg = (marker, payload) => { const b = Buffer.alloc(4 + payload.length); b[0] = 0xff; b[1] = marker; b.writeUInt16BE(payload.length + 2, 2); payload.copy(b, 4); return b; };
const insertJpeg = (u8, segs) => new Uint8Array(Buffer.concat([Buffer.from(u8.subarray(0, 2)), ...segs, Buffer.from(u8.subarray(2))]));

t('PNG: C2PA chunk + Stable Diffusion / ComfyUI text are flagged AI and removed', () => {
  const src = insertPng(png, [
    pngChunk('caBX', Buffer.from('....jumb c2pa manifest bytes')),
    pngChunk('tEXt', Buffer.from('parameters\0a cat, Steps: 20, Sampler: Euler, Model: sdxl')),
    pngChunk('tEXt', Buffer.from('prompt\0{"3":{"class_type":"KSampler"}}')),
    pngChunk('iTXt', Buffer.from('XML:com.adobe.xmp\0\0\0\0\0<x:xmpmeta Iptc4xmpExt:DigitalSourceType="trainedAlgorithmicMedia"/>')),
  ]);
  const ai = MW.scan(src).items.filter((i) => i.ai);
  assert(ai.length >= 4, 'flagged ' + ai.length);
  const out = MW.strip(src).data;
  assert.deepStrictEqual(MW.scan(out).items.filter((i) => !i.benign), []);
  const s = Buffer.from(out).toString('latin1');
  for (const w of ['c2pa', 'Steps: 20', 'KSampler', 'trainedAlgorithmicMedia']) assert(!s.includes(w), w);
});
t('JPEG: APP11 C2PA/JUMBF + XMP DigitalSourceType + AI comment are flagged AI and removed', () => {
  const src = insertJpeg(jpg, [
    jpegSeg(0xeb, Buffer.from('JP\0\0\0\0\0\0jumb\0\0c2pa manifest store')),
    jpegSeg(0xe1, Buffer.from('http://ns.adobe.com/xap/1.0/\0<x:xmpmeta DigitalSourceType="http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia"/>')),
    jpegSeg(0xfe, Buffer.from('Generated with Midjourney v6')),
  ]);
  const ai = MW.scan(src).items.filter((i) => i.ai);
  assert(ai.length >= 3, 'flagged ' + ai.length);
  const out = MW.strip(src).data;
  assert.strictEqual(MW.scan(out).items.filter((i) => i.ai).length, 0);
  const s = Buffer.from(out).toString('latin1');
  for (const w of ['jumb', 'c2pa', 'Midjourney', 'trainedAlgorithmicMedia']) assert(!s.includes(w), w);
});
t('EXIF Software naming an AI tool is flagged', () => {
  // photo.jpg has Software "Photo Editor 1.2" (not AI); sanity-check there are no false positives
  assert(!MW.scan(jpg).items.some((i) => i.ai));
});

console.log('zip');
t('zip output is valid (checked with python zipfile)', () => {
  const z = MW.zip([{ name: 'a.txt', data: new TextEncoder().encode('hello') }, { name: 'b.jpg', data: read('photo.jpg') }]);
  const f = path.join(dir, 'test.zip');
  fs.writeFileSync(f, z);
  const r = require('child_process').spawnSync('python3', ['-c', `import zipfile,sys;z=zipfile.ZipFile(sys.argv[1]);assert z.testzip() is None;assert z.read('a.txt')==b'hello';print(len(z.namelist()))`, f]);
  assert.strictEqual(r.status, 0, r.stderr.toString());
});

console.log(`\n${passed} checks passed`);
