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

clean:
	rm -f build/kafkafh.o $(BINS)

.PHONY: all test clean kafka-up kafka-down
