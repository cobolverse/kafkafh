// Runs a COBOL program from kafkafh.wasm.  Every run is a fresh instance, so
// it is a fresh process: nothing survives but the broker and the disk files.

export const OPS = {
  0xfa00: 'OPEN INPUT', 0xfa01: 'OPEN OUTPUT', 0xfa02: 'OPEN I-O', 0xfa03: 'OPEN EXTEND',
  0xfa80: 'CLOSE', 0xfaf5: 'READ', 0xfa8d: 'READ', 0xfad8: 'READ', 0xfad9: 'READ',
  0xfaf3: 'WRITE', 0xfae1: 'WRITE', 0xfae2: 'WRITE',
};

const nothing = () => {};

// opts: { program, env, files: {name: text}, broker, factory, module,
//         (factory: default export of kafkafh.mjs; module: compiled kafkafh.wasm)
//         onStmt(line, verb), onCall(op, fcd, name, rec), onReturn(op, fcd, status, rec),
//         onOut(line, isErr) } - the first three may return promises; the COBOL
// program stays suspended, in the middle of its statement, until they settle.
export function run(opts) {
  let killed = false;
  const never = new Promise(nothing);
  const guard = (fn) => (...a) => (killed ? never : Promise.resolve(fn?.(...a)).then(() => (killed ? never : 0)));
  let finish;
  const done = new Promise((r) => { finish = r; });
  const start = async () => {
    const host = {
      broker: opts.broker,
      stmt: guard(opts.onStmt),
      call: guard(opts.onCall),
      ret: guard(opts.onReturn),
    };
    const M = await opts.factory({
      host,
      instantiateWasm: (imports, ready) => {
        WebAssembly.instantiate(opts.module, imports).then((i) => ready(i, opts.module));
        return {};
      },
      print: (s) => !killed && opts.onOut?.(s, false),
      printErr: (s) => !killed && opts.onOut?.(s, true),
      preRun: [(m) => {
        for (const k of Object.keys(m.ENV)) if (/^(DD_|COB_|K(STAT|CHECK|TOPIC))/.test(k)) delete m.ENV[k];
        Object.assign(m.ENV, opts.env);
        for (const [n, text] of Object.entries(opts.files ?? {})) m.FS.writeFile(n, text);
      }],
      // STOP RUN.  (onExit would be the usual place, but Emscripten thinks the
      // runtime is still busy, because the program has been suspended before.)
      quit: (code, e) => {
        const files = {};
        for (const n of M.FS.readdir('.')) {
          if (M.FS.isFile(M.FS.stat(n).mode)) files[n] = M.FS.readFile(n);
        }
        if (!killed) finish({ code, files });
        throw e;
      },
    });
    try {
      await M.ccall('kfh_run', null, ['string'], [opts.program], { async: true });
    } catch (e) {
      if (e?.name !== 'ExitStatus') opts.onOut?.(String(e), true);
    }
  };
  start();
  return { done, kill() { killed = true; finish({ code: null, files: {}, killed: true }); } };
}
