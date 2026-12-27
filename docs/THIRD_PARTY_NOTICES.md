# Third-Party Notices

Jarvis (NEMESIS) includes or depends on the third-party software, models and data listed here. This file is generated from the installed dependency trees on 2026-12-03; regenerate it whenever dependencies change (method at the end). Licences are taken from package metadata or the licence file that ships with the component. Nothing here is guessed: where a licence could not be established the entry says `UNKNOWN` with the reason.

This list covers third-party components only. Code and media ported from the commercial reference app are not third-party open-source material and are not covered by any licence listed here; see [SOURCE_PROVENANCE.md](SOURCE_PROVENANCE.md) and [LICENSING_AND_ATTRIBUTION.md](LICENSING_AND_ATTRIBUTION.md).

Full licence texts are not reproduced in this file, except freefall's MIT notice (section 3a), which the installer also ships. A distributable build must ship the texts themselves (see "What a release must include" in LICENSING_AND_ATTRIBUTION.md).

**Update, 23 Dec 2026: the shipped notices are generated.** The installer now carries `resources/licenses/THIRD_PARTY_NOTICES.txt`, written at build time by `tools/gen-notices.js` (run by `tools/prepare-dist.js`) from the files that actually go into the installer, with every component's own licence text, an LGPL section with the source offer, and the parts that are fetched on request instead of shipped. `tools/check-package.js` fails a package without it. That file, not this one, is the shipped notice; this document stays the reviewed overview. Since 23 Dec the installer no longer carries: the Claude Code CLI (`claude.exe`, section 7), sherpa-onnx and sherpa-onnx-core (espeak-ng inside), every offline model and the espeak-ng data (section 8), the x264/x265 encoders (replaced by stand-ins without their code), and SpeechRecognition's FLAC programs. The app downloads the CLI and the offline speech pack from their publishers when the user agrees to the terms shown. Details: `docs/qa/LICENSE_AND_DISTRIBUTION_AUDIT.md`, update of 23 Dec.

Contents: 1 npm production tree, 2 Electron runtime and renderer bundle, 3 voice engine, 3a code adapted from freefall, 3b code adapted from ITACHI, 4 computer-control engine, 5 wake-word listener, 6 base interpreter, 7 native libraries inside Python wheels, 8 models and data, 9 fonts and media, 10 how this file is generated.


## 1. Electron main process (npm production dependency tree)

Source: `pnpm licenses list --prod --json` on the installed tree. These are the packages `electron-builder` packs into `app.asar`. Rows checked against `pnpm-lock.yaml` on 2026-12-22, after `@google/genai`, `axios`, `electron-updater` and `open` left the dependencies; packages no longer in the production tree (those four, their own dependencies, and the earlier `exceljs` tree) were dropped.

