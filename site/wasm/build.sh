#!/usr/bin/env bash
# Build kafkafh.wasm: GnuCOBOL's runtime, the sample COBOL programs and
# src/kafkafh.c (unchanged), for the page in site/.
#
# Needs Ubuntu 24.04 with deb-src enabled and:
#   gnucobol3 librdkafka-dev emscripten m4 gcc
# GMP and libcob come from the Ubuntu source archive, so they are the same
# versions as the cobc that translates the programs.
#
#   site/wasm/build.sh OUTDIR      (objects are cached in $KFH_WASM_CACHE)
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/../.." && pwd)
OUT=$(mkdir -p "$1" && cd "$1" && pwd)
W=${KFH_WASM_CACHE:-$ROOT/build/wasm}
mkdir -p "$W/src" "$W/gen"
export EM_CACHE=$W/emcache
[[ -d $EM_CACHE ]] || { mkdir -p "$EM_CACHE"; cp -r /usr/share/emscripten/cache/. "$EM_CACHE/" 2>/dev/null || true; }

log() { echo "== $*" >&2; }
run() { "$@" > "$W/last.log" 2>&1 || { tail -40 "$W/last.log" >&2; exit 1; }; }

if [[ ! -f $W/out/lib/libgmp.a ]]; then
    log "GMP for WebAssembly"
    (cd "$W/src" && run apt-get source --download-only gmp)
    rm -rf "$W/gmp"; mkdir -p "$W/gmp"
    tar xf "$W"/src/gmp_*.orig.tar.xz -C "$W/gmp" --strip 1
    cd "$W/gmp"
    # Ubuntu's tarball leaves out the (GFDL) manual; configure still wants it
    mkdir -p doc; printf 'all install clean check:\n\t@true\n' > doc/Makefile.in
    run env CC_FOR_BUILD=gcc emconfigure ./configure --host=none --disable-assembly \
        --disable-shared --enable-static --prefix="$W/out" CFLAGS=-O2
    run emmake make -j"$(nproc)"
    run emmake make install
fi

if [[ ! -f $W/cob/libcob/.libs/libcob.a ]]; then
    log "GnuCOBOL runtime for WebAssembly"
    (cd "$W/src" && run apt-get source --download-only gnucobol3)
    rm -rf "$W/cob"; mkdir -p "$W/cob"
    tar xf "$W"/src/gnucobol3_*.orig.tar.xz -C "$W/cob" --strip 1
    cd "$W/cob"
    run emconfigure ./configure --host=wasm32-unknown-emscripten --without-db \
        --without-curses --without-xml2 --without-json --disable-nls \
        --disable-shared --enable-static --with-gnu-ld \
        CFLAGS="-O2 -I$W/out/include" CPPFLAGS="-I$W/out/include" \
        LDFLAGS="-L$W/out/lib" LIBS=-lgmp
    run emmake make -C lib
    run emmake make -C libcob -j"$(nproc)"
fi

log "librdkafka's property names"
cat > "$W/gen/props.c" <<'C'
#include <stdio.h>
#include <librdkafka/rdkafka.h>
int main(void) { rd_kafka_conf_properties_show(stdout); return 0; }
C
gcc -o "$W/gen/props" "$W/gen/props.c" -lrdkafka
"$W/gen/props" | awk -F'|' '/^[a-z][a-z0-9._]* *\|/ { gsub(/ /, "", $1); print "    \"" $1 "\"," }' \
    | sort -u > "$W/gen/rdkafka_props.h"

log "COBOL programs"
cd "$W/gen"
for p in kwrite kread kcheck kstat; do
    cp "$ROOT/examples/$p.cob" .
    cobc -C -debug -fcallfh=KAFKAFH "$p.cob"
done

log "kafkafh.wasm"
# librdkafka's own header, and nothing else from /usr/include
mkdir -p "$W/inc/librdkafka"; cp /usr/include/librdkafka/rdkafka.h "$W/inc/librdkafka/"
INC="-I$W/cob -I$W/out/include -I$W/inc -I$W/gen"
run emcc -O2 -w -fsigned-char $INC \
    kwrite.c kread.c kcheck.c kstat.c \
    "$ROOT/src/kafkafh.c" "$HERE/rdkafka_page.c" "$HERE/main.c" \
    "$W/cob/libcob/.libs/libcob.a" "$W/cob/lib/.libs/libsupport.a" "$W/out/lib/libgmp.a" \
    --js-library "$HERE/library_page.js" \
    -Wl,--wrap=KAFKAFH -Wl,--wrap=cob_trace_stmt \
    -sASYNCIFY=1 -sASYNCIFY_STACK_SIZE=65536 \
    -sASYNCIFY_IMPORTS='["pg_wait","pg_stmt","pg_call","pg_return"]' \
    -sMODULARIZE=1 -sEXPORT_ES6=1 -sENVIRONMENT=web --no-entry -sEXIT_RUNTIME=1 \
    -sALLOW_MEMORY_GROWTH=1 -sINITIAL_MEMORY=16777216 -sFORCE_FILESYSTEM=1 \
    -sEXPORTED_FUNCTIONS='["_kfh_run","_malloc","_free"]' \
    -sEXPORTED_RUNTIME_METHODS='["FS","ENV","ccall"]' \
    -o "$OUT/kafkafh.mjs"
ls -l "$OUT"/kafkafh.* >&2
