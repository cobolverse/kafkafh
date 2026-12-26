/*
 * kafkafh.c - a GnuCOBOL file handler that maps a COBOL sequential file
 *             onto an Apache Kafka topic.
 *
 *   SELECT ORDERS ASSIGN TO "Kafka:orders"
 *
 * How it plugs in
 * ---------------
 * GnuCOBOL 3.x can send every file operation of a program through a
 * Micro Focus style "callable file handler" (EXTFH).  Compile with
 *
 *     cobc -x -fcallfh=KAFKAFH prog.cob kafkafh.o -lrdkafka
 *
 * and each OPEN / READ / WRITE / CLOSE becomes a call to
 *
 *     int KAFKAFH(unsigned char *opcode, FCD3 *fcd)
 *
 * where `opcode` is a 2-byte big-endian operation code (0xFA00 = OPEN
 * INPUT, 0xFAF3 = WRITE, ...) and `fcd` is the File Control Description,
 * a struct that carries the file name, the record buffer, record lengths
 * and the two-byte FILE STATUS we hand back.
 *
 * This handler looks at the file name at OPEN time.  If it starts with
 * "Kafka:" (any case) the file is ours; otherwise we forward the call to
 * libcob's own EXTFH(), so ordinary disk files in the same program keep
 * working exactly as before.  Once a Kafka file is open we keep our state
 * in fcd->fileHandle (libcob never uses that field), and that is how later
 * READ / WRITE / CLOSE calls know the file is ours.
 *
 * The Kafka side uses librdkafka, the C client that the Java, Python, Go
 * and .NET clients from Confluent are also built on.
 *
 * File semantics (see README.md for the full table)
 * --------------
 *   OPEN INPUT   Snapshot the end of every partition ("high watermark").
 *                READ returns records from the consumer group's committed
 *                position (or the start of the topic) up to that snapshot,
 *                then AT END (status 10).  So the "file" is the topic as it
 *                was at OPEN, minus what this group already processed.
 *   CLOSE        (input) commits the position of the last record READ, so
 *                the next run starts after it.  A job that dies before
 *                CLOSE commits nothing and re-reads: at-least-once.
 *   OPEN OUTPUT  Producer.  Topics are append-only, so OUTPUT appends like
 *                EXTEND.  A missing topic is created (1 partition default,
 *                so record order is file order).
 *   OPEN EXTEND  Same as OUTPUT, but a missing topic is status 35 unless
 *                the SELECT says OPTIONAL (then created, status 05).
 *   OPEN I-O     Status 37: a topic can't be rewritten in place.
 *   WRITE        One record = one message.  ORGANIZATION LINE SEQUENTIAL
 *                drops trailing spaces (like a text file); RECORD
 *                SEQUENTIAL sends the record bytes as they are.
 *   CLOSE        (output) waits until the broker acknowledged every
 *                message; any failed delivery makes CLOSE return 30.
 *
 * Options ride on the ASSIGN name, URL style:
 *     "Kafka:orders?group=billing&key=1:8&acks=all"
 * and anything we don't recognise is handed to librdkafka as a client
 * property.  Brokers come from COB_KAFKA_BROKERS (default localhost:9092),
 * and COB_KAFKA_CONFIG may name a properties file (for SASL/SSL settings
 * you'd rather keep out of the source).
 *
 * C notes for the non-C reader: there is no garbage collector, so every
 * malloc has a matching free; strings are NUL-terminated char arrays; and
 * the FCD stores numbers big-endian ("COMP-X"), which is what the
 * LDCOMPX4 / STCOMPX4 macros from libcob read and write.
 */

/* strdup and strtok_r are POSIX: say so, because GnuCOBOL 3.2's cob-config
 * flags select strict ISO C, and GCC 14+ makes implicit declarations errors */
#ifndef _DEFAULT_SOURCE
#define _DEFAULT_SOURCE
#endif

#include <ctype.h>
#include <errno.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

#include <libcob.h>                 /* FCD3, EXTFH(), opcode constants */
#include <librdkafka/rdkafka.h>

#define KFH_MAGIC 0x4B414648u       /* "KAFH": sanity check on fileHandle */

/* ------------------------------------------------------------------ */
/* Per-open-file state, hung off fcd->fileHandle                       */
/* ------------------------------------------------------------------ */

typedef struct {
    int32_t partition;
    int64_t next;        /* offset of the next record we expect to READ   */
    int64_t end;         /* high watermark snapshot taken at OPEN         */
    int     done;        /* 1 once next >= end (paused, no more fetching) */
    int     delivered;   /* 1 if at least one record was READ from here   */
} kfh_part;

