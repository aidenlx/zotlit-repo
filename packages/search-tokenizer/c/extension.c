#include "sqlite3ext.h"
#include <stddef.h>
SQLITE_EXTENSION_INIT1

typedef int (*emit_token)(void *, const char *, int, int, int, int);
extern int zot_tokenize(void *, const char *, int, int, emit_token);
extern int zot_tokenize_with_ends(void *, const char *, int, int, emit_token);
extern int zot_tokenize_prefix(void *, const char *, int, emit_token);
extern int zot_distance(const unsigned char *, int, const unsigned char *, int, int);
extern void zot_highlight(const unsigned char *, int, const unsigned char *, int, int, void *, void (*)(void *, int, int));
typedef void (*emit_text)(void *, const char *, int);
extern void zot_fold(const unsigned char *, int, void *, emit_text);
extern void zot_note_text(const unsigned char *, int, void *, emit_text);
extern void zot_year(const unsigned char *, int, void *, emit_text);
extern void zot_name(const unsigned char *const *, const int *, int, void *, emit_text);

struct Fts5Tokenizer {
    int with_ends;
    int min_end_code_points;
};

struct split_ctx {
    void *ctx;
    int (*token)(void *, int, const char *, int, int, int);
};

/* tokenize = 'zotlit' gives the words, and tokenize = 'zotlit ends 4' the words and their ends of 4 code points or more. */
static int create_tokenizer(void *ctx, const char **args, int argc, Fts5Tokenizer **out) {
    (void)ctx;
    int min_end_code_points = 0;
    if (argc) {
        if (argc != 2 || sqlite3_stricmp(args[0], "ends")) return SQLITE_ERROR;
        const char *digit = args[1];
        for (; *digit >= '0' && *digit <= '9' && min_end_code_points < 100; ++digit)
            min_end_code_points = min_end_code_points * 10 + *digit - '0';
        if (*digit || !min_end_code_points) return SQLITE_ERROR;
    }
    Fts5Tokenizer *tokenizer = sqlite3_malloc((int)sizeof *tokenizer);
    if (!tokenizer) return SQLITE_NOMEM;
    tokenizer->with_ends = argc > 0;
    tokenizer->min_end_code_points = min_end_code_points;
    *out = tokenizer;
    return SQLITE_OK;
}

static void delete_tokenizer(Fts5Tokenizer *tokenizer) { sqlite3_free(tokenizer); }

static int forward(void *p, const char *term, int len, int start, int end, int colocated) {
    struct split_ctx *s = p;
    return s->token(s->ctx, colocated ? FTS5_TOKEN_COLOCATED : 0, term, len, start, end);
}

static int split(Fts5Tokenizer *tokenizer, void *ctx, int flags, const char *input, int len,
                 int (*token)(void *, int, const char *, int, int, int)) {
    struct split_ctx s = {ctx, token};
    int query = flags & FTS5_TOKENIZE_QUERY;
    if (tokenizer->with_ends && !query)
        return zot_tokenize_with_ends(&s, input, len, tokenizer->min_end_code_points, forward);
    if (tokenizer->with_ends && flags & FTS5_TOKENIZE_PREFIX) return zot_tokenize_prefix(&s, input, len, forward);
    return zot_tokenize(&s, input, len, !query, forward);
}

static int write_json(void *p, const char *term, int len, int start, int end, int colocated) {
    (void)colocated;
    sqlite3_str *json = p;
    if (sqlite3_str_length(json) > 1) sqlite3_str_appendchar(json, 1, ',');
    sqlite3_str_appendchar(json, 1, '[');
    sqlite3_str_appendchar(json, 1, '"');
    for (int i = 0; i < len; ++i) {
        unsigned char c = (unsigned char)term[i];
        if (c == '"' || c == '\\') sqlite3_str_appendchar(json, 1, '\\');
        if (c < 32) sqlite3_str_appendf(json, "\\u%04x", c);
        else sqlite3_str_appendchar(json, 1, (char)c);
    }
    sqlite3_str_appendf(json, "\",%d,%d]", start, end);
    return sqlite3_str_errcode(json);
}

static void tokens_fn(sqlite3_context *ctx, int argc, sqlite3_value **args) {
    (void)argc;
    const char *text = (const char *)sqlite3_value_text(args[0]);
    int n = sqlite3_value_bytes(args[0]);
    sqlite3_str *json = sqlite3_str_new(sqlite3_context_db_handle(ctx));
    sqlite3_str_appendchar(json, 1, '[');
    int rc = text ? zot_tokenize(json, text, n, 0, write_json) : 0;
    sqlite3_str_appendchar(json, 1, ']');
    if (!rc) rc = sqlite3_str_errcode(json);
    char *out = sqlite3_str_finish(json);
    if (rc) { sqlite3_free(out); sqlite3_result_error_code(ctx, rc); return; }
    sqlite3_result_text(ctx, out, -1, sqlite3_free);
}

static void distance_fn(sqlite3_context *ctx, int argc, sqlite3_value **args) {
    const unsigned char *a = sqlite3_value_text(args[0]);
    const unsigned char *b = sqlite3_value_text(args[1]);
    int cap = argc > 2 ? sqlite3_value_int(args[2]) : -1;
    sqlite3_result_int(ctx, zot_distance(a, sqlite3_value_bytes(args[0]), b, sqlite3_value_bytes(args[1]), cap));
}

