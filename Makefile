# kafkafh - Kafka topics as COBOL sequential files (GnuCOBOL EXTFH handler)

CC       ?= gcc
CFLAGS   ?= -O2 -Wall -Wextra
# cob-config adds -D_FORTIFY_SOURCE, which clashes with distro defaults
COB_CFLAGS := $(filter-out -D_FORTIFY_SOURCE%,$(shell cob-config --cflags))
LIBS     := -lrdkafka

EXAMPLES := kwrite kread kcheck kstat
BINS     := $(addprefix build/,$(EXAMPLES))

all: build/kafkafh.o $(BINS)

build/kafkafh.o: src/kafkafh.c
	@mkdir -p build
	$(CC) $(CFLAGS) -fPIC $(COB_CFLAGS) -c $< -o $@

# Any COBOL program: compile with -fcallfh=KAFKAFH and link the handler.
build/%: examples/%.cob build/kafkafh.o
	cobc -x -fcallfh=KAFKAFH -o $@ $< build/kafkafh.o $(LIBS)

kafka-up:
	./test/kafka-up.sh

kafka-down:
	docker rm -f $${KAFKA_CONTAINER:-kafkafh-broker}

test: all
	./test/e2e.sh

# The site: the page, the handler and the samples as WebAssembly (site/README.md)
site: site-page site-wasm
site-page:
	node site/tools/assemble.mjs build/site
site-wasm:
	site/wasm/build.sh build/site/wasm
test-site: site
	node site/test/handler.mjs build/site

clean:
	rm -f build/kafkafh.o $(BINS)

.PHONY: all test clean kafka-up kafka-down site site-page site-wasm test-site
