#include "sqlite3ext.h"
#include <string.h>
SQLITE_EXTENSION_INIT1

typedef struct {
    int refs;
    int statements;
    sqlite3_int64 peak[2];
} Counts;

typedef struct {
    sqlite3_io_methods methods;
    const sqlite3_io_methods *original;
    Counts *counts;
    int index;
} WatchedFile;

static sqlite3_file *file_of(sqlite3 *db, int index) {
    sqlite3_file *file = 0;
    int op = index ? SQLITE_FCNTL_JOURNAL_POINTER : SQLITE_FCNTL_FILE_POINTER;
    if (sqlite3_file_control(db, "main", op, &file) != SQLITE_OK) return 0;
    return file && file->pMethods ? file : 0;
}

static sqlite3_int64 size(sqlite3 *db, int index) {
    sqlite3_file *file = file_of(db, index);
    sqlite3_int64 bytes = 0;
    if (file) file->pMethods->xFileSize(file, &bytes);
    return bytes;
}

static void release(void *data) {
    Counts *counts = data;
    if (--counts->refs == 0) sqlite3_free(counts);
}

static void sample(sqlite3_file *file) {
    WatchedFile *watch = (WatchedFile *)file->pMethods;
    sqlite3_int64 bytes;
    if (watch->original->xFileSize(file, &bytes) == SQLITE_OK &&
        bytes > watch->counts->peak[watch->index])
        watch->counts->peak[watch->index] = bytes;
}

static int truncate_file(sqlite3_file *file, sqlite3_int64 length) {
    WatchedFile *watch = (WatchedFile *)file->pMethods;
    sample(file);
    return watch->original->xTruncate(file, length);
}

static int close_file(sqlite3_file *file) {
    WatchedFile *watch = (WatchedFile *)file->pMethods;
    sample(file);
    file->pMethods = watch->original;
    release(watch->counts);
    sqlite3_free(watch);
    return file->pMethods->xClose(file);
}

static void watch_file(sqlite3 *db, Counts *counts, int index) {
    sqlite3_file *file = file_of(db, index);
    if (!file || file->pMethods->xClose == close_file) return;
    WatchedFile *watch = sqlite3_malloc(sizeof(*watch));
    if (!watch) return;
    watch->methods = *file->pMethods;
    watch->original = file->pMethods;
    watch->counts = counts;
    watch->index = index;
    watch->methods.xTruncate = truncate_file;
    watch->methods.xClose = close_file;
    counts->refs++;
    file->pMethods = &watch->methods;
}

static int trace(unsigned event, void *data, void *statement, void *text) {
    Counts *counts = data;
    if (event == SQLITE_TRACE_STMT && strncmp(text, "--", 2) &&
        strncmp(text, "select count_probe(", 19))
        counts->statements++;
    for (int i = 0; i < 2; i++)
        watch_file(sqlite3_db_handle(statement), counts, i);
    return 0;
}

static void probe(sqlite3_context *ctx, int argc, sqlite3_value **args) {
    Counts *counts = sqlite3_user_data(ctx);
    sqlite3 *db = sqlite3_context_db_handle(ctx);
    int op = sqlite3_value_int(args[0]);
    int value, high;
    switch (op) {
        case 0: sqlite3_result_int(ctx, counts->statements); return;
        case 1: sqlite3_result_int64(ctx, sqlite3_total_changes64(db)); return;
        case 2: case 3: sqlite3_result_int64(ctx, size(db, op - 2)); return;
        case 4: case 5: {
            sqlite3_int64 end = size(db, op - 4);
            sqlite3_int64 peak = counts->peak[op - 4];
            sqlite3_result_int64(ctx, end > peak ? end : peak);
            return;
        }
        case 6:
            for (int i = 0; i < 2; i++) counts->peak[i] = size(db, i);
            sqlite3_result_null(ctx);
            return;
    }
    if (sqlite3_db_status(db, op, &value, &high, 0) != SQLITE_OK)
        sqlite3_result_error(ctx, "Failed to read SQLite cache status", -1);
    else sqlite3_result_int(ctx, value);
}

#ifdef _WIN32
__declspec(dllexport)
#endif
int sqlite3_countprobe_init(sqlite3 *db, char **error, const sqlite3_api_routines *api) {
    SQLITE_EXTENSION_INIT2(api);
    Counts *counts = sqlite3_malloc(sizeof(*counts));
    if (!counts) return SQLITE_NOMEM;
    memset(counts, 0, sizeof(*counts));
    counts->refs = 1;
    int rc = sqlite3_create_function_v2(db, "count_probe", 1, SQLITE_UTF8,
        counts, probe, 0, 0, release);
    if (rc != SQLITE_OK) return rc;
    return sqlite3_trace_v2(db, SQLITE_TRACE_STMT | SQLITE_TRACE_PROFILE, trace, counts);
}
