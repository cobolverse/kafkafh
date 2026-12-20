/*
 * main.c - starts one of the sample COBOL programs in the page and reports
 *          what it does: every statement it reaches and every call it makes
 *          to the file handler.
 *
 * The linker's --wrap option puts __wrap_X in front of X, so neither the
 * programs, nor kafkafh.c, nor libcob had to be changed to be watched.
 */
#include <stdio.h>
#include <string.h>
#include <libcob.h>

extern int KWRITE(void), KREAD(void), KCHECK(void), KSTAT(void);

extern void pg_stmt(int line, const char *verb);
extern void pg_call(int op, const void *fcd, const char *name, int namelen,
                    const void *rec, int reclen);
extern void pg_return(int op, const void *fcd, int s0, int s1,
                      const void *rec, int reclen);

extern void __real_cob_trace_stmt(const char *stmt);
void __wrap_cob_trace_stmt(const char *stmt)
{
    cob_global *g = cob_get_global_ptr();
    __real_cob_trace_stmt(stmt);
    if (g && g->cob_current_module)
        pg_stmt(COB_GET_LINE_NUM(g->cob_current_module->module_stmt), stmt);
}

extern int __real_KAFKAFH(unsigned char *opcode, FCD3 *fcd);
int __wrap_KAFKAFH(unsigned char *opcode, FCD3 *fcd)
{
    int op = LDCOMPX2(opcode), rc;
    pg_call(op, fcd, (const char *)fcd->fnamePtr, LDCOMPX2(fcd->fnameLen),
            fcd->recPtr, (int)LDCOMPX4(fcd->curRecLen));
    rc = __real_KAFKAFH(opcode, fcd);
    pg_return(op, fcd, fcd->fileStatus[0], fcd->fileStatus[1],
              fcd->recPtr, (int)LDCOMPX4(fcd->curRecLen));
    return rc;
}

/* Not called main(): Ubuntu 24.04 pairs Emscripten 3.1.6 with a newer clang,
 * which gives main() a name that this Emscripten doesn't look for. */
void kfh_run(const char *program)
{
    char *argv[] = { (char *)program, NULL };
    cob_init(1, argv);
    if (strcmp(program, "kwrite") == 0) cob_stop_run(KWRITE());
    if (strcmp(program, "kread") == 0)  cob_stop_run(KREAD());
    if (strcmp(program, "kcheck") == 0) cob_stop_run(KCHECK());
    if (strcmp(program, "kstat") == 0)  cob_stop_run(KSTAT());
    cob_stop_run(2);
}
