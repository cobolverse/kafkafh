/* The functions that rdkafka_page.c and main.c import.  `Module.host` is
 * supplied by js/runner.js.  pg_wait, pg_stmt, pg_call and pg_return suspend
 * the program while the page does something (ASYNCIFY_IMPORTS in build.sh).
 * Plain `function`s because Emscripten 3.1.6 can't parse arrow functions here. */
mergeInto(LibraryManager.library, {
  /* a copy, because memory may move or be written while the page looks at it */
  $pgBytes: function (p, n) { return HEAPU8.slice(p, p + n); },
  $pgBroker: function () { return Module['host'].broker; },

  pg_up__deps: ['$pgBroker'],
  pg_up: function () { return pgBroker().up ? 1 : 0; },
  pg_partitions: function (t) { return pgBroker().partitions(UTF8ToString(t)); },
  pg_create: function (t, n) { return pgBroker().create(UTF8ToString(t), n) ? 1 : 0; },
  pg_produce__deps: ['$pgBytes', '$pgBroker'],
  pg_produce: function (t, k, kl, v, vl) {
    return pgBroker().produce(UTF8ToString(t), kl ? pgBytes(k, kl) : null, pgBytes(v, vl));
  },
  pg_low: function (t, p) { return pgBroker().low(UTF8ToString(t), p); },
  pg_high: function (t, p) { return pgBroker().high(UTF8ToString(t), p); },
  pg_committed: function (g, t, p) { return pgBroker().committed(UTF8ToString(g), UTF8ToString(t), p); },
  pg_commit: function (g, t, p, o) { pgBroker().commit(UTF8ToString(g), UTF8ToString(t), p, o); },
  pg_fetch: function (t, p, from, vlen) {
    var r = pgBroker().fetch(UTF8ToString(t), p, from);
    if (!r) return -1;
    HEAP32[vlen >> 2] = r.value ? r.value.length : -1;
    return r.offset;
  },
  pg_copy: function (t, p, off, dst) {
    var r = pgBroker().fetch(UTF8ToString(t), p, off);
    if (r && r.value) HEAPU8.set(r.value, dst);
  },

  /* libcob looks for CALLed programs with dlopen().  These programs CALL
   * nothing, and a web page has no shared objects to find. */
  _dlopen_js: function () { return 0; },
  _dlsym_js: function () { return 0; },

  pg_wait: function (ms) {
    return Asyncify.handleAsync(function () { return pgBroker().wait(ms); });
  },
  pg_stmt: function (line, verb) {
    var v = UTF8ToString(verb);
    return Asyncify.handleAsync(function () { return Module['host'].stmt(line, v); });
  },
  pg_call__deps: ['$pgBytes'],
  pg_call: function (op, fcd, name, nl, rec, rl) {
    var n = String.fromCharCode.apply(null, pgBytes(name, nl)).replace(/[\s\0]+$/, '');
    var r = pgBytes(rec, rl);
    return Asyncify.handleAsync(function () { return Module['host'].call(op, fcd, n, r); });
  },
  pg_return__deps: ['$pgBytes'],
  pg_return: function (op, fcd, s0, s1, rec, rl) {
    var st = String.fromCharCode(s0, s1);
    var r = pgBytes(rec, rl);
    return Asyncify.handleAsync(function () { return Module['host'].ret(op, fcd, st, r); });
  },
});
