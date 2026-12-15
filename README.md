# MetaWipe

A modern, privacy-first tool that removes EXIF and other hidden metadata from images — **entirely in your browser**. No uploads, no servers, no dependencies, no build step.

## Features

- **Lossless** — metadata is cut out of the file container; pixel data is never re-encoded.
- **Formats:** JPEG, PNG, WebP (including animated PNG/WebP).
- **Reads & removes:** EXIF (GPS, camera make/model, serial numbers, timestamps, owner), XMP, IPTC/Photoshop blocks, JPEG comments, PNG text/time/private chunks, embedded thumbnails, trailing data.
- **AI tags:** detects and removes C2PA / Content Credentials manifests (JPEG APP11, PNG `caBX`, WebP `C2PA`), XMP `DigitalSourceType` markers (e.g. `trainedAlgorithmicMedia`), Stable Diffusion / ComfyUI / InvokeAI PNG text (`parameters`, `prompt`, `workflow`…), and generator names in EXIF/comments (Midjourney, DALL·E, Firefly, Gemini, Flux…).
- **Shows you what was found**, ranked by risk, with GPS coordinates decoded.
- **Verifies** each output by re-scanning it.
- **Options:** keep JPEG orientation (photos don't turn sideways), keep ICC colour profile.
- Batch processing, drag & drop / paste, download singly or as a `.zip`.
- Strict Content-Security-Policy (`connect-src 'none'`): the page cannot make network requests.

## Use it

Open `index.html` through any static server (or GitHub Pages):

```bash
python3 -m http.server 8000   # then visit http://localhost:8000
```

## Use the core as a library

`js/metawipe.js` works in browsers and Node:

```js
const MW = require('./js/metawipe.js');
const report = MW.scan(bytes);                      // { type, items[], gps, orientation }
const { data, mime, ext } = MW.strip(bytes, { keepOrientation: true, keepICC: true });
```

## Tests

```bash
python3 tests/make_fixtures.py fixtures   # needs Pillow
node tests/test.js fixtures
```

## Limitations

- HEIC/HEIF, TIFF, GIF and RAW are not supported (browsers can't decode HEIC without a large library; export to JPEG first).
- Orientation is preserved for JPEG only.
- Metadata burned into the image pixels (watermarks, visible text) is out of scope.

- **Invisible AI watermarks** (e.g. SynthID, Stable Signature) are embedded in the pixels themselves, not in metadata. MetaWipe cannot remove them without altering the image.

## License

MIT