typedef struct {
    unsigned magic;
    int      output;            /* 0 = opened INPUT, 1 = OUTPUT/EXTEND   */
    int      line_seq;          /* ORGANIZATION LINE SEQUENTIAL?         */
    char    *topic;
    rd_kafka_t *rk;             /* the librdkafka client (one per file)  */

    /* options (see parse_options) */
    char    *group;
    int      from_beginning;    /* from=beginning: read all, no commit   */
    int      key_off, key_len;  /* key=start:len (0/0 = no key)          */
    int      timeout_ms;        /* broker request / stall timeout        */
    int      follow_ms;         /* 0 = stop at snapshot, -1 = forever    */
    int      sync;              /* sync=yes: wait for each WRITE's ack   */
    int      partitions;        /* partitions when we create the topic   */

    /* input side */
    kfh_part *parts;
    int      nparts;
    int      remaining;         /* partitions with records left          */
    int      at_end;            /* already returned status 10            */

    /* output side: set by the delivery report callback */
    long     delivery_errors;
    char     last_error[256];

    void    *cobfile;           /* the program's cob_file (libcob 3.2)   */
} kfh_file;

/* ------------------------------------------------------------------ */
/* Small helpers                                                       */
/* ------------------------------------------------------------------ */

static void set_status(FCD3 *fcd, const char *st)
{
    fcd->fileStatus[0] = (unsigned char)st[0];
    fcd->fileStatus[1] = (unsigned char)st[1];
}

/* Return value of the handler: 0 for success, else the status as a number */
static int finish(FCD3 *fcd, const char *st)
{
    set_status(fcd, st);
    return (st[0] == '0') ? 0 : (st[0] - '0') * 10 + (st[1] - '0');
}

/* Errors go to stderr with a fixed prefix so batch logs are greppable. */
static void kfh_log(const char *topic, const char *fmt, ...)
{
    va_list ap;
    fprintf(stderr, "kafkafh[%s]: ", topic ? topic : "?");
    va_start(ap, fmt);
    vfprintf(stderr, fmt, ap);
    va_end(ap);
    fputc('\n', stderr);
}

static int starts_with_ci(const char *s, const char *prefix)
{
    while (*prefix) {
        if (tolower((unsigned char)*s++) != tolower((unsigned char)*prefix++))
            return 0;
    }
    return 1;
}

/* The FCD's file name is a counted string, not NUL-terminated: copy it. */
static char *fcd_name(FCD3 *fcd)
{
    int   len = LDCOMPX2(fcd->fnameLen);
    char *s = malloc((size_t)len + 1);
    if (!s) return NULL;
    memcpy(s, fcd->fnamePtr, (size_t)len);
    s[len] = '\0';
    while (len > 0 && s[len - 1] == ' ') s[--len] = '\0';   /* COBOL pads */
    return s;
}

/*
 * Decide whether an ASSIGN name means Kafka.  Returns the text after
 * "Kafka:" (malloc'd) or NULL.
 *
 * Besides the literal "Kafka:topic" we honour the same environment
 * mapping GnuCOBOL uses for plain names: ASSIGN TO ORDERS looks at
 * DD_ORDERS, dd_ORDERS and ORDERS.  So an unchanged batch program can be
 * pointed at a topic from the job script:  export DD_ORDERS=Kafka:orders
 */
static char *kafka_spec(const char *name)
{
    static const char *prefixes[] = { "DD_", "dd_", "" };
    char envname[300];
    size_t i;

    if (starts_with_ci(name, "kafka:"))
        return strdup(name + 6);

    /* Only plain words are mapped, like GnuCOBOL does. */
    if (*name == '\0' || strlen(name) > 255) return NULL;
    for (i = 0; name[i]; i++)
        if (!(isalnum((unsigned char)name[i]) || name[i] == '_' || name[i] == '-'))
            return NULL;

    for (i = 0; i < sizeof prefixes / sizeof prefixes[0]; i++) {
        const char *v;
        snprintf(envname, sizeof envname, "%s%s", prefixes[i], name);
        v = getenv(envname);
        if (v && *v) {
            return starts_with_ci(v, "kafka:") ? strdup(v + 6) : NULL;
        }
    }
    return NULL;
}

static int valid_topic(const char *t)
{
    size_t n = strlen(t);
    if (n == 0 || n > 249) return 0;
    for (; *t; t++)
        if (!(isalnum((unsigned char)*t) || *t == '.' || *t == '_' || *t == '-'))
            return 0;
    return 1;
}

static void free_file(kfh_file *kf)
{
    if (!kf) return;
    if (kf->rk) rd_kafka_destroy(kf->rk);
    free(kf->topic);
    free(kf->group);
    free(kf->parts);
    free(kf);
}

/* ------------------------------------------------------------------ */
/* Configuration                                                       */
/* ------------------------------------------------------------------ */

static int conf_set(rd_kafka_conf_t *conf, const char *k, const char *v,
                    const char *topic)
{
    char err[512];
    if (rd_kafka_conf_set(conf, k, v, err, sizeof err) != RD_KAFKA_CONF_OK) {
        kfh_log(topic, "bad client setting %s=%s: %s", k, v, err);
        return -1;
    }
    return 0;
}