| Name | Version | Licence | URL |
|---|---|---|---|
| @jitsi/robotjs | 0.6.24 | MIT | https://github.com/jitsi/robotjs |
| @napi-rs/canvas | 0.1.80 | MIT | https://github.com/Brooooooklyn/canvas#readme |
| @napi-rs/canvas-win32-x64-msvc | 0.1.80 | MIT | https://github.com/Brooooooklyn/canvas#readme |
| @noble/hashes | 1.8.0 | MIT | https://paulmillr.com/noble/ |
| @peculiar/asn1-cms | 2.11.1 | MIT | https://github.com/PeculiarVentures/asn1-schema/tree/master/packages/cms#readme |
| @peculiar/asn1-csr | 2.11.1 | MIT | https://github.com/PeculiarVentures/asn1-schema/tree/master/packages/csr#readme |
| @peculiar/asn1-ecc | 2.11.1 | MIT | https://github.com/PeculiarVentures/asn1-schema/tree/master/packages/ecc#readme |
| @peculiar/asn1-pfx | 2.11.1 | MIT | https://github.com/PeculiarVentures/asn1-schema/tree/master/packages/pfx#readme |
| @peculiar/asn1-pkcs8 | 2.11.1 | MIT | https://github.com/PeculiarVentures/asn1-schema/tree/master/packages/pkcs8#readme |
| @peculiar/asn1-pkcs9 | 2.11.1 | MIT | https://github.com/PeculiarVentures/asn1-schema/tree/master/packages/pkcs9#readme |
| @peculiar/asn1-rsa | 2.11.1 | MIT | https://github.com/PeculiarVentures/asn1-schema/tree/master/packages/rsa#readme |
| @peculiar/asn1-schema | 2.11.1 | MIT | https://github.com/PeculiarVentures/asn1-schema/tree/master/packages/schema#readme |
| @peculiar/asn1-x509 | 2.11.1 | MIT | https://github.com/PeculiarVentures/asn1-schema/tree/master/packages/x509#readme |
| @peculiar/asn1-x509-attr | 2.11.1 | MIT | https://github.com/PeculiarVentures/asn1-schema/tree/master/packages/x509-attr#readme |
| @peculiar/utils | 2.0.3 | MIT | https://github.com/PeculiarVentures/pvtsutils#readme |
| @peculiar/x509 | 1.14.3 | MIT | https://github.com/PeculiarVentures/x509#readme |
| @serialport/binding-mock | 10.2.2 | MIT | https://github.com/serialport/binding-mock |
| @serialport/bindings-cpp | 13.0.0 | MIT | https://github.com/serialport/bindings-cpp#readme |
| @serialport/bindings-interface | 1.2.2 | MIT | https://github.com/serialport/bindings-interface |
| @serialport/parser-byte-length | 13.0.0 | MIT | https://github.com/serialport/node-serialport#readme |
| @serialport/parser-cctalk | 13.0.0 | MIT | https://github.com/serialport/node-serialport#readme |
| @serialport/parser-delimiter | 12.0.0 | MIT | https://github.com/serialport/node-serialport#readme |
| @serialport/parser-delimiter | 13.0.0 | MIT | https://github.com/serialport/node-serialport#readme |
| @serialport/parser-inter-byte-timeout | 13.0.0 | MIT | https://github.com/serialport/node-serialport#readme |
| @serialport/parser-packet-length | 13.0.0 | MIT | https://github.com/serialport/node-serialport#readme |
| @serialport/parser-readline | 12.0.0 | MIT | https://github.com/serialport/node-serialport#readme |
| @serialport/parser-readline | 13.0.0 | MIT | https://github.com/serialport/node-serialport#readme |
| @serialport/parser-ready | 13.0.0 | MIT | https://github.com/serialport/node-serialport#readme |
| @serialport/parser-regex | 13.0.0 | MIT | https://github.com/serialport/node-serialport#readme |
| @serialport/parser-slip-encoder | 13.0.0 | MIT | https://github.com/serialport/node-serialport#readme |
| @serialport/parser-spacepacket | 13.0.0 | MIT | https://github.com/serialport/node-serialport#readme |
| @serialport/stream | 13.0.0 | MIT | https://github.com/serialport/node-serialport#readme |
| @xmldom/xmldom | 0.8.15 | MIT | https://github.com/xmldom/xmldom |
| agent-base | 7.1.4 | MIT | https://github.com/TooTallNate/proxy-agents#readme |
| ansi-regex | 5.0.1 | MIT | https://github.com/chalk/ansi-regex#readme |
| ansi-styles | 4.3.0 | MIT | https://github.com/chalk/ansi-styles#readme |
| argparse | 1.0.10 | MIT | https://github.com/nodeca/argparse#readme |
| argparse | 2.0.1 | Python-2.0 | https://github.com/nodeca/argparse#readme |
| asn1.js | 5.4.1 | MIT | https://github.com/indutny/asn1.js |
| asn1js | 3.1.0 | BSD-3-Clause | https://github.com/PeculiarVentures/ASN1.js#readme |
| base64-js | 1.5.1 | MIT | https://github.com/beatgammit/base64-js |
| better-sqlite3 | 13.2.0 | MIT | http://github.com/WiseLibs/better-sqlite3 |
| bn.js | 4.12.5 | MIT | https://github.com/indutny/bn.js |
| buffer-equal-constant-time | 1.0.1 | BSD-3-Clause | https://github.com/goinstant/buffer-equal-constant-time#readme |
| bytestreamjs | 2.0.1 | BSD-3-Clause | https://github.com/PeculiarVentures/ByteStream.js#readme |
| camelcase | 5.3.1 | MIT | https://github.com/sindresorhus/camelcase#readme |
| cliui | 6.0.0 | ISC | https://github.com/yargs/cliui#readme |
| color-convert | 2.0.1 | MIT | https://github.com/Qix-/color-convert#readme |
| color-name | 1.1.4 | MIT | https://github.com/colorjs/color-name |
| core-util-is | 1.0.3 | MIT | https://github.com/isaacs/core-util-is#readme |
| debug | 4.4.0 | MIT | https://github.com/debug-js/debug#readme |
| debug | 4.4.3 | MIT | https://github.com/debug-js/debug#readme |
| decamelize | 1.2.0 | MIT | https://github.com/sindresorhus/decamelize#readme |
| dijkstrajs | 1.0.3 | MIT | https://github.com/tcort/dijkstrajs |
| dingbat-to-unicode | 1.0.2 | BSD-2-Clause | https://github.com/mwilliamson/dingbat-to-unicode#readme |
| dotenv | 17.4.2 | BSD-2-Clause | https://github.com/motdotla/dotenv#readme |
| duck | 0.1.12 | BSD-2-Clause (per shipped LICENSE text; package.json says "BSD") | https://github.com/mwilliamson/duck.js#readme |
| ecdsa-sig-formatter | 1.0.11 | Apache-2.0 | https://github.com/Brightspace/node-ecdsa-sig-formatter#readme |
| emoji-regex | 8.0.0 | MIT | https://mths.be/emoji-regex |
| find-up | 4.1.0 | MIT | https://github.com/sindresorhus/find-up#readme |
| get-caller-file | 2.0.5 | ISC | https://github.com/stefanpenner/get-caller-file#readme |
| http_ece | 1.2.0 | MIT | https://github.com/martinthomson/encrypted-content-encoding |
| https-proxy-agent | 7.0.6 | MIT | https://github.com/TooTallNate/proxy-agents#readme |
| immediate | 3.0.6 | MIT | https://github.com/calvinmetcalf/immediate#readme |
| inherits | 2.0.4 | ISC | https://github.com/isaacs/inherits#readme |
| is-fullwidth-code-point | 3.0.0 | MIT | https://github.com/sindresorhus/is-fullwidth-code-point#readme |
| isarray | 1.0.0 | MIT | https://github.com/juliangruber/isarray |
| js-yaml | 4.3.2 | MIT | https://github.com/nodeca/js-yaml#readme |
| jszip | 3.10.2 | (MIT OR GPL-3.0-or-later) | https://github.com/Stuk/jszip#readme |
| jwa | 2.0.1 | MIT | https://github.com/brianloveswords/node-jwa#readme |
| jws | 4.0.1 | MIT | https://github.com/brianloveswords/node-jws#readme |
| lie | 3.3.0 | MIT | https://github.com/calvinmetcalf/lie#readme |
| locate-path | 5.0.0 | MIT | https://github.com/sindresorhus/locate-path#readme |
| lop | 0.4.2 | BSD-2-Clause | https://github.com/mwilliamson/lop#readme |
| mammoth | 1.13.0 | BSD-2-Clause | https://github.com/mwilliamson/mammoth.js#readme |
| mime-db | 1.54.0 | MIT | https://github.com/jshttp/mime-db#readme |
| mime-types | 3.0.2 | MIT | https://github.com/jshttp/mime-types#readme |
| minimalistic-assert | 1.0.1 | ISC | https://github.com/calvinmetcalf/minimalistic-assert |
| minimist | 1.2.8 | MIT | https://github.com/minimistjs/minimist |
| ms | 2.1.3 | MIT | https://github.com/vercel/ms#readme |
| node-addon-api | 8.3.0 | MIT | https://github.com/nodejs/node-addon-api |
| node-addon-api | 8.9.2 | MIT | https://github.com/nodejs/node-addon-api |
| node-gyp-build | 4.8.4 | MIT | https://github.com/prebuild/node-gyp-build |
| option | 0.2.4 | BSD-2-Clause | https://github.com/mwilliamson/node-options#readme |
| p-limit | 2.3.0 | MIT | https://github.com/sindresorhus/p-limit#readme |
| p-locate | 4.1.0 | MIT | https://github.com/sindresorhus/p-locate#readme |
| p-try | 2.2.0 | MIT | https://github.com/sindresorhus/p-try#readme |
| pako | 1.0.11 | (MIT AND Zlib) | https://github.com/nodeca/pako |
| path-exists | 4.0.0 | MIT | https://github.com/sindresorhus/path-exists#readme |
| pdf-parse | 2.4.5 | Apache-2.0 | https://mehmet-kozan.github.io/pdf-parse/ |
| pdfjs-dist | 5.4.296 | Apache-2.0 | https://mozilla.github.io/pdf.js/ |
| pkijs | 3.4.3 | BSD-3-Clause | https://github.com/PeculiarVentures/PKI.js#readme |
| pngjs | 5.0.0 | MIT | https://github.com/lukeapage/pngjs |
| process-nextick-args | 2.0.1 | MIT | https://github.com/calvinmetcalf/process-nextick-args |
| pvtsutils | 1.3.6 | MIT | https://github.com/PeculiarVentures/pvtsutils#readme |
| pvutils | 1.2.0 | MIT | https://github.com/PeculiarVentures/pvutils#readme |
| qrcode | 1.5.4 | MIT | http://github.com/soldair/node-qrcode |
| readable-stream | 2.3.8 | MIT | https://github.com/nodejs/readable-stream#readme |
| reflect-metadata | 0.2.2 | Apache-2.0 | http://rbuckton.github.io/reflect-metadata |
| require-directory | 2.1.1 | MIT | https://github.com/troygoode/node-require-directory/ |
| require-main-filename | 2.0.0 | ISC | https://github.com/yargs/require-main-filename#readme |
| safe-buffer | 5.1.2 | MIT | https://github.com/feross/safe-buffer |
| safe-buffer | 5.2.1 | MIT | https://github.com/feross/safe-buffer |
| safer-buffer | 2.1.2 | MIT | https://github.com/ChALkeR/safer-buffer#readme |
| screenshot-desktop | 1.15.8 | MIT | https://github.com/bencevans/screenshot-desktop#readme |
| selfsigned | 5.5.0 | MIT | https://github.com/jfromaniello/selfsigned#readme |
| serialport | 13.0.0 | MIT | https://github.com/serialport/node-serialport#readme |
| set-blocking | 2.0.0 | ISC | https://github.com/yargs/set-blocking#readme |
| setimmediate | 1.0.5 | MIT | https://github.com/YuzuJS/setImmediate#readme |
| sprintf-js | 1.0.3 | BSD-3-Clause | https://github.com/alexei/sprintf.js#readme |
| string-width | 4.2.3 | MIT | https://github.com/sindresorhus/string-width#readme |
| string_decoder | 1.1.1 | MIT | https://github.com/nodejs/string_decoder |
| strip-ansi | 6.0.1 | MIT | https://github.com/chalk/strip-ansi#readme |
| systeminformation | 5.33.31 | MIT | https://systeminformation.io |
| tslib | 1.14.1 | 0BSD | https://www.typescriptlang.org/ |
| tslib | 2.9.1 | 0BSD | https://www.typescriptlang.org/ |
| tsyringe | 4.10.0 | MIT | https://github.com/Microsoft/tsyringe#readme |
| underscore | 1.13.8 | MIT | https://underscorejs.org |
| util-deprecate | 1.0.2 | MIT | https://github.com/TooTallNate/util-deprecate |
| web-push | 3.6.7 | MPL-2.0 | https://github.com/web-push-libs/web-push#readme |
| which-module | 2.0.1 | ISC | https://github.com/nexdrew/which-module#readme |
| wrap-ansi | 6.2.0 | MIT | https://github.com/chalk/wrap-ansi#readme |
| ws | 8.23.1 | MIT | https://github.com/websockets/ws |
| xmlbuilder | 10.1.1 | MIT | http://github.com/oozcitak/xmlbuilder-js |
| y18n | 4.0.3 | ISC | https://github.com/yargs/y18n |
| yargs | 15.4.1 | MIT | https://yargs.js.org/ |
| yargs-parser | 18.1.3 | ISC | https://github.com/yargs/yargs-parser#readme |

