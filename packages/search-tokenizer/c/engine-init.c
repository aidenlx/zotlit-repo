#include "sqlite3.h"
extern int sqlite3_zotlit_init(sqlite3 *, char **, const sqlite3_api_routines *);

void __wrap_abort(void) { __builtin_trap(); }

int sqlite3_wasm_extra_init(const char *unused) {
    (void)unused;
    return sqlite3_auto_extension((void (*)(void))sqlite3_zotlit_init);
}