/* Load "key=value" lines from $COB_KAFKA_CONFIG ('#' starts a comment). */
static int load_config_file(rd_kafka_conf_t *conf, const char *topic)
{
    const char *path = getenv("COB_KAFKA_CONFIG");
    char line[1024];
    FILE *f;
    int rc = 0;

    if (!path || !*path) return 0;
    if (!(f = fopen(path, "r"))) {
        kfh_log(topic, "can't open COB_KAFKA_CONFIG %s: %s", path, strerror(errno));
        return -1;
    }
    while (rc == 0 && fgets(line, sizeof line, f)) {
        char *p = line, *eq, *end;
        while (isspace((unsigned char)*p)) p++;
        if (*p == '#' || *p == '\0') continue;
        end = p + strlen(p);
        while (end > p && isspace((unsigned char)end[-1])) *--end = '\0';
        if (!(eq = strchr(p, '='))) continue;
        *eq = '\0';
        rc = conf_set(conf, p, eq + 1, topic);
    }
    fclose(f);
    return rc;
}

/*
 * Parse "topic?opt=val&opt=val".  Our own options are consumed here;
 * everything else is passed to librdkafka.  Returns 0 or -1 (status 31).
 */
static int parse_options(kfh_file *kf, char *spec, rd_kafka_conf_t *conf)
{
    char *q = strchr(spec, '?');
    char *tok, *save = NULL;

    if (q) *q++ = '\0';
    kf->topic = strdup(spec);
    if (!kf->topic || !valid_topic(kf->topic)) {
        kfh_log(spec, "not a valid topic name");
        return -1;
    }
    if (!q) return 0;

    for (tok = strtok_r(q, "&", &save); tok; tok = strtok_r(NULL, "&", &save)) {
        char *v = strchr(tok, '=');
        if (!v) {
            kfh_log(kf->topic, "option '%s' has no value", tok);
            return -1;
        }
        *v++ = '\0';
        if (strcmp(tok, "group") == 0) {
            free(kf->group);
            kf->group = strdup(v);
        } else if (strcmp(tok, "from") == 0) {
            if (strcmp(v, "beginning") == 0) kf->from_beginning = 1;
            else if (strcmp(v, "committed") == 0) kf->from_beginning = 0;
            else { kfh_log(kf->topic, "from= must be committed or beginning"); return -1; }
        } else if (strcmp(tok, "key") == 0) {
            /* key=start:len, 1-based like COBOL reference modification */
            if (sscanf(v, "%d:%d", &kf->key_off, &kf->key_len) != 2
                || kf->key_off < 1 || kf->key_len < 1) {
                kfh_log(kf->topic, "key= must be start:length, e.g. key=1:8");
                return -1;
            }
            kf->key_off -= 1;
        } else if (strcmp(tok, "timeout") == 0) {
            kf->timeout_ms = atoi(v);
        } else if (strcmp(tok, "follow") == 0) {
            kf->follow_ms = (strcmp(v, "forever") == 0) ? -1 : atoi(v);
        } else if (strcmp(tok, "sync") == 0) {
            kf->sync = (strcmp(v, "yes") == 0 || strcmp(v, "true") == 0 || strcmp(v, "1") == 0);
        } else if (strcmp(tok, "partitions") == 0) {
            kf->partitions = atoi(v);
            if (kf->partitions < 1) { kfh_log(kf->topic, "partitions= must be >= 1"); return -1; }
        } else if (conf_set(conf, tok, v, kf->topic) != 0) {
            return -1;
        }
    }
    return 0;
}

/* Called by librdkafka (from rd_kafka_poll/flush) once per produced message */
static void on_delivery(rd_kafka_t *rk, const rd_kafka_message_t *m, void *opaque)
{
    kfh_file *kf = opaque;
    (void)rk;
    if (m->err) {
        kf->delivery_errors++;
        snprintf(kf->last_error, sizeof kf->last_error, "%s", rd_kafka_err2str(m->err));
    }
}

/* ------------------------------------------------------------------ */
/* Topic metadata                                                      */
/* ------------------------------------------------------------------ */

/*
 * Look the topic up.  Returns the partition count (>0), 0 if the topic
 * does not exist, or -1 if the brokers could not be reached.
 */
static int topic_partitions(kfh_file *kf, int32_t **ids)
{
    const struct rd_kafka_metadata *md = NULL;
    rd_kafka_topic_t *rkt = rd_kafka_topic_new(kf->rk, kf->topic, NULL);
    rd_kafka_resp_err_t err;
    int n = -1, i;

    err = rd_kafka_metadata(kf->rk, 0, rkt, &md, kf->timeout_ms);
    rd_kafka_topic_destroy(rkt);
    if (err) {
        kfh_log(kf->topic, "can't reach the brokers: %s", rd_kafka_err2str(err));
        return -1;
    }
    if (md->topic_cnt < 1
        || md->topics[0].err == RD_KAFKA_RESP_ERR_UNKNOWN_TOPIC_OR_PART
        || md->topics[0].partition_cnt == 0) {
        n = 0;
    } else if (md->topics[0].err) {
        kfh_log(kf->topic, "metadata error: %s", rd_kafka_err2str(md->topics[0].err));
    } else {
        n = md->topics[0].partition_cnt;
        if (ids) {
            *ids = malloc(sizeof(int32_t) * (size_t)n);
            for (i = 0; i < n; i++) (*ids)[i] = md->topics[0].partitions[i].id;
        }
    }
    rd_kafka_metadata_destroy(md);
    return n;
}

