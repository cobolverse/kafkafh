# kafkafh: Kafka topics as COBOL sequential files

[![An iridescent stag beetle, shaded with lines of C source](site/assets/card.jpg)](https://cobolverse.github.io/kafkafh/)

**[Run it in your browser](https://cobolverse.github.io/kafkafh/)**: the real
handler and the sample programs as WebAssembly, with a stand-in broker.

```cobol
           SELECT ORDERS ASSIGN TO "Kafka:orders"
               ORGANIZATION IS LINE SEQUENTIAL
               FILE STATUS IS WS-STATUS.
      ...
           OPEN INPUT ORDERS
           PERFORM UNTIL WS-EOF = "Y"
               READ ORDERS
                   AT END MOVE "Y" TO WS-EOF
                   NOT AT END PERFORM PROCESS-ORDER
               END-READ
           END-PERFORM
           CLOSE ORDERS
```

A plain COBOL batch program reads a Kafka topic, or writes one, with ordinary
`OPEN` / `READ` / `WRITE` / `CLOSE`. No CALLs, no copybooks, no Kafka code in the
program. Ordinary disk files in the same program keep working as before.

It is a small C file handler (`src/kafkafh.c`) for GnuCOBOL, built on
[librdkafka](https://github.com/confluentinc/librdkafka).

## How it plugs in

GnuCOBOL 3.x can route every file operation through a Micro Focus style
*callable file handler* (EXTFH). Compile with `-fcallfh` and link the handler:

```sh
cobc -x -fcallfh=KAFKAFH myprog.cob build/kafkafh.o -lrdkafka
```

Every OPEN/READ/WRITE/CLOSE in the program then calls `KAFKAFH(opcode, fcd)`.
At OPEN the handler looks at the ASSIGN name. If it starts with `Kafka:` the
file is a topic. Anything else is forwarded to libcob's own `EXTFH()`, so disk
files behave exactly as without the handler.

Why EXTFH: it ships in stock GnuCOBOL (Ubuntu's `gnucobol3` is enough, no
rebuild or patched runtime), it needs no change to the COBOL source, and it is
the same interface Micro Focus / Rocket Visual COBOL uses (`CALLFH`), so the
idea carries over there.

### Point an unchanged program at a topic

ASSIGN to a plain name and choose the target at run time, the way JCL DD
statements work. The handler checks `DD_<name>`, `dd_<name>` and `<name>`,
like GnuCOBOL does:

```cobol
           SELECT ORDERS-IN ASSIGN TO ORDERSIN ...
```

```sh
DD_ORDERSIN=orders.txt     ./kread    # a disk file
DD_ORDERSIN=Kafka:orders   ./kread    # a Kafka topic, same binary
```

## Semantics

| COBOL | On a topic |
|---|---|
| `OPEN INPUT` | Takes a snapshot of the end of every partition. The "file" is everything from the consumer group's committed position (or the start of the topic) up to that snapshot. |
| `READ` | Next message, copied into the record. After the snapshot is used up: `AT END` (status 10). Messages that arrive after OPEN belong to the next run, unless you ask for `follow=`. |
| `CLOSE` (input) | Commits the position after the last record READ, so the next run starts there. If the job dies before CLOSE nothing is committed and the next run re-reads: at-least-once, like restarting a batch step. |
| `OPEN OUTPUT` | Producer. Topics are append-only, so OUTPUT **appends**, it does not empty the topic. A missing topic is created (1 partition by default, so record order is file order). |
| `OPEN EXTEND` | Like OUTPUT. A missing topic is status 35, unless the SELECT says `OPTIONAL` (then it is created, status 05). |
| `OPEN I-O` | Status 37. A topic can't be rewritten in place. |
| `WRITE` | One record = one message. Idempotent producer, so retries keep order. |
| `CLOSE` (output) | Waits until the broker has acknowledged every message. Any failed delivery makes CLOSE return 30. |

### Record layout

* `ORGANIZATION LINE SEQUENTIAL`: text. WRITE drops trailing spaces; READ drops
  one trailing newline (other tools often add one) and pads with spaces.
* `ORGANIZATION SEQUENTIAL`: binary. WRITE sends the record bytes as they are
  (COMP, COMP-3, everything). `RECORD VARYING ... DEPENDING ON` sends the
  current length.
* A message longer than the record is truncated, status 04. For binary files a
  message shorter than the minimum record length is also 04.
* Messages with no value (tombstones) are skipped.
* Topics written with transactions work. Uncommitted and aborted records are
  not read (librdkafka's `isolation.level=read_committed`, its default), and
  the markers that end a transaction are passed over.

### File status codes

| Status | When |
|---|---|
| 00 | OK |
| 04 | Message length didn't fit the record (see above) |
| 05 | OPTIONAL topic didn't exist (INPUT: first READ is AT END; EXTEND: created) |
| 10 | AT END |
| 30 | Broker unreachable, delivery failed, commit failed, or no message arrived within `timeout` although the snapshot says there are more. Details go to stderr, prefixed `kafkafh[topic]:` |
| 31 | Bad topic name or bad option in the ASSIGN string |
| 35 | Topic doesn't exist (OPEN INPUT, OPEN EXTEND) |
| 37 | OPEN I-O |
| 41 / 46 / 47 / 48 / 49 | Already open / READ after AT END / READ on an output file / WRITE on an input file / REWRITE or DELETE |

## Options

Options go on the ASSIGN name, URL style:

```cobol
           SELECT ORDERS ASSIGN TO "Kafka:orders?group=billing&key=1:8"
```

| Option | Default | Meaning |
|---|---|---|
| `group=` | `$COB_KAFKA_GROUP` or `cobol` | Consumer group whose committed position OPEN INPUT starts from |
| `from=` | `committed` | `beginning` reads the whole topic every time and commits nothing |
| `key=start:len` | none | WRITE uses those record bytes (1-based, trailing spaces dropped) as the message key, so records with the same key stay in order on the same partition |
| `partitions=` | `1` | Partition count when OPEN creates the topic |
| `follow=` | `0` | READ keeps waiting this many ms for new messages before AT END. `follow=forever` never ends (a streaming COBOL program) |
| `sync=yes` | no | Each WRITE waits for the broker's acknowledgement (slow, but a failed WRITE fails that WRITE) |
| `timeout=` | `10000` | ms for broker requests |
| anything else | | Passed to librdkafka as a client property, e.g. `acks=all`, `compression.type=lz4` |

Environment:

* `COB_KAFKA_BROKERS`: bootstrap servers (default `localhost:9092`)
* `COB_KAFKA_GROUP`: default consumer group
* `COB_KAFKA_CONFIG`: path to a `key=value` properties file loaded first.
  Use it for SASL/SSL settings and secrets you don't want in program source.

## Build and test

Needs GnuCOBOL 3.1+ (`cobc`, `cob-config`), librdkafka and, for the tests, Docker.

```sh
sudo apt-get install gnucobol3 librdkafka-dev   # Ubuntu 24.04
make                 # build/kafkafh.o and the sample programs
make kafka-up        # single-node Kafka 3.9 (KRaft) in Docker on :9092
make test            # 26 end-to-end checks with real COBOL programs
make kafka-down
```

Sample programs in `examples/`:

* `kwrite.cob`: loads a text file into `Kafka:orders`, keyed by order number.
* `kread.cob`: reads whatever `DD_ORDERSIN` points at until AT END and writes it to a text file.
* `kcheck.cob`: writes and verifies binary records with COMP-5 fields.
* `kstat.cob`: prints the FILE STATUS of each operation (used by the tests).

CI (`.github/workflows/ci.yml`) runs the same `make test` against a Kafka
container on every push.

No Docker? `make test-site` builds the WebAssembly version and runs most of the
same checks on it, against the broker the web page uses. See
[site/README.md](site/README.md).

## Limits

* **Order across partitions.** Kafka orders messages only within a partition.
  With more than one partition, READ interleaves partitions. Use one partition
  (the default when the handler creates the topic) when file order matters, or
  `key=` when order per key is enough.
* **One reader per group at a time.** OPEN INPUT assigns all partitions to
  itself instead of joining a group rebalance, so it behaves like a file, not a
  consumer pool. Two programs with the same group read the same records.
* **OUTPUT doesn't empty the topic.** It appends.
* **No exactly-once.** Reads are at-least-once (commit at CLOSE). Writes are
  idempotent per run, but a rerun of a writer job writes again.
* **RECORD VARYING on READ.** GnuCOBOL 3.1's EXTFH bridge doesn't copy the
  record length back into the DEPENDING ON item after READ. The record is
  space-padded, and the DEPENDING ON item is not updated.
* **No keys, headers or timestamps on READ.** Only the message value reaches
  the record.
* **Tested** with GnuCOBOL 3.1.2, librdkafka 2.3 and Kafka 3.9.1 on Ubuntu
  24.04. Not tested yet with GnuCOBOL 3.2 or with Micro Focus/Rocket Visual
  COBOL's CALLFH (the FCD3 layout is the same, but the passthrough to the
  default handler would need Micro Focus's own entry point instead of `EXTFH`).

## License

[MIT](LICENSE). The libraries it links to have their own: libcob is LGPL 3 or
later, librdkafka is BSD.
