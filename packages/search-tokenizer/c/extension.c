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

/* Prototype: bm25 of FTS5 with a bounded count of the rows of each phrase. FTS5 counts all rows of each phrase one time for each statement, and that count takes most of the time of a ranked read. Here the count stops after RANK_SAMPLE rows, and the row ID that it reached gives the estimate for the index. */
#include <math.h>
#include <string.h>
#define RANK_SAMPLE 1000
struct rank_count { sqlite3_int64 rows; sqlite3_int64 last; };
struct rank_data { int phrases; double average; double *idf; double *freq; };
static int count_row(const Fts5ExtensionApi *api, Fts5Context *fts, void *user) {
    struct rank_count *count = user;
    count->last = api->xRowid(fts);
    return ++count->rows >= RANK_SAMPLE ? SQLITE_DONE : SQLITE_OK;
}
static void rank_fn(const Fts5ExtensionApi *api, Fts5Context *fts, sqlite3_context *ctx, int argc, sqlite3_value **args) {
    struct rank_data *data = api->xGetAuxdata(fts, 0);
    int rc = SQLITE_OK;
    if (!data) {
        int phrases = api->xPhraseCount(fts);
        sqlite3_int64 rows = 0, tokens = 0, bytes = (sqlite3_int64)sizeof *data + phrases * 2 * (sqlite3_int64)sizeof(double);
        data = sqlite3_malloc64(bytes);
        if (!data) { sqlite3_result_error_nomem(ctx); return; }
        memset(data, 0, bytes);
        data->phrases = phrases;
        data->idf = (double *)&data[1];
        data->freq = &data->idf[phrases];
        rc = api->xRowCount(fts, &rows);
        if (!rc) rc = api->xColumnTotalSize(fts, -1, &tokens);
        data->average = rows ? (double)tokens / (double)rows : 1;
        /* The read goes from the newest row down, so the row ID of the first call is near the largest row ID of the matches. */
        sqlite3_int64 top = api->xRowid(fts) > rows ? api->xRowid(fts) : rows;
        for (int i = 0; !rc && i < phrases; ++i) {
            struct rank_count count = {0, 0};
            rc = api->xQueryPhrase(fts, i, &count, count_row);
            double n = count.rows < RANK_SAMPLE ? (double)count.rows : (double)count.rows * (double)top / (double)count.last;
            if (n > (double)rows) n = (double)rows;
            double idf = log(((double)rows - n + 0.5) / (n + 0.5));
            data->idf[i] = idf <= 0 ? 1e-6 : idf;
        }
        if (!rc) rc = api->xSetAuxdata(fts, data, sqlite3_free);
        else sqlite3_free(data);
        if (rc) { sqlite3_result_error_code(ctx, rc); return; }
    }
    memset(data->freq, 0, sizeof(double) * data->phrases);
    int hits = 0, size = 0;
    rc = api->xInstCount(fts, &hits);
    for (int i = 0; !rc && i < hits; ++i) {
        int phrase, column, offset;
        rc = api->xInst(fts, i, &phrase, &column, &offset);
        if (!rc) data->freq[phrase] += argc > column ? sqlite3_value_double(args[column]) : 1.0;
    }
    if (!rc) rc = api->xColumnSize(fts, -1, &size);
    if (rc) { sqlite3_result_error_code(ctx, rc); return; }
    double score = 0;
    for (int i = 0; i < data->phrases; ++i)
        score += data->idf[i] * (data->freq[i] * 2.2 / (data->freq[i] + 1.2 * (0.25 + 0.75 * size / data->average)));
    sqlite3_result_double(ctx, -score);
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
    if (!rc) rc = api->xCreateFunction(api, "zot_rank", NULL, rank_fn, NULL);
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