/* Create the topic with the Admin API (used by OPEN OUTPUT). */
static int create_topic(kfh_file *kf)
{
    char err[512];
    rd_kafka_NewTopic_t *nt;
    rd_kafka_queue_t *q;
    rd_kafka_event_t *ev;
    int rc = -1;

    /* replication factor -1 = broker default */
    nt = rd_kafka_NewTopic_new(kf->topic, kf->partitions, -1, err, sizeof err);
    if (!nt) { kfh_log(kf->topic, "can't describe new topic: %s", err); return -1; }

    q = rd_kafka_queue_new(kf->rk);
    rd_kafka_CreateTopics(kf->rk, &nt, 1, NULL, q);
    ev = rd_kafka_queue_poll(q, kf->timeout_ms + 1000);
    if (!ev) {
        kfh_log(kf->topic, "timed out creating the topic");
    } else if (rd_kafka_event_error(ev)) {
        kfh_log(kf->topic, "can't create topic: %s", rd_kafka_event_error_string(ev));
    } else {
        size_t cnt;
        const rd_kafka_topic_result_t **res =
            rd_kafka_CreateTopics_result_topics(rd_kafka_event_CreateTopics_result(ev), &cnt);
        rd_kafka_resp_err_t e = cnt ? rd_kafka_topic_result_error(res[0]) : RD_KAFKA_RESP_ERR_NO_ERROR;
        if (e == RD_KAFKA_RESP_ERR_NO_ERROR || e == RD_KAFKA_RESP_ERR_TOPIC_ALREADY_EXISTS)
            rc = 0;
        else
            kfh_log(kf->topic, "can't create topic: %s", rd_kafka_topic_result_error_string(res[0]));
    }
    if (ev) rd_kafka_event_destroy(ev);
    rd_kafka_queue_destroy(q);
    rd_kafka_NewTopic_destroy(nt);
    return rc;
}

/* ------------------------------------------------------------------ */
/* OPEN                                                                */
/* ------------------------------------------------------------------ */

static int open_input(kfh_file *kf, FCD3 *fcd, rd_kafka_conf_t *conf)
{
    char err[512];
    int32_t *ids = NULL;
    rd_kafka_topic_partition_list_t *tp;
    int n, i;

    conf_set(conf, "group.id", kf->group, kf->topic);
    conf_set(conf, "enable.auto.commit", "false", kf->topic);   /* we commit at CLOSE */
    conf_set(conf, "enable.auto.offset.store", "false", kf->topic);
    conf_set(conf, "enable.partition.eof", "true", kf->topic);  /* see part_passed */

    if (!(kf->rk = rd_kafka_new(RD_KAFKA_CONSUMER, conf, err, sizeof err))) {
        kfh_log(kf->topic, "can't start consumer: %s", err);
        rd_kafka_conf_destroy(conf);
        return finish(fcd, "30");
    }

    n = topic_partitions(kf, &ids);
    if (n < 0) return finish(fcd, "30");
    if (n == 0) {
        if (fcd->otherFlags & OTH_OPTIONAL) {
            /* OPTIONAL file that isn't there: open OK, first READ is AT END */
            kf->remaining = 0;
            return finish(fcd, "05");
        }
        kfh_log(kf->topic, "topic does not exist");
        return finish(fcd, "35");
    }

    /* Where to start (committed position) and where to stop (watermark). */
    kf->nparts = n;
    kf->parts = calloc((size_t)n, sizeof(kfh_part));
    tp = rd_kafka_topic_partition_list_new(n);
    for (i = 0; i < n; i++) {
        kf->parts[i].partition = ids[i];
        rd_kafka_topic_partition_list_add(tp, kf->topic, ids[i])->offset = RD_KAFKA_OFFSET_INVALID;
    }
    free(ids);

    if (!kf->from_beginning) {
        /* Right after a broker starts, or the first time a group is used,
         * the group coordinator may not be ready yet: newer librdkafka
         * returns that instead of waiting, so wait and ask again. */
        rd_kafka_resp_err_t e;
        int waited = 0;
        for (;;) {
            e = rd_kafka_committed(kf->rk, tp, kf->timeout_ms);
            if ((e != RD_KAFKA_RESP_ERR_NOT_COORDINATOR
                 && e != RD_KAFKA_RESP_ERR_COORDINATOR_NOT_AVAILABLE
                 && e != RD_KAFKA_RESP_ERR_COORDINATOR_LOAD_IN_PROGRESS)
                || waited >= kf->timeout_ms)
                break;
            {
                struct timespec ts = { 0, 200 * 1000000L };
                nanosleep(&ts, NULL);
            }
            waited += 200;
        }
        if (e) {
            kfh_log(kf->topic, "can't fetch committed offsets: %s", rd_kafka_err2str(e));
            rd_kafka_topic_partition_list_destroy(tp);
            return finish(fcd, "30");
        }
    }

    kf->remaining = 0;
    for (i = 0; i < n; i++) {
        int64_t lo, hi, start;
        rd_kafka_resp_err_t e = rd_kafka_query_watermark_offsets(
            kf->rk, kf->topic, kf->parts[i].partition, &lo, &hi, kf->timeout_ms);
        if (e) {
            kfh_log(kf->topic, "can't read partition %d bounds: %s",
                    kf->parts[i].partition, rd_kafka_err2str(e));
            rd_kafka_topic_partition_list_destroy(tp);
            return finish(fcd, "30");
        }
        start = tp->elems[i].offset;           /* committed, or INVALID */
        if (start < lo) start = lo;            /* none yet, or aged out  */
        if (start > hi) start = hi;
        tp->elems[i].offset = start;
        kf->parts[i].next = start;
        kf->parts[i].end  = hi;
        kf->parts[i].done = (start >= hi);
        if (!kf->parts[i].done) kf->remaining++;
    }

    /* Partitions with nothing to read are paused right away. */
    if (rd_kafka_assign(kf->rk, tp) != RD_KAFKA_RESP_ERR_NO_ERROR) {
        kfh_log(kf->topic, "can't assign partitions");
        rd_kafka_topic_partition_list_destroy(tp);
        return finish(fcd, "30");
    }
    if (kf->follow_ms == 0) {
        rd_kafka_topic_partition_list_t *idle = rd_kafka_topic_partition_list_new(n);
        for (i = 0; i < n; i++)
            if (kf->parts[i].done)
                rd_kafka_topic_partition_list_add(idle, kf->topic, kf->parts[i].partition);
        if (idle->cnt) rd_kafka_pause_partitions(kf->rk, idle);
        rd_kafka_topic_partition_list_destroy(idle);
    }
    rd_kafka_topic_partition_list_destroy(tp);
    return finish(fcd, "00");
}

