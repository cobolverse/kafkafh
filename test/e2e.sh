#!/usr/bin/env bash
# End-to-end test: real COBOL programs against a real Kafka broker.
# Needs `make all` first and a broker on $COB_KAFKA_BROKERS
# (test/kafka-up.sh starts one).  Topic names get a per-run suffix so
# the test can be re-run against the same broker.
set -uo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
BIN=$ROOT/build
export COB_KAFKA_BROKERS=${COB_KAFKA_BROKERS:-localhost:9092}
KAFKA_CONTAINER=${KAFKA_CONTAINER:-kafkafh-broker}
RUN=$(date +%s)$$
WORK=$ROOT/build/e2e-$RUN
mkdir -p "$WORK"
cd "$WORK" || exit 1

pass=0
fail=0
check() {   # check "name" "expected substring" "actual output"
    if [[ "$3" == *"$2"* ]]; then
        echo "ok   $1"
        pass=$((pass + 1))
    else
        echo "FAIL $1"
        echo "     expected: $2"
        echo "     got:      $3"
        fail=$((fail + 1))
    fi
}

echo "== text round trip: disk file -> topic -> disk file"
printf 'ORD00001 widgets      12  4.50\nORD00002 gadgets       3 19.99\nORD00003 sprockets   144  0.25\n' > orders.txt
T=orders-$RUN
sed "s/Kafka:orders?/Kafka:$T?/" "$ROOT/examples/kwrite.cob" > kwrite.cob
cobc -x -fcallfh=KAFKAFH -o kwrite kwrite.cob "$BIN/kafkafh.o" -lrdkafka 2>&1 | grep -v FORTIFY | grep -v "previous definition"
check "kwrite writes 3 records"      "wrote 000003 records"  "$(./kwrite 2>&1)"
check "kread reads 3 records"        "read 000003 records"   "$(DD_ORDERSIN=Kafka:$T "$BIN/kread" 2>&1)"
check "records come back unchanged"  "same"                  "$(cmp -s orders.txt received.txt && echo same)"
check "group resumes after commit"   "read 000000 records"   "$(DD_ORDERSIN=Kafka:$T "$BIN/kread" 2>&1)"
check "from=beginning re-reads all"  "read 000003 records"   "$(DD_ORDERSIN="Kafka:$T?from=beginning" "$BIN/kread" 2>&1)"
check "same program reads disk file" "read 000003 records"   "$(DD_ORDERSIN=orders.txt "$BIN/kread" 2>&1)"
if docker ps --format '{{.Names}}' | grep -qx "$KAFKA_CONTAINER"; then
    keys=$(docker exec "$KAFKA_CONTAINER" /opt/kafka/bin/kafka-console-consumer.sh \
        --bootstrap-server localhost:9092 --topic "$T" --from-beginning \
        --property print.key=true --max-messages 1 --timeout-ms 10000 2>/dev/null)
    check "key=1:8 sets the message key" "ORD00001	ORD00001 widgets" "$keys"
fi

echo "== binary records, one partition"
B=bin-$RUN
check "write 1000 binary records" "WROTE=00001000 CLOSE-STATUS=00" \
    "$(DD_KTOPIC=Kafka:$B KCHECK_MODE=WRITE KCHECK_COUNT=1000 "$BIN/kcheck" 2>&1)"
check "read them back in order" "READ=00001000 SUM=0000000000500500 BAD=00000000 ORDERED=Y CLOSE-STATUS=00" \
    "$(DD_KTOPIC=Kafka:$B KCHECK_MODE=READ "$BIN/kcheck" 2>&1)"
DD_KTOPIC=Kafka:$B KCHECK_MODE=WRITE KCHECK_COUNT=5 "$BIN/kcheck" >/dev/null 2>&1
check "next run reads only new records" "READ=00000005 SUM=0000000000000015 BAD=00000000" \
    "$(DD_KTOPIC=Kafka:$B KCHECK_MODE=READ "$BIN/kcheck" 2>&1)"

echo "== three partitions, keyed"
P=part-$RUN
check "write 999 keyed records" "WROTE=00000999 CLOSE-STATUS=00" \
    "$(DD_KTOPIC="Kafka:$P?partitions=3&key=9:4" KCHECK_MODE=WRITE KCHECK_COUNT=999 "$BIN/kcheck" 2>&1)"
