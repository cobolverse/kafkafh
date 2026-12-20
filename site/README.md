# The site

<https://cobolverse.github.io/kafkafh/>. The page draws `src/kafkafh.c` and runs it.

```sh
make site                          # build/site, ready to serve
python3 -m http.server -d build/site
```

`make site` needs Ubuntu 24.04 with `deb-src` enabled, plus
`gnucobol3 librdkafka-dev emscripten nodejs`. The first build takes a few
minutes because it compiles GMP and GnuCOBOL's runtime; after that, seconds.

## The run

`wasm/build.sh` translates the programs in `examples/` with `cobc` and compiles
them to WebAssembly together with `src/kafkafh.c`, unchanged, and GnuCOBOL's
own runtime.

| File | What it is |
|---|---|
| `wasm/rdkafka_page.c` | The librdkafka functions the handler calls, against a broker in the page. |
| `wasm/main.c` | Starts a program. The linker's `--wrap` lets it watch every statement and every call to `KAFKAFH`. |
| `wasm/library_page.js` | The way out to JavaScript. Asyncify suspends the COBOL program while the page does something. |
| `js/broker.js` | Topics, partitions, offsets and groups, with librdkafka's default partitioner. |
| `js/runner.js` | One run, one fresh instance. |
| `js/run.js` | The form, the listing and the beetle's part in it. |

The same build is a test of the handler that needs no Docker:
`node site/test/handler.mjs build/site`.

## The drawing

No images and no 3D library.

| File | What it is |
|---|---|
| `js/scene/shapes.js` | 81 parts. Each is a grid that knows two shapes, one in the tape drive and one in the beetle, and which C function is engraved on it. |
| `js/scene/shaders.js` | The engraving. Tone is made with letters: dark ones that get heavier up to half tone, then light ones on solid ink that get finer. |
| `js/scene/film.js` | Thin-film interference colours, computed over the visible spectrum. |
| `js/scene/beetle.js` | The skeleton: tripod gait, two-bone reach for the legs, flight, and lying on its back. |
| `js/scene/tapes.js` | Records as nine-track tape: eight bits, odd parity, and the same bytes as letters. |
| `js/scene/engraving.js` | WebGL 2: shadow, plate, outlines, loupe. |
| `js/stage.js` | Which view belongs to which part of the page, the pointer, and drawing smaller when frames come late. |

`tools/` holds the scripts behind `assets/glyphs.png` and `assets/wordmark.svg`.

## Other people's work

* `kafkafh.wasm` contains GnuCOBOL's libcob 3.1.2 (LGPL 3 or later) and GMP
  6.3.0 (LGPL 3 or later, or GPL 2 or later). `wasm/build.sh` builds both from
  Ubuntu's source packages, so you can change them and relink.
* Grenze, Grenze Gotisch and Iosevka Charon Mono are under the SIL Open Font
  License; the texts are in `assets/fonts/`.
* `assets/verwandlung.txt` is the opening of Franz Kafka's *Die Verwandlung*,
  1915, in the public domain.