static int open_output(kfh_file *kf, FCD3 *fcd, rd_kafka_conf_t *conf, int extend)
{
    char err[512];
    int n;
    const char *st = "00";

    conf_set(conf, "enable.idempotence", "true", kf->topic);  /* keeps order on retry */
    conf_set(conf, "allow.auto.create.topics", "false", kf->topic);
    rd_kafka_conf_set_dr_msg_cb(conf, on_delivery);
    rd_kafka_conf_set_opaque(conf, kf);

    if (!(kf->rk = rd_kafka_new(RD_KAFKA_PRODUCER, conf, err, sizeof err))) {
        kfh_log(kf->topic, "can't start producer: %s", err);
        rd_kafka_conf_destroy(conf);
        return finish(fcd, "30");
    }

    n = topic_partitions(kf, NULL);
    if (n < 0) return finish(fcd, "30");
    if (n == 0) {
        if (extend && !(fcd->otherFlags & OTH_OPTIONAL)) {
            kfh_log(kf->topic, "topic does not exist (OPEN EXTEND needs it, or SELECT OPTIONAL)");
            return finish(fcd, "35");
        }
        if (create_topic(kf) != 0) return finish(fcd, "30");
        if (extend) st = "05";
    }
    return finish(fcd, st);
}

static int do_open(FCD3 *fcd, char *spec, int op)
{
    kfh_file *kf = calloc(1, sizeof *kf);
    rd_kafka_conf_t *conf = rd_kafka_conf_new();
    const char *brokers = getenv("COB_KAFKA_BROKERS");
    const char *group = getenv("COB_KAFKA_GROUP");
    int rc;

    kf->magic = KFH_MAGIC;
    kf->line_seq = (fcd->fileOrg == ORG_LINE_SEQ);
    kf->group = strdup(group && *group ? group : "cobol");
    kf->timeout_ms = 10000;
    kf->partitions = 1;

    conf_set(conf, "bootstrap.servers", "localhost:9092", NULL);
    conf_set(conf, "client.id", "kafkafh", NULL);
    if (load_config_file(conf, spec) != 0) {
        rd_kafka_conf_destroy(conf); free_file(kf);
        return finish(fcd, "30");
    }
    if (brokers && *brokers) conf_set(conf, "bootstrap.servers", brokers, NULL);
    if (parse_options(kf, spec, conf) != 0) {
        rd_kafka_conf_destroy(conf); free_file(kf);
        return finish(fcd, "31");
    }

    switch (op) {
    case OP_OPEN_INPUT:
    case OP_OPEN_INPUT_NOREWIND:
        rc = open_input(kf, fcd, conf);
        fcd->openMode = OPEN_INPUT;
        break;
    case OP_OPEN_OUTPUT:
    case OP_OPEN_OUTPUT_NOREWIND:
        kf->output = 1;
        rc = open_output(kf, fcd, conf, 0);
        fcd->openMode = OPEN_OUTPUT;
        break;
    case OP_OPEN_EXTEND:
        kf->output = 1;
        rc = open_output(kf, fcd, conf, 1);
        fcd->openMode = OPEN_EXTEND;
        break;
    default:   /* OPEN I-O, OPEN INPUT REVERSED: a topic can't do these */
        rd_kafka_conf_destroy(conf);
        free_file(kf);
        kfh_log(spec, "only OPEN INPUT, OUTPUT and EXTEND work on a Kafka topic");
        fcd->openMode = OPEN_NOT_OPEN;
        return finish(fcd, "37");
    }

    if (fcd->fileStatus[0] == '0') {
        fcd->fileHandle = kf;            /* from now on this file is ours */
    } else {
        free_file(kf);                   /* (conf was consumed by rd_kafka_new) */
        fcd->openMode = OPEN_NOT_OPEN;
    }
    return rc;
}