Packages: 127

## 2. Electron runtime and renderer bundle

### 2.1 Runtime shipped by the installer (devDependencies that end up in the product)

| Name | Version | Licence | URL |
|---|---|---|---|
| Chromium and its bundled components | as shipped in Electron 45.6.0 | BSD-3-Clause plus many others; full list in `LICENSES.chromium.html` beside the executable | https://www.chromium.org/ |
| Electron | 45.6.0 | MIT (`LICENSE.electron.txt` beside the executable) | https://www.electronjs.org/ |
| FFmpeg (`ffmpeg.dll`, Electron's build) | as shipped in Electron 45.6.0 | LGPL-2.1-or-later | https://ffmpeg.org/ |
| Node.js (embedded in Electron) | as shipped in Electron 45.6.0 | MIT and others (listed in `LICENSES.chromium.html`) | https://nodejs.org/ |
| SQLite (compiled into better-sqlite3) | as shipped in better-sqlite3 13.2.0 | Public domain | https://www.sqlite.org/ |

Build-only tools that are not shipped: `electron-builder` 26.x (MIT), `@electron/fuses` 2.1.3 (MIT), `@electron/rebuild` 3.x (MIT), `cross-env` 10.x (MIT). The NSIS installer stub produced by electron-builder is under the zlib/libpng licence (https://nsis.sourceforge.io/License).

### 2.2 Libraries inside the prebuilt renderer bundle (`dist/`)

**Update, 26 Dec 2026:** this bundle was deleted on 14 Dec 2026 (LICENSING_AND_ATTRIBUTION.md, update of that date) and nothing in this subsection ships any more, except the onnxruntime-web and MediaPipe files in `dist/facelock/` and `dist/mediapipe/`, which stay (section 8). The table is kept as the record of the 3 Dec tree.

`dist/` is a prebuilt bundle with no package manifest. The entries below were identified from licence banners and identifiers inside the files. **This subsection is not complete**: the main bundle (`dist/assets/index-*.js`, 4.2 MB) carries 59 `SPDX-License-Identifier: Apache-2.0` banners and other code whose packages cannot all be named without the original build manifest.

| Name | Version | Licence | URL |
|---|---|---|---|
| @mediapipe/tasks-vision (JS and `dist/mediapipe/wasm/*`) | not identifiable from the bundle | Apache-2.0 | https://github.com/google-ai-edge/mediapipe |
| @supabase/supabase-js (with auth-js, storage-js, ssr) | not identifiable from the bundle | MIT (per upstream; no banner in the bundle) | https://github.com/supabase/supabase-js |
| DOMPurify (inside mermaid) | 3.3.1 | Apache-2.0 OR MPL-2.0 | https://github.com/cure53/DOMPurify |
| lucide-react | 0.562.0 | ISC | https://lucide.dev/ |
| marked / remark markdown stack | not identifiable from the bundle | MIT (per upstream; no banner in the bundle) | https://github.com/remarkjs/remark |
| mermaid (`dist/vendor/mermaid.min.js`) | 11.14.0 | MIT | https://mermaid.js.org/ |
| onnxruntime-web (`dist/facelock/ort.wasm.bundle.min.js`, `ort-wasm-simd-threaded.wasm`) | not identifiable from the bundle | MIT | https://github.com/microsoft/onnxruntime |
| React / React DOM | 19.2.5 | MIT | https://react.dev/ |


## 2a. Own UI (`src/renderer`, bundled into `dist/next/`)

Updated 2026-12-09 (commit acd6f94): the rows above three.js were added. The built files in `dist/next/assets/` contain no licence banners at all (no `Copyright`, `@license` or `SPDX` text in the three JS chunks, checked 2026-12-09), so the notices below are the only place these licences are recorded; a release must ship them (see LICENSING_AND_ATTRIBUTION.md, LIC-03).

| Name | Version | Licence | Where | URL |
|---|---|---|---|---|
| three.js | 0.170.0 | MIT, "Copyright © 2010-2024 three.js authors" (`node_modules/three/LICENSE`) | bundled in the `orbScene` chunk, with its addons OrbitControls, EffectComposer, RenderPass, UnrealBloomPass, ShaderPass | https://github.com/mrdoob/three.js |
| React, React DOM, scheduler | 18.3.1, 18.3.1, 0.23.2 | MIT (`node_modules/react/LICENSE`) | the main `index` chunk | https://github.com/facebook/react |
| @pipecat-ai/client-js | 1.18.0 | BSD-2-Clause (`package.json`; **no licence file ships in the package**, the distributor must supply the text) | the main `index` chunk (voice session client) | https://github.com/pipecat-ai/pipecat-client-web |
| @pipecat-ai/small-webrtc-transport | 1.11.4 | BSD-2-Clause (`LICENSE` in the package) | the main `index` chunk | https://github.com/pipecat-ai/pipecat-client-web-transports |
| @mediapipe/tasks-vision | 0.10.35 | Apache-2.0 (`package.json`; **no licence or NOTICE file ships in the package**) | the `meshLoader` chunk; its WASM is the copy in `dist/mediapipe/wasm/` (identical to the package's `wasm/` files after line-ending normalisation, checked 2026-12-09) | https://github.com/google-ai-edge/mediapipe |
| Transitive packages that can reach the bundle | as locked | MIT: @babel/runtime 7.29.17, bowser 2.15.1, clone-deep 4.0.1, dequal 2.0.3, events 3.3.0, is-plain-object 2.0.4, isobject 3.0.1, kind-of 6.0.3, lodash 4.18.1, shallow-clone 3.0.1, typed-emitter 2.1.0, uuid 11.1.1, @sentry/* 8.55.2 (not found in the built bundle); 0BSD: tslib 2.9.1; Apache-2.0: rxjs 7.8.2; BSD-2-Clause: @daily-co/daily-js 0.94.0 (replaced by a stub at build time, `src/renderer/vite.config.mts` alias) | the dependency closure from `pnpm-lock.yaml`; tree-shaking drops some of it. A build-time licence report is needed for an exact list | per package |
| Ultron orb by Sagar Tamang | not known | MIT, as stated in the design file the owner supplied ("Sagar Tamang's Ultron orb (MIT)"). **The original licence text and copyright line are not in this repository and were not read from upstream**; they must be added here before a release. | `orbScene.ts` is a TypeScript port of the orb scene in that design file, changed for this app | not recorded |
| maplibre-gl and its map libraries (added 26 Dec 2026 from `node_modules/*/package.json`; they were already in the generated shipped notices) | maplibre-gl 6.23.0 | BSD-3-Clause: maplibre-gl 6.23.0, @mapbox/vector-tile 3.0.0, pbf 5.2.1; BSD-2-Clause: @mapbox/tiny-sdf 2.3.0, @mapbox/unitbezier 1.0.0; ISC: @mapbox/point-geometry 1.1.0, @maplibre/geojson-vt 7.1.1, @maplibre/maplibre-gl-style-spec 27.6.0, earcut 3.2.5, kdbush 4.1.0, potpack 2.1.0, quickselect 3.0.0, tinyqueue 3.0.0; MIT: @mapbox/jsonlint-lines-primitives 2.0.3, @maplibre/vt-pbf 4.3.5, gl-matrix 3.4.4, json-stringify-pretty-compact 4.0.0, murmurhash-js 1.0.0 (no licence file in the package), protocol-buffers-schema 3.6.1; MIT OR Apache-2.0: @maplibre/mlt 1.6.1 | bundled by Vite for the map view (`src/renderer/features/geomap/mapView.ts`) | https://github.com/maplibre/maplibre-gl-js |

## 3. Voice engine (voice-runtime/venv)

Source: `importlib.metadata` run with that environment's own interpreter (License-Expression, then License, then classifiers).

| Name | Version | Licence | URL |
|---|---|---|---|
| aiofiles | 25.1.0 | Apache-2.0 | https://github.com/Tinche/aiofiles |
| aiohappyeyeballs | 2.7.1 | PSF-2.0 | https://github.com/aio-libs/aiohappyeyeballs |
| aiohttp | 3.14.5 | Apache-2.0 AND MIT | https://github.com/aio-libs/aiohttp |
| aioice | 0.10.2 | BSD-3-Clause | https://github.com/aiortc/aioice |
| aiortc | 1.15.0 | BSD-3-Clause | https://github.com/aiortc/aiortc |
| aiosignal | 1.4.0 | Apache-2.0 | https://github.com/aio-libs/aiosignal |
| annotated-doc | 0.0.5 | MIT | https://github.com/fastapi/annotated-doc |
| annotated-types | 0.8.0 | MIT | https://github.com/annotated-types/annotated-types |
| anthropic | 1.13.0 | MIT | https://github.com/anthropics/anthropic-sdk-python |
| anyio | 4.15.1 | MIT | https://github.com/agronholm/anyio |
| attrs | 26.1.0 | MIT | https://github.com/python-attrs/attrs |
| av | 17.1.0 | BSD-3-Clause | https://github.com/PyAV-Org/PyAV |
| certifi | 2026.7.22 | MPL-2.0 | https://github.com/certifi/python-certifi |
| cffi | 2.1.1 | MIT-0 | https://github.com/python-cffi/cffi |
| charset-normalizer | 3.5.2 | MIT | https://pypi.org/project/charset-normalizer/ |
| claude-agent-sdk | 0.2.178 | MIT | https://github.com/anthropics/claude-agent-sdk-python |
| click | 8.5.0 | BSD-3-Clause | https://github.com/pallets/click/ |
| colorama | 0.4.6 | BSD (variant not stated in metadata) (classifier only) | https://github.com/tartley/colorama |
| cryptography | 50.0.2 | Apache-2.0 OR BSD-3-Clause | https://github.com/pyca/cryptography |
| distro | 1.9.0 | Apache-2.0 | https://github.com/python-distro/distro |
| dnspython | 2.9.0 | ISC | https://www.dnspython.org |
| docopt | 0.6.2 | MIT | http://docopt.org |
| docstring_parser | 0.18.0 | MIT | https://github.com/rr-/docstring_parser |
| et_xmlfile | 2.0.0 | MIT | https://foss.heptapod.net/openpyxl/et_xmlfile |
| fastapi | 0.143.0 | MIT | https://github.com/fastapi/fastapi |
| flatbuffers | 25.12.19 | Apache-2.0 | https://github.com/google/flatbuffers |
| frozenlist | 1.8.0 | Apache-2.0 | https://github.com/aio-libs/frozenlist |
| google-api-core | 2.42.0 | Apache-2.0 | https://github.com/googleapis/google-cloud-python/tree/main/packages/google-api-core |
| google-auth | 2.61.0 | Apache-2.0 | https://github.com/googleapis/google-cloud-python/tree/main/packages/google-auth |
| google-cloud-speech | 2.41.0 | Apache-2.0 | https://github.com/googleapis/google-cloud-python/tree/main/packages/google-cloud-speech |
| google-cloud-texttospeech | 2.38.0 | Apache-2.0 | https://github.com/googleapis/google-cloud-python/tree/main/packages/google-cloud-texttospeech |
| google-crc32c | 1.9.0 | Apache-2.0 | https://github.com/googleapis/python-crc32c |
| google-genai | 2.29.0 | Apache-2.0 | https://github.com/googleapis/python-genai |
| googleapis-common-protos | 1.75.5 | Apache-2.0 | https://github.com/googleapis/google-cloud-python/tree/main/packages/googleapis-common-protos |
| grpcio | 1.84.0 | Apache-2.0 | https://grpc.io |
| grpcio-status | 1.84.0 | Apache-2.0 | https://grpc.io |
| h11 | 0.16.0 | MIT | https://github.com/python-hyper/h11 |
| httpcore | 1.0.9 | BSD-3-Clause | https://www.encode.io/httpcore/ |
| httpcore2 | 2.13.1 | BSD-3-Clause | https://github.com/pydantic/httpx2 |
| httpx | 0.28.1 | BSD-3-Clause | https://github.com/encode/httpx |
| httpx2 | 2.13.1 | BSD-3-Clause | https://github.com/pydantic/httpx2 |
| idna | 3.20 | BSD-3-Clause | https://github.com/kjd/idna |
| ifaddr | 0.2.0 | MIT | https://github.com/pydron/ifaddr |
| jiter | 0.17.0 | MIT | https://github.com/pydantic/jiter/ |
| jsonschema | 4.26.0 | MIT | https://github.com/python-jsonschema/jsonschema |
| jsonschema-specifications | 2025.9.1 | MIT | https://github.com/python-jsonschema/jsonschema-specifications |
| loguru | 0.7.3 | MIT (classifier only) | https://github.com/Delgan/loguru |
| loudness | 0.2.0 | MIT | https://github.com/iver56/loudness |
| lxml | 6.2.1 | BSD-3-Clause (the Windows wheel also carries zlib, libiconv, libxml2, libxslt and libexslt; see section 7) | https://github.com/lxml/lxml |
| Markdown | 3.11 | BSD-3-Clause | https://Python-Markdown.github.io/ |
| mcp | 2.3.0 | MIT | https://modelcontextprotocol.io |
| mcp-types | 2.3.0 | MIT | https://modelcontextprotocol.io |
| multidict | 7.1.0 | Apache-2.0 | https://github.com/aio-libs/multidict |
| num2words | 0.5.14 | LGPL (version not stated in metadata) | https://github.com/savoirfairelinux/num2words |
| numpy | 2.4.6 | BSD-3-Clause AND 0BSD AND MIT AND Zlib AND CC0-1.0 | https://numpy.org |
| onnxruntime | 1.24.4 | MIT | https://onnxruntime.ai |
| openai | 3.28.0 | Apache-2.0 | https://github.com/openai/openai-python |
| openpyxl | 3.1.5 | MIT | https://foss.heptapod.net/openpyxl/openpyxl |
| opentelemetry-api | 1.45.1 | Apache-2.0 | https://github.com/open-telemetry/opentelemetry-python/tree/main/opentelemetry-api |
| packaging | 26.3 | Apache-2.0 OR BSD-2-Clause | https://github.com/pypa/packaging |
| pillow | 12.3.0 | MIT-CMU | https://python-pillow.github.io |
| pip | 26.3 | MIT | https://pip.pypa.io/ |
| pipecat-ai | 1.12.0 | BSD-2-Clause | https://pipecat.ai |
| propcache | 0.5.4 | Apache-2.0 | https://github.com/aio-libs/propcache |
| proto-plus | 1.29.0 | Apache-2.0 | https://github.com/googleapis/google-cloud-python |
| protobuf | 6.33.6 | BSD-3-Clause | https://developers.google.com/protocol-buffers/ |
| pyasn1 | 0.6.4 | BSD-2-Clause | https://github.com/pyasn1/pyasn1 |
| pyasn1_modules | 0.4.2 | BSD (variant not stated in metadata) | https://github.com/pyasn1/pyasn1-modules |
| pycparser | 3.11 | BSD-3-Clause | https://github.com/eliben/pycparser |
| pydantic | 2.14.0 | MIT | https://github.com/pydantic/pydantic |
| pydantic_core | 2.50.0 | MIT | https://github.com/pydantic |
| pyee | 13.0.1 | MIT | https://github.com/jfhbrook/pyee |
| PyJWT | 2.15.1 | MIT | https://github.com/jpadilla/pyjwt |
| pylibsrtp | 1.0.0 | BSD-3-Clause | https://github.com/aiortc/pylibsrtp |
| pyOpenSSL | 26.4.0 | Apache-2.0 | https://github.com/pyca/pyopenssl |
| pypdf | 7.2.0 | BSD-3-Clause | https://github.com/py-pdf/pypdf |
| python-docx | 1.2.0 | MIT | https://github.com/python-openxml/python-docx |
| python-dotenv | 1.2.4 | BSD-3-Clause | https://github.com/theskumar/python-dotenv |
| python-multipart | 0.0.32 | Apache-2.0 | https://github.com/Kludex/python-multipart |
| python-pptx | 1.0.2 | MIT | https://github.com/scanny/python-pptx |
| pywin32 | 312 | PSF-2.0 | https://github.com/mhammond/pywin32 |
| PyYAML | 6.0.3 | MIT | https://github.com/yaml/pyyaml |
| referencing | 0.37.0 | MIT | https://github.com/python-jsonschema/referencing |
| requests | 2.34.2 | Apache-2.0 | https://github.com/psf/requests |
| rpds-py | 2026.9.1 | MIT | https://github.com/crate-py/rpds |
| sentencex | 1.0.31 | MIT | https://github.com/wikimedia/sentencex |
| setuptools | 84.2.1 | MIT | https://github.com/pypa/setuptools |
| sherpa-onnx | 1.13.8 | Apache-2.0 | https://github.com/k2-fsa/sherpa-onnx |
| sherpa-onnx-core | 1.13.8 | Apache-2.0 | https://github.com/k2-fsa/sherpa-onnx |
| sniffio | 1.3.1 | MIT OR Apache-2.0 | https://github.com/python-trio/sniffio |
| soundfile | 0.13.1 | BSD-3-Clause | https://github.com/bastibe/python-soundfile |
| soxr | 1.0.0 | LGPL-2.1-or-later | https://github.com/dofuuz/python-soxr |
| sse-starlette | 3.5.0 | BSD-3-Clause | https://github.com/sysid/sse-starlette |
| starlette | 1.7.0 | BSD-3-Clause | https://github.com/Kludex/starlette |
| tenacity | 9.1.4 | Apache-2.0 | https://github.com/jd/tenacity |
| truststore | 0.10.4 | MIT | https://github.com/sethmlarson/truststore |
| typing-inspection | 0.4.4 | MIT | https://github.com/pydantic/typing-inspection |
| typing_extensions | 4.16.0 | PSF-2.0 | https://github.com/python/typing_extensions |
| urllib3 | 2.8.0 | MIT | https://pypi.org/project/urllib3/ |
| uvicorn | 0.54.0 | BSD-3-Clause | https://uvicorn.dev/ |
| wait_for2 | 0.4.1 | Apache-2.0 | https://github.com/Traktormaster/wait-for2 |
| websockets | 16.1.1 | BSD-3-Clause | https://github.com/python-websockets/websockets |
| wheel | 0.48.0 | MIT | https://github.com/pypa/wheel |
| win32_setctime | 1.2.0 | MIT | https://github.com/Delgan/win32-setctime |
| xlsxwriter | 3.3.5 | BSD-2-Clause | https://github.com/jmcnamara/XlsxWriter |
| yarl | 1.25.1 | Apache-2.0 | https://github.com/aio-libs/yarl |

Packages: 106 (100 on 2026-12-03; et_xmlfile, lxml, openpyxl, python-docx, python-pptx and xlsxwriter added 2026-12-09, versions read from that venv's metadata)

## 3a. Code adapted from freefall (voice engine source, `jarvis-voice/`)

Added 22 Dec 2026 (final QA item LIC-FREEFALL). Not a package: parts of the engine's own source are adapted from freefall, https://github.com/walidboulanouar/freefall, commit `67d3757`, MIT. The shipped files are `jarvis_voice/action_checks.py`, `agent_service.py`, `element_table.py`, `hands.py`, `input_watch.py`, `key_gate.py`, `live_eye.py`, `model_traits.py`, `uia.py`, `vision/resolve.py` and `vision/text_lane.py`; each names freefall and the licence in its header. The repository also holds adapted test data, `jarvis-voice/tests/freefall_typed_cases.json` (attribution in its `about` field); it is repository-only and is not in the installer. So is an evaluation tool, `tools/eval/engine/sim_desktop.py` (header in the file). What was taken from where is in [SOURCE_PROVENANCE.md](SOURCE_PROVENANCE.md), the freefall update sections.

The installer ships this notice as `resources/licenses/freefall-MIT.txt` (from `licenses/freefall-MIT.txt`, `electron-builder.yml` extraResources; `tests/node/licence-notices-shipped.test.js` keeps the three copies of the text equal). The full notice:

```text
MIT License

Copyright (c) 2026 Freefall contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## 3b. Code adapted from ITACHI (own UI, `src/renderer`)

Added 27 Dec 2026 (ITACHI adoption plan, wave 1). Not a package: parts of the interface are adapted from ITACHI, https://github.com/techgptoffical/ITACHI, commit `63225c2` (version 0.9.0), MIT. ITACHI is C#; the code here is written fresh in TypeScript and CSS from its numbers and logic. The files: `src/renderer/services/motionKit.ts`, `src/renderer/components/cockpit/Glass.tsx`, `src/renderer/components/cockpit/Panel.tsx`, `src/renderer/components/cockpit/Dial.tsx`, `src/renderer/components/cockpit/kit.tsx`, `src/renderer/styles/cockpit.css`, and the cockpit home in `src/renderer/features/cockpit/` (`Cockpit.tsx`, `HudFrame.tsx`, `holo.ts`, `Dock.tsx`, `panelHost.ts` and the panels). Each names ITACHI and the licence in its header. Not taken: the product's name, its character artwork and red eye patterns, its sounds and voice clips. The installer ships the notice as `resources/licenses/itachi-MIT.txt` (from `licenses/itachi-MIT.txt`). The full notice:

```
MIT License

Copyright (c) 2026 the ITACHI project

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## 4. Screen HUD runtime (computer-runtime/venv)

Source: `importlib.metadata` run with that environment's own interpreter (License-Expression, then License, then classifiers). Since 22 Dec 2026 the runtime is built from a lock holding only `numpy` and `pillow` (the retired computer sidecar's 44 other packages, Agent S3's `gui-agents` and `pyautogui` among them, left with it); `pip`, `setuptools` and `wheel` come with every venv.

| Name | Version | Licence | URL |
|---|---|---|---|
| numpy | 2.4.6 | BSD-3-Clause AND 0BSD AND MIT AND Zlib AND CC0-1.0 | https://numpy.org |
| pillow | 13.0.0 | MIT-CMU | https://python-pillow.org |
| pip | 26.3.1 | MIT | https://pip.pypa.io/ |
| setuptools | 84.2.1 | MIT | https://github.com/pypa/setuptools |
| wheel | 0.48.0 | MIT | https://github.com/pypa/wheel |

Packages: 5

## 5. Wake-word listener (wake-runtime/venv)

Source: `importlib.metadata` run with that environment's own interpreter (License-Expression, then License, then classifiers).

| Name | Version | Licence | URL |
|---|---|---|---|
| packaging | 26.4 | Apache-2.0 OR BSD-2-Clause | https://github.com/pypa/packaging |
| pip | 26.3 | MIT | https://pip.pypa.io/ |
| PyAudio | 0.2.14 | MIT | https://people.csail.mit.edu/hubert/pyaudio/ |
| setuptools | 84.2.1 | MIT | https://github.com/pypa/setuptools |
| SpeechRecognition | 3.17.0 | BSD-3-Clause | https://github.com/Uberi/speech_recognition#readme |
| typing_extensions | 4.16.0 | PSF-2.0 | https://github.com/python/typing_extensions |
| wheel | 0.48.0 | MIT | https://github.com/pypa/wheel |

Packages: 7

## 6. Base interpreter packages (python-runtime)

Source: `importlib.metadata` run with that environment's own interpreter (License-Expression, then License, then classifiers).

| Name | Version | Licence | URL |
|---|---|---|---|
| pip | 26.2.1 | MIT | https://pip.pypa.io/ |
| setuptools | 84.0.0 | MIT | https://github.com/pypa/setuptools |

Packages: 2

## 7. Native libraries shipped inside Python wheels

These are binaries that sit inside the packages listed above and carry their own licences, which differ from the Python package's licence.

| Name | Version | Licence | Where | URL |
|---|---|---|---|---|
| Claude Code CLI (`claude.exe`, 342 MB) | bundled with claude-agent-sdk 0.2.178 in the development venv | Proprietary: "© Anthropic PBC. All rights reserved. Use is subject to the Legal Agreements outlined here: https://code.claude.com/docs/en/legal-and-compliance." Not open source. The MIT licence of the SDK wrapper does not cover it. | **not shipped since 23 Dec 2026** (filtered out; downloaded on consent from npm `@anthropic-ai/claude-code-<os>-<cpu>` into the data folder) | https://code.claude.com/docs/en/legal-and-compliance |
| CMU PocketSphinx English model data | bundled with SpeechRecognition 3.17.0 | BSD-style (per SpeechRecognition's licence notes) | wake-runtime `speech_recognition/pocketsphinx-data/` | https://github.com/cmusphinx/pocketsphinx |
| dav1d | bundled with av 17.1.0 | BSD-2-Clause | voice-runtime `av.libs/` | https://code.videolan.org/videolan/dav1d |
| espeak-ng (phonemizer code linked into sherpa-onnx) | bundled with sherpa-onnx 1.13.8 | GPL-3.0-or-later. **Linked in, checked 2026-12-09:** `_sherpa_onnx.cp311-win_amd64.pyd` and `sherpa-onnx-c-api.dll` contain the espeak-ng API symbols (`espeak_Initialize`, `espeak_ng_SetParameter`, ...) and its internal messages ("eSpeak NG", "espeak: Bad intonation data"); there is no separate espeak DLL. See LICENSING_AND_ATTRIBUTION.md, LIC-04 | voice-runtime `sherpa_onnx/lib/` | https://github.com/espeak-ng/espeak-ng |
| FFmpeg (libavcodec, libavformat, libavutil, libavfilter, libavdevice, libswscale, libswresample) | bundled with av 17.1.0 | Reports itself as "LGPL version 3 or later"; built with `--enable-libx264 --enable-libx265` (see risk list) | voice-runtime `av.libs/` | https://ffmpeg.org/ |
| FLAC encoder (`flac-win32.exe`, `flac-linux-x86`, `flac-linux-x86_64`, `flac-mac`) | bundled with SpeechRecognition 3.17.0 | GPL-2.0-or-later (`LICENSE-FLAC.txt` in the package) | wake-runtime `speech_recognition/` | https://xiph.org/flac/ |
| GCC runtime (`libgcc_s_seh-1`, `libstdc++-6`, `libwinpthread-1`) | bundled with av 17.1.0 | GPL-3.0 with GCC Runtime Library Exception; winpthreads MIT/BSD | voice-runtime `av.libs/` | https://gcc.gnu.org/ |
| LAME (`libmp3lame`) | bundled with av 17.1.0 | LGPL-2.0-or-later | voice-runtime `av.libs/` | https://lame.sourceforge.io/ |
| libiconv | bundled with av 17.1.0 | LGPL-2.1-or-later | voice-runtime `av.libs/` | https://www.gnu.org/software/libiconv/ |
| libiconv (inside lxml's `etree` module) | bundled with lxml 6.2.1 | LGPL-2.1 (per lxml's `LICENSES.txt`, "Binary wheels"; no separate DLL ships, so it is linked into the lxml extension) | voice-runtime `lxml/` | https://www.gnu.org/software/libiconv/ |
| libxml2, libxslt, libexslt (inside lxml) | bundled with lxml 6.2.1 | MIT (libxml2, libxslt, libexslt; texts in lxml's `LICENSES.txt`) | voice-runtime `lxml/` | https://gitlab.gnome.org/GNOME/libxml2 |
| libsndfile (`libsndfile_x64.dll`) | bundled with soundfile 0.13.1 | LGPL-2.1-or-later (`COPYING` in the package) | voice-runtime `_soundfile_data/` | https://github.com/libsndfile/libsndfile |
| libsoxr (compiled into soxr) | bundled with soxr 1.0.0 | LGPL-2.1-or-later | voice-runtime `soxr/` | https://sourceforge.net/projects/soxr/ |
| libvpl | bundled with av 17.1.0 | MIT | voice-runtime `av.libs/` | https://github.com/intel/libvpl |
| libvpx | bundled with av 17.1.0 | BSD-3-Clause | voice-runtime `av.libs/` | https://www.webmproject.org/ |
| libwebp (`libwebp`, `libwebpmux`, `libsharpyuv`) | bundled with av 17.1.0 | BSD-3-Clause | voice-runtime `av.libs/` | https://developers.google.com/speed/webp |
| ONNX Runtime (`onnxruntime.dll`) | bundled with sherpa-onnx 1.13.8 and onnxruntime 1.24.4 | MIT | voice-runtime | https://github.com/microsoft/onnxruntime |
| opencore-amr (`amrnb`, `amrwb`) | bundled with av 17.1.0 | Apache-2.0 | voice-runtime `av.libs/` | https://sourceforge.net/projects/opencore-amr/ |
| Opus (`libopus`) | bundled with av 17.1.0 | BSD-3-Clause | voice-runtime `av.libs/` | https://opus-codec.org/ |
| PortAudio (compiled into PyAudio) | bundled with PyAudio 0.2.14 | MIT | wake-runtime `pyaudio/` | https://www.portaudio.com/ |
| SVT-AV1 (`libSvtAv1Enc`) | bundled with av 17.1.0 | BSD-3-Clause-Clear | voice-runtime `av.libs/` | https://gitlab.com/AOMediaCodec/SVT-AV1 |
| x264 (`libx264-165`) | bundled with av 17.1.0 | GPL-2.0-or-later | voice-runtime `av.libs/` | https://www.videolan.org/developers/x264.html |
| x265 (`libx265`) | bundled with av 17.1.0 | GPL-2.0-or-later | voice-runtime `av.libs/` | https://www.x265.org/ |
| zlib | bundled with av 17.1.0 | Zlib | voice-runtime `av.libs/` | https://zlib.net/ |
| autocommand (vendored inside setuptools; added 26 Dec 2026) | 2.2.2, inside setuptools | LGPL-3.0 ("License: LGPLv3" in its `METADATA`; `LICENSE` in its `.dist-info`). Pure Python, unmodified, used only by setuptools' own vendored `jaraco.text` command line; the app never imports it | `setuptools/_vendor/autocommand/` in voice-runtime, computer-runtime and wake-runtime (setuptools 84.2.1) and in python-runtime (setuptools 84.0.0) | https://github.com/Lucretiel/autocommand |

Interpreter: CPython 3.11.16 (python-build-standalone build installed by `uv`) ships in `python-runtime/python/` under the PSF License Version 2 (`python-runtime/python/LICENSE.txt`); the build also bundles OpenSSL (Apache-2.0), Tcl/Tk (BSD-style), SQLite (public domain), bzip2, libffi, zlib and others whose licence texts must be collected from the python-build-standalone distribution. Microsoft Visual C++ runtime DLLs (`vcruntime140*.dll`) are redistributable under Microsoft's Visual Studio redistribution terms. URL: https://www.python.org/ and https://github.com/astral-sh/python-build-standalone

## 8. Models and data

| Name | Version / file | Licence | Location | URL |
|---|---|---|---|---|
| espeak-ng-data (phoneme dictionaries, 2 copies) | as packaged with the two sherpa-onnx VITS voices | GPL-3.0-or-later | `voice-runtime/models/offline/vits-*/espeak-ng-data/` | https://github.com/espeak-ng/espeak-ng |
| MediaPipe Face Landmarker | `face_landmarker.task` | Apache-2.0 (per MediaPipe model documentation; no licence file ships with the model) | `dist/facelock/` | https://ai.google.dev/edge/mediapipe/solutions/vision/face_landmarker |
| MediaPipe Hand Landmarker | `hand_landmarker.task` | Apache-2.0 (per MediaPipe model documentation; no licence file ships with the model) | `dist/mediapipe/` | https://ai.google.dev/edge/mediapipe/solutions/vision/hand_landmarker |
| Mimic 3 Bengali voice `bn/multi_low` (sherpa-onnx export) | `bn-multi_low.onnx` | CC BY-SA 4.0 for the voice repository (root `LICENSE`); the voice's two data folders state their own: `google/LICENSE` "Attribution-ShareAlike 4.0 (CC BY-SA 4.0)" (OpenSLR 37) and `cmu-indic/LICENSE`, a permissive Carnegie Mellon notice (festvox CMU Indic). Read upstream 2026-12-15; no licence file ships with the export | `voice-runtime/models/offline/vits-mimic3-bn-multi_low/` | https://github.com/MycroftAI/mimic3-voices/tree/master/voices/bn/multi_low |
| OpenAI Whisper base (sherpa-onnx int8 export) | `base-encoder/decoder.int8.onnx` | MIT (OpenAI Whisper; no licence file ships with the export) | `voice-runtime/models/offline/sherpa-onnx-whisper-base/` | https://github.com/openai/whisper |
| OpenAI Whisper small (sherpa-onnx int8 export) | `small-encoder/decoder.int8.onnx` | MIT (OpenAI Whisper; no licence file ships with the export) | `voice-runtime/models/offline/sherpa-onnx-whisper-small/` | https://github.com/openai/whisper |
| Piper voice `en_US-lessac-medium` (sherpa-onnx int8 export) | `en_US-lessac-medium.onnx` | Model weights: no licence stated in the shipped MODEL_CARD. Training data: Lessac / Voice Factory Blizzard 2013 corpus under a **research-only licence that excludes commercial use** (licence page read 2026-12-03). | `voice-runtime/models/offline/vits-piper-en_US-lessac-medium-int8/` | https://www.cstr.ed.ac.uk/projects/blizzard/2013/lessac_blizzard2013/license.html |
| SFace face recognition model | `sface.onnx` (38.7 MB) | Apache-2.0 (LICENSE of `models/face_recognition_sface` in OpenCV Zoo, read 2026-12-03; no licence file ships with the model, and the file was not hash-matched to upstream) | `dist/facelock/` | https://github.com/opencv/opencv_zoo/tree/main/models/face_recognition_sface |
| sherpa-onnx keyword spotter, Zipformer 3.3M | `sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01` | Apache-2.0 for the model (shipped README). Trained on GigaSpeech XL, whose audio is distributed under terms that restrict use to non-commercial research (not verified here; see risk list). | `voice-runtime/models/offline/` | https://github.com/k2-fsa/sherpa-onnx |
| Silero VAD v5 | `silero_vad_v5.onnx` | MIT (per upstream repository; no licence file ships with the model) | `voice-runtime/models/offline/` | https://github.com/snakers4/silero-vad |
| Pipecat Smart Turn v3.2 (turn-end model) | `smart-turn-v3.2-cpu.onnx` | BSD-2-Clause ("BSD 2-Clause License", Copyright (c) 2024-2025 Daily, in `pipecat-ai/smart-turn`; Hugging Face card `bsd-2-clause`; the Pipecat package metadata says `BSD-2-Clause`). Training data: Pipecat's own Smart Turn datasets, no licence named on the pages read | voice-runtime `site-packages/pipecat/audio/turn/smart_turn/data/` | https://github.com/pipecat-ai/smart-turn |
| Silero VAD (second copy, inside Pipecat) | `pipecat/audio/vad/data/silero_vad.onnx` | MIT upstream; ships inside the Pipecat wheel (BSD-2-Clause package licence) | voice-runtime `site-packages/pipecat/` | https://github.com/snakers4/silero-vad |
| 3D-Speaker CAM++ speaker-print model `speech_campplus_sv_zh_en_16k-common_advanced` (sherpa-onnx ONNX export). **Not in the installer:** fetched only by `node tools/fetch-offline-models.js --speaker`, and its folder is left out by the `voice-runtime` filter in `electron-builder.yml` | `3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx` (28,281,165 bytes) | Apache-2.0 for the weights (ModelScope model card, `license: Apache License 2.0`, read 2026-12-16; no licence file ships with the export). Training data: **not named**; the card says only (translated) "large-scale Chinese and English speaker datasets", so its terms could not be checked. Commercial use: **unclear** (LICENSING_AND_ATTRIBUTION.md, LIC-16 and LIC-17) | `voice-runtime/models/offline/speaker/` | https://www.modelscope.cn/models/iic/speech_campplus_sv_zh_en_16k-common_advanced |
| pyannote segmentation 3.0 (sherpa-onnx ONNX export), who spoke when in meeting notes. **Not in the installer:** fetched only by `node tools/fetch-offline-models.js --diarize`, and its folder is left out by the same filter | `model.onnx` (5,992,913 bytes), with the archive's `LICENSE` and `README.md` | MIT for the weights (Hugging Face model record, `license: mit`, read 2026-12-16). The `LICENSE` kept beside the model is the MIT text, "Copyright (c) 2022 CNRS", written by the sherpa-onnx export script; the publisher's own LICENSE file is behind a login and was **not verified**. Training data (model card): AISHELL, AliMeeting, AMI, AVA-AVD, DIHARD, Ego4D, MSDWild, REPERE, VoxConverse. Their terms differ (read 2026-12-16): MSDWild is **research only and excludes commercial use**, REPERE is sold under separate non-commercial and commercial licences, AVA-AVD states none, DIHARD's terms were not verified. Commercial use: **unclear** (LIC-18 to LIC-20) | `voice-runtime/models/offline/sherpa-onnx-pyannote-segmentation-3-0/` | https://huggingface.co/pyannote/segmentation-3.0 |

The last two rows are the People models (who is speaking, who said what in a meeting). They are on a PC only after someone fetches them with the tool, and the installer leaves both folders out until the owner decides whether they may ship (LICENSING_AND_ATTRIBUTION.md, update of 16 Dec 2026).

Models fetched at run time by the user's own tools (for example Ollama models chosen in settings) are not shipped and carry their own licences.

## 9. Fonts and media

| Name | Files | Licence | URL |
|---|---|---|---|
| Barlow | `dist/onboarding/fonts/barlow-latin-{400,500}-normal.woff2` (the sign-in result page, `electron/services/login-result-page.js`) | SIL Open Font License 1.1 (per upstream; the OFL text is not shipped next to the fonts) | https://github.com/jpt/barlow |
| Barlow Condensed | `dist/onboarding/fonts/barlow-condensed-latin-{500,600}-normal.woff2` (same page) | SIL Open Font License 1.1 (same note) | https://github.com/jpt/barlow |
| Orbitron (own UI) | `@fontsource/orbitron` 5.3.1, latin 600 and 700 `woff2`, bundled into `dist/next/assets/` | SIL Open Font License 1.1, "Copyright 2018 The Orbitron Project Authors" (`node_modules/@fontsource/orbitron/LICENSE`; the OFL text is not copied into the bundle) | https://github.com/theleagueof/orbitron |
| Oxanium (cockpit display face; added 27 Dec 2026) | `src/renderer/assets/fonts/Oxanium.ttf` (variable, weights 200 to 800), bundled into `dist/next/assets/`; the copy from ITACHI's `assets/fonts` | SIL Open Font License 1.1, "Copyright 2019 The Oxanium Project Authors"; the OFL text ships as `resources/licenses/Oxanium-OFL.txt` | https://github.com/sevmeyer/oxanium |
| Anek (cockpit body face; added 27 Dec 2026) | `src/renderer/assets/fonts/Anek.ttf` (variable), bundled into `dist/next/assets/`; the copy from ITACHI's `assets/fonts` | SIL Open Font License 1.1, "Copyright 2021 The Anek Project Authors"; the OFL text ships as `resources/licenses/Anek-OFL.txt` | https://github.com/EkType/Anek |
| Anek Bangla (cockpit Bangla face; added 27 Dec 2026) | `src/renderer/assets/fonts/AnekBangla.ttf` (variable, width and weight), bundled into `dist/next/assets/`; downloaded from the Google Fonts repository, `ofl/anekbangla` | SIL Open Font License 1.1, "Copyright 2021 The Anek Project Authors"; the OFL text ships as `resources/licenses/AnekBangla-OFL.txt` | https://github.com/google/fonts/tree/main/ofl/anekbangla |
| Orbitron (phone page copy; added 26 Dec 2026) | `phone/orbitron-700.woff2` | SIL Open Font License 1.1; byte-identical to `@fontsource/orbitron` `files/orbitron-latin-700-normal.woff2` (SOURCE_PROVENANCE.md 0.2). No OFL text sits beside it in `phone/` | https://github.com/theleagueof/orbitron |
| Supabase JS client (phone page; added 26 Dec 2026) | `phone/vendor/supabase-js-2.120.1.umd.js` (the `dist/umd/supabase.js` of `@supabase/supabase-js` 2.120.1, with auth-js, functions-js, postgrest-js, realtime-js and storage-js inside) | MIT, "Copyright (c) 2020 Supabase"; the package `LICENSE` ships beside it as `phone/vendor/supabase-js-2.120.1.LICENSE.txt` (LICENSING_AND_ATTRIBUTION.md, update of 19 Dec 2026, remediation D01) | https://github.com/supabase/supabase-js |

Images, sounds and video in `dist/tour`, `videos/` and `phone/` have **no licence information in this repository**. They came with the reference app port and are treated in [SOURCE_PROVENANCE.md](SOURCE_PROVENANCE.md), not here.

**Update, 26 Dec 2026:** `dist/tour` narration and `videos/` were deleted on 22 and 23 Dec 2026. What is left in `phone/` and `dist/` without licence information is the logo set (`build/icon.ico`, `build/icon.png`, `build/icon.icns` (made from the source by `tools/make-logo.py --mac`), `build/logo-source.webp`, `dist/icon.*`, `dist/logo_withoutbackground.png`, `phone/emblem.png`, `phone/logo.png`): authorship not recorded (PROV-06). The two macOS tray images `electron/assets/trayTemplate*.png` are drawn by code in `tools/make-logo.py` (`tray_template`: a ring and a letter; commit `36247a6`, 23 Dec 2026), not taken from the logo files.

## 10. How this file is generated

1. npm: `pnpm licenses list --prod --json` in the repository root.
2. Python: for each of `voice-runtime/venv`, `computer-runtime/venv`, `wake-runtime/venv`, `python-runtime/python`, run that interpreter over `importlib.metadata.distributions()` and read `License-Expression`, then `License`, then `License ::` classifiers.
3. Sections 2, 7, 8 and 9 are maintained by hand from the files on disk (licence files, model cards, banners) and must be re-checked when a model, wheel or the renderer bundle changes.

A package appearing in several tables is installed separately in each runtime.