static void write_range(void *p, int start, int end) {
    sqlite3_str *json = p;
    if (sqlite3_str_length(json) > 1) sqlite3_str_appendchar(json, 1, ',');
    sqlite3_str_appendf(json, "[%d,%d]", start, end);
}

static void highlight_fn(sqlite3_context *ctx, int argc, sqlite3_value **args) {
    const unsigned char *t = sqlite3_value_text(args[0]);
    const unsigned char *w = sqlite3_value_text(args[1]);
    int tn = sqlite3_value_bytes(args[0]), wn = sqlite3_value_bytes(args[1]);
    sqlite3_str *json = sqlite3_str_new(sqlite3_context_db_handle(ctx));
    sqlite3_str_appendchar(json, 1, '[');
    zot_highlight(t, tn, w, wn, argc > 2 ? sqlite3_value_int(args[2]) : 0, json, write_range);
    sqlite3_str_appendchar(json, 1, ']');
    int err = sqlite3_str_errcode(json);
    char *out = sqlite3_str_finish(json);
    if (err) { sqlite3_free(out); sqlite3_result_error_code(ctx, err); }
    else sqlite3_result_text(ctx, out, -1, sqlite3_free);
}

static void result_text(void *p, const char *text, int len) {
    sqlite3_result_text((sqlite3_context *)p, text, len, SQLITE_TRANSIENT);
}

static void result_name(void *p, const char *text, int len) {
    if (len) result_text(p, text, len);
    else sqlite3_result_null((sqlite3_context *)p);
}

static void fold_fn(sqlite3_context *ctx, int argc, sqlite3_value **args) {
    (void)argc;
    zot_fold(sqlite3_value_text(args[0]), sqlite3_value_bytes(args[0]), ctx, result_text);
}

static void note_text_fn(sqlite3_context *ctx, int argc, sqlite3_value **args) {
    (void)argc;
    zot_note_text(sqlite3_value_text(args[0]), sqlite3_value_bytes(args[0]), ctx, result_text);
}

static void year_fn(sqlite3_context *ctx, int argc, sqlite3_value **args) {
    (void)argc;
    zot_year(sqlite3_value_text(args[0]), sqlite3_value_bytes(args[0]), ctx, result_text);
}

static void name_fn(sqlite3_context *ctx, int argc, sqlite3_value **args) {
    (void)argc;
    const unsigned char *fields[3];
    int lens[3];
    for (int i = 0; i < 3; ++i) {
        sqlite3_value *value = args[i == 2 ? 3 : i];
        fields[i] = sqlite3_value_text(value);
        lens[i] = sqlite3_value_bytes(value);
    }
    zot_name(fields, lens, sqlite3_value_int(args[2]), ctx, result_name);
}

#ifdef _WIN32
__declspec(dllexport)
#elif defined(__GNUC__)
__attribute__((visibility("default")))
#endif
int sqlite3_zotlit_init(sqlite3 *db, char **error, const sqlite3_api_routines *routines) {
    SQLITE_EXTENSION_INIT2(routines);
    fts5_api *api = NULL;
    sqlite3_stmt *stmt = NULL;
    int rc = sqlite3_prepare_v2(db, "SELECT fts5(?1)", -1, &stmt, NULL);
    if (!rc) rc = sqlite3_bind_pointer(stmt, 1, &api, "fts5_api_ptr", NULL);
    if (!rc && sqlite3_step(stmt) != SQLITE_ROW) rc = sqlite3_errcode(db);
    sqlite3_finalize(stmt);
    if (rc || !api) {
        if (error) *error = sqlite3_mprintf("FTS5 API unavailable");
        return rc ? rc : SQLITE_ERROR;
    }
    fts5_tokenizer methods = {create_tokenizer, delete_tokenizer, split};
    rc = api->xCreateTokenizer(api, "zotlit", NULL, &methods, NULL);
    const int pure = SQLITE_UTF8 | SQLITE_DETERMINISTIC | SQLITE_INNOCUOUS;
    if (!rc) rc = sqlite3_create_function(db, "zot_tokens", 1, pure, NULL, tokens_fn, NULL, NULL);
    if (!rc) rc = sqlite3_create_function(db, "zot_distance", 2, pure, NULL, distance_fn, NULL, NULL);
    if (!rc) rc = sqlite3_create_function(db, "zot_distance", 3, pure, NULL, distance_fn, NULL, NULL);
    if (!rc) rc = sqlite3_create_function(db, "zot_highlight", 2, pure, NULL, highlight_fn, NULL, NULL);
    if (!rc) rc = sqlite3_create_function(db, "zot_highlight", 3, pure, NULL, highlight_fn, NULL, NULL);
    if (!rc) rc = sqlite3_create_function(db, "zot_fold", 1, pure, NULL, fold_fn, NULL, NULL);
    if (!rc) rc = sqlite3_create_function(db, "zot_note_text", 1, pure, NULL, note_text_fn, NULL, NULL);
    if (!rc) rc = sqlite3_create_function(db, "zot_year", 1, pure, NULL, year_fn, NULL, NULL);
    if (!rc) rc = sqlite3_create_function(db, "zot_name", 4, pure, NULL, name_fn, NULL, NULL);
    return rc;
}