/* ------------------------------------------------------------------ */
/* READ                                                                */
/* ------------------------------------------------------------------ */

static kfh_part *find_part(kfh_file *kf, int32_t p)
{
    int i;
    for (i = 0; i < kf->nparts; i++)
        if (kf->parts[i].partition == p) return &kf->parts[i];
    return NULL;
}

/* Mark a partition finished and stop fetching from it. */
static void part_done(kfh_file *kf, kfh_part *pt)
{
    rd_kafka_topic_partition_list_t *l;
    if (pt->done) return;
    pt->done = 1;
    kf->remaining--;
    if (kf->follow_ms != 0) return;          /* following: keep fetching */
    l = rd_kafka_topic_partition_list_new(1);
    rd_kafka_topic_partition_list_add(l, kf->topic, pt->partition);
    rd_kafka_pause_partitions(kf->rk, l);
    rd_kafka_topic_partition_list_destroy(l);
}

/*
 * The consumer is past the snapshot without having seen its last offset.
 * That happens when the last offsets aren't records: a transaction ends with
 * a marker that takes up an offset but is never delivered, and aborted or
 * expired records aren't delivered either.
 */
static void part_passed(kfh_file *kf, kfh_part *pt)
{
    if (pt->next < pt->end) pt->next = pt->end;  /* CLOSE commits past them */
    part_done(kf, pt);
}

/* Copy a message into the COBOL record area. */
static int deliver(kfh_file *kf, FCD3 *fcd, const rd_kafka_message_t *m)
{
    unsigned int maxlen = LDCOMPX4(fcd->maxRecLen);
    unsigned int minlen = LDCOMPX4(fcd->minRecLen);
    size_t len = m->len;
    const char *data = m->payload;
    const char *st = "00";

    if (kf->line_seq) {
        /* A text line: drop one trailing newline that other tools add. */
        if (len && data[len - 1] == '\n') len--;
        if (len && data[len - 1] == '\r') len--;
    }
    if (len > maxlen) {
        st = "04";                      /* record longer than the FD: truncated */
        len = maxlen;
    } else if (!kf->line_seq && len < minlen) {
        st = "04";                      /* binary record shorter than the FD */
    }
    memcpy(fcd->recPtr, data, len);
    if (len < maxlen) memset(fcd->recPtr + len, ' ', maxlen - len);
    STCOMPX4((unsigned int)(len < minlen ? minlen : len), fcd->curRecLen);
    return finish(fcd, st);
}

static int do_read(kfh_file *kf, FCD3 *fcd)
{
    if (kf->output) return finish(fcd, "47");   /* READ on a file opened for output */
    if (kf->at_end) return finish(fcd, "46");   /* READ again after AT END */

    for (;;) {
        rd_kafka_message_t *m;
        kfh_part *pt;
        int wait;

        if (kf->remaining == 0 && kf->follow_ms == 0) {
            kf->at_end = 1;
            return finish(fcd, "10");
        }
        /* Records known to exist: wait up to timeout.  Following: follow_ms. */
        wait = kf->remaining > 0 ? kf->timeout_ms
             : (kf->follow_ms < 0 ? 1000 : kf->follow_ms);

        m = rd_kafka_consumer_poll(kf->rk, wait);
        if (!m) {
            if (kf->remaining > 0) {
                kfh_log(kf->topic, "no record arrived within %d ms although the topic has more",
                        kf->timeout_ms);
                return finish(fcd, "30");
            }
            if (kf->follow_ms < 0) continue;       /* follow=forever */
            kf->at_end = 1;
            return finish(fcd, "10");
        }
        if (m->err) {
            if (m->err == RD_KAFKA_RESP_ERR__PARTITION_EOF) {
                pt = find_part(kf, m->partition);
                if (pt && m->offset >= pt->end) part_passed(kf, pt);
                rd_kafka_message_destroy(m);
                continue;
            }
            kfh_log(kf->topic, "consume error: %s", rd_kafka_message_errstr(m));
            rd_kafka_message_destroy(m);
            return finish(fcd, "30");
        }

        pt = find_part(kf, m->partition);
        if (!pt || (kf->follow_ms == 0 && m->offset >= pt->end)) {
            /* Arrived after OPEN in snapshot mode: not part of this "file". */
            if (pt) part_passed(kf, pt);
            rd_kafka_message_destroy(m);
            continue;
        }
        pt->next = m->offset + 1;
        if (pt->next >= pt->end) part_done(kf, pt);

        if (m->payload == NULL) {               /* tombstone: no record */
            rd_kafka_message_destroy(m);
            continue;
        }
        pt->delivered = 1;
        {
            int rc = deliver(kf, fcd, m);
            rd_kafka_message_destroy(m);
            return rc;
        }
    }
}