check "read all 999 across partitions" "READ=00000999 SUM=0000000000499500 BAD=00000000" \
    "$(DD_KTOPIC="Kafka:$P?group=g-$RUN" KCHECK_MODE=READ "$BIN/kcheck" 2>&1)"
check "all partitions committed" "READ=00000000" \
    "$(DD_KTOPIC="Kafka:$P?group=g-$RUN" KCHECK_MODE=READ "$BIN/kcheck" 2>&1)"

if docker ps --format '{{.Names}}' | grep -qx "$KAFKA_CONTAINER"; then
    # A transaction ends with a marker: the topic's last offset is not a record.
    echo "== topic written in a transaction"
    X=txn-$RUN
    docker exec "$KAFKA_CONTAINER" /opt/kafka/bin/kafka-producer-perf-test.sh \
        --topic "$X" --num-records 5 --record-size 20 --throughput -1 \
        --transactional-id "t-$RUN" --transaction-duration-ms 60000 \
        --producer-props bootstrap.servers=localhost:9092 >/dev/null 2>&1
    check "reads up to the marker, then AT END" "read 000005 records" "$(DD_ORDERSIN="Kafka:$X?timeout=5000" "$BIN/kread" 2>&1)"
    check "...and commits past it"              "read 000000 records" "$(DD_ORDERSIN="Kafka:$X?timeout=5000" "$BIN/kread" 2>&1)"
fi

echo "== follow mode: keep reading while new records arrive"
( sleep 2; DD_KTOPIC=Kafka:$B KCHECK_MODE=WRITE KCHECK_COUNT=7 "$BIN/kcheck" >/dev/null 2>&1 ) &
check "follow=4000 picks up records written after OPEN" "READ=00000007 SUM=0000000000000028" \
    "$(DD_KTOPIC="Kafka:$B?follow=4000" KCHECK_MODE=READ "$BIN/kcheck" 2>&1)"
wait

echo "== file status codes"
st() { "$BIN/kstat" 2>/dev/null | tr -d '\0'; }
check "OPEN INPUT, no such topic: 35"      "OPEN=35"                  "$(DD_KSTAT=Kafka:none1-$RUN KSTAT_MODE=INPUT st)"
check "OPTIONAL, no such topic: 05 then 10" "OPEN=05 READ=10 CLOSE=00" "$(DD_KSTATOPT=Kafka:none2-$RUN KSTAT_OPT=Y KSTAT_MODE=INPUT st)"
check "OPEN EXTEND, no such topic: 35"     "OPEN=35"                  "$(DD_KSTAT=Kafka:none3-$RUN KSTAT_MODE=EXTEND st)"
check "OPTIONAL EXTEND creates it: 05"     "OPEN=05 WRITE=00 CLOSE=00" "$(DD_KSTATOPT=Kafka:none4-$RUN KSTAT_OPT=Y KSTAT_MODE=EXTEND st)"
check "OPEN OUTPUT creates the topic"      "OPEN=00 WRITE=00 CLOSE=00" "$(DD_KSTAT=Kafka:new-$RUN KSTAT_MODE=OUTPUT st)"
check "...and it reads back"               "OPEN=00 READ=00 REC=hello"  "$(DD_KSTAT=Kafka:new-$RUN KSTAT_MODE=INPUT st)"
check "OPEN I-O: 37"                       "OPEN=37"                  "$(DD_KSTAT=Kafka:new-$RUN KSTAT_MODE=IO st)"
check "bad option: 31"                     "OPEN=31"                  "$(DD_KSTAT="Kafka:new-$RUN?key=x" KSTAT_MODE=INPUT st)"
check "record longer than FD: 04"          "READ=04 REC=ORD00001 w"   "$(DD_KSTAT="Kafka:$T?from=beginning" KSTAT_MODE=INPUT st)"
check "no broker: 30"                      "OPEN=30" \
    "$(COB_KAFKA_BROKERS=localhost:1 DD_KSTAT="Kafka:$T?timeout=2000" KSTAT_MODE=INPUT st)"

echo
echo "$pass passed, $fail failed"
[[ $fail -eq 0 ]]
