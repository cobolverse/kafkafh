#!/usr/bin/env bash
# Start a single-node Kafka (KRaft mode, no ZooKeeper) on localhost:9092
# and wait until it answers.
set -euo pipefail
NAME=${KAFKA_CONTAINER:-kafkafh-broker}
IMAGE=${KAFKA_IMAGE:-apache/kafka:3.9.1}

if ! docker ps --format '{{.Names}}' | grep -qx "$NAME"; then
    docker run -d --name "$NAME" -p 9092:9092 "$IMAGE" >/dev/null
fi

for _ in $(seq 1 60); do
    if docker exec "$NAME" /opt/kafka/bin/kafka-topics.sh \
           --bootstrap-server localhost:9092 --list >/dev/null 2>&1; then
        echo "Kafka is up ($NAME, $IMAGE)"
        exit 0
    fi
    sleep 2
done
echo "Kafka did not come up" >&2
docker logs "$NAME" 2>&1 | tail -40 >&2
exit 1