/* ------------------------------------------------------------------ */
/* WRITE                                                               */
/* ------------------------------------------------------------------ */

static int do_write(kfh_file *kf, FCD3 *fcd)
{
    size_t len = LDCOMPX4(fcd->curRecLen);
    const unsigned char *rec = fcd->recPtr;
    const unsigned char *key = NULL;
    size_t klen = 0;
    rd_kafka_resp_err_t err;

    if (!kf->output) return finish(fcd, "48");  /* WRITE on a file opened for input */

    if (kf->line_seq)                            /* text: trailing spaces are padding */
        while (len > 0 && rec[len - 1] == ' ') len--;

    if (kf->key_len > 0 && (size_t)kf->key_off < LDCOMPX4(fcd->curRecLen)) {
        key = rec + kf->key_off;
        klen = (size_t)kf->key_len;
        if (kf->key_off + klen > LDCOMPX4(fcd->curRecLen))
            klen = LDCOMPX4(fcd->curRecLen) - (size_t)kf->key_off;
        while (klen > 0 && key[klen - 1] == ' ') klen--;
    }

    for (;;) {
        err = rd_kafka_producev(kf->rk,
                                RD_KAFKA_V_TOPIC(kf->topic),
                                RD_KAFKA_V_VALUE((void *)rec, len),
                                RD_KAFKA_V_KEY((void *)key, klen),
                                RD_KAFKA_V_MSGFLAGS(RD_KAFKA_MSG_F_COPY),
                                RD_KAFKA_V_END);
        if (err != RD_KAFKA_RESP_ERR__QUEUE_FULL) break;
        rd_kafka_poll(kf->rk, 100);              /* local queue full: let it drain */
    }
    if (err) {
        kfh_log(kf->topic, "produce failed: %s", rd_kafka_err2str(err));
        return finish(fcd, "30");
    }

    if (kf->sync) rd_kafka_flush(kf->rk, kf->timeout_ms);
    rd_kafka_poll(kf->rk, 0);                     /* run delivery callbacks */
    if (kf->delivery_errors) {
        kfh_log(kf->topic, "%ld earlier record(s) were not delivered: %s",
                kf->delivery_errors, kf->last_error);
        return finish(fcd, "30");
    }
    return finish(fcd, "00");
}

/* ------------------------------------------------------------------ */
/* CLOSE                                                               */
/* ------------------------------------------------------------------ */

static int do_close(kfh_file *kf, FCD3 *fcd)
{
    const char *st = "00";

    if (kf->output) {
        if (rd_kafka_flush(kf->rk, kf->timeout_ms * 3) != RD_KAFKA_RESP_ERR_NO_ERROR) {
            kfh_log(kf->topic, "%d record(s) still unacknowledged at CLOSE",
                    rd_kafka_outq_len(kf->rk));
            st = "30";
        }
        if (kf->delivery_errors) {
            kfh_log(kf->topic, "%ld record(s) were not delivered: %s",
                    kf->delivery_errors, kf->last_error);
            st = "30";
        }
    } else if (!kf->from_beginning && kf->nparts > 0) {
        /* Commit "next record to read" for every partition we READ from. */
        rd_kafka_topic_partition_list_t *l = rd_kafka_topic_partition_list_new(kf->nparts);
        int i;
        for (i = 0; i < kf->nparts; i++)
            if (kf->parts[i].delivered || kf->parts[i].next > 0)
                rd_kafka_topic_partition_list_add(l, kf->topic, kf->parts[i].partition)
                    ->offset = kf->parts[i].next;
        if (l->cnt) {
            rd_kafka_resp_err_t e = rd_kafka_commit(kf->rk, l, 0 /* synchronous */);
            if (e) {
                kfh_log(kf->topic, "commit failed, the next run will re-read: %s",
                        rd_kafka_err2str(e));
                st = "30";
            }
        }
        rd_kafka_topic_partition_list_destroy(l);
        rd_kafka_consumer_close(kf->rk);
    }

    fcd->fileHandle = NULL;
    fcd->openMode = OPEN_NOT_OPEN;
    free_file(kf);
    return finish(fcd, st);
}

/* ------------------------------------------------------------------ */
/* GnuCOBOL 3.2.0: tell libcob which file failed                       */
/* ------------------------------------------------------------------ */

/*
 * When a callable file handler returns an error status, libcob 3.2.0
 * raises the I-O exception but never sets cob_error_file, and the
 * program's default error handler then reads through that NULL pointer
 * (a SIGSEGV, "attempt to reference invalid memory address").  Later
 * libcob sets it itself.  So at OPEN we learn the program's cob_file for
 * this FCD, and after every error we point cob_error_file at it.
 *
 * libcob keeps no public FCD -> cob_file map, but its own EXTFH() finds
 * the cob_file for an FCD and records it as the error file on any
 * operation.  An UNLOCK on a file libcob sees as closed touches nothing
 * else; the FCD and the previous error file are put back afterwards.
 */
#if defined(__LIBCOB_RELEASE) && __LIBCOB_RELEASE >= 30200
#define KFH_SET_ERROR_FILE 1
#endif

static void *libcob_file_for(FCD3 *fcd)
{
#ifdef KFH_SET_ERROR_FILE
    cob_global *g = cob_get_global_ptr();
    cob_file *before, *f;
    unsigned char op[2];
    FCD3 saved;

    if (!g) return NULL;
    before = g->cob_error_file;
    saved = *fcd;
    STCOMPX2(OP_UNLOCK_REC, op);
    (void)EXTFH(op, fcd);
    *fcd = saved;
    f = g->cob_error_file;
    g->cob_error_file = before;
    return f;
#else
    (void)fcd;
    return NULL;
#endif
}

static void set_error_file(FCD3 *fcd, void *cobfile)
{
#ifdef KFH_SET_ERROR_FILE
    cob_global *g = cob_get_global_ptr();
    if (g && cobfile && fcd->fileStatus[0] != '0')
        g->cob_error_file = cobfile;
#else
    (void)fcd; (void)cobfile;
#endif
}

/* ------------------------------------------------------------------ */
/* The entry point named by -fcallfh                                   */
/* ------------------------------------------------------------------ */

static int kafka_op(kfh_file *kf, FCD3 *fcd, int op);

int KAFKAFH(unsigned char *opcode, FCD3 *fcd)
{
    int op = LDCOMPX2(opcode);
    kfh_file *kf = fcd->fileHandle;

    if (kf && kf->magic == KFH_MAGIC) {
        /* A Kafka file that is open (CLOSE frees kf, so keep cobfile) */
        void *cobfile = kf->cobfile;
        int rc = kafka_op(kf, fcd, op);
        set_error_file(fcd, cobfile);
        return rc;
    }

    /* Not an open Kafka file.  Is this an OPEN of one? */
    if ((op & 0xFFF0) == 0xFA00) {
        char *name = fcd_name(fcd);
        char *spec = name ? kafka_spec(name) : NULL;
        free(name);
        if (spec) {
            /* before do_open: libcob still sees the file as closed */
            void *cobfile = libcob_file_for(fcd);
            int rc = do_open(fcd, spec, op);
            free(spec);
            if (fcd->fileStatus[0] == '0' && fcd->fileHandle)
                ((kfh_file *)fcd->fileHandle)->cobfile = cobfile;
            set_error_file(fcd, cobfile);
            return rc;
        }
    }

    /* Everything else is an ordinary file: libcob's own handler. */
    return EXTFH(opcode, fcd);
}

/* One operation on an open Kafka file */
static int kafka_op(kfh_file *kf, FCD3 *fcd, int op)
{
    {
        switch (op) {
        case OP_CLOSE: case OP_CLOSE_LOCK: case OP_CLOSE_NO_REWIND:
        case OP_CLOSE_REEL: case OP_CLOSE_REMOVE: case OP_CLOSE_NOREWIND:
            return do_close(kf, fcd);
        case OP_READ_SEQ: case OP_READ_SEQ_NO_LOCK:
        case OP_READ_SEQ_LOCK: case OP_READ_SEQ_KEPT_LOCK:
            return do_read(kf, fcd);
        case OP_WRITE:
        case OP_WRITE_BEFORE: case OP_WRITE_AFTER:
        case OP_WRITE_BEFORE_TAB: case OP_WRITE_AFTER_TAB:
        case OP_WRITE_BEFORE_PAGE: case OP_WRITE_AFTER_PAGE:
            return do_write(kf, fcd);
        case OP_OPEN_INPUT: case OP_OPEN_OUTPUT: case OP_OPEN_IO:
        case OP_OPEN_EXTEND: case OP_OPEN_INPUT_NOREWIND:
        case OP_OPEN_OUTPUT_NOREWIND: case OP_OPEN_INPUT_REVERSED:
            return finish(fcd, "41");             /* already open */
        case OP_REWRITE: case OP_DELETE:
            return finish(fcd, "49");             /* needs OPEN I-O */
        case OP_UNLOCK: case OP_UNLOCK_REC: case OP_COMMIT:
        case OP_ROLLBACK: case OP_FLUSH: case OP_GETINFO:
            return finish(fcd, "00");
        default:                                  /* START, READ PREVIOUS, keyed READ */
            kfh_log(kf->topic, "operation %04X is not supported on a topic", op);
            return finish(fcd, "47");
        }
    }
}
