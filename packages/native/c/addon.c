#define NAPI_VERSION 1
#include <errno.h>
#include <node_api.h>
#include <stdlib.h>
#include <string.h>
#include <sys/clonefile.h>

typedef struct {
    char *source;
    char *target;
    int error;
    napi_deferred deferred;
    napi_async_work work;
} clone_job;

static bool fail(napi_env env, napi_status (*throw_new)(napi_env, const char *, const char *), const char *message) {
    (void)throw_new(env, NULL, message);
    return false;
}

static bool succeeded(napi_env env, napi_status status) {
    if (status == napi_ok) return true;
    const napi_extended_error_info *info;
    bool known = napi_get_last_error_info(env, &info) == napi_ok && info->error_message;
    return fail(env, napi_throw_error, known ? info->error_message : "A Node-API call failed");
}

static void free_job(napi_env env, clone_job *job) {
    if (job->work) (void)succeeded(env, napi_delete_async_work(env, job->work));
    free(job->source);
    free(job->target);
    free(job);
}

static bool read_path(napi_env env, napi_value value, char **path) {
    size_t length;
    napi_status status = napi_get_value_string_utf8(env, value, NULL, 0, &length);
    if (status == napi_string_expected)
        return fail(env, napi_throw_type_error, "cloneFile takes two paths as strings");
    if (!succeeded(env, status)) return false;
    *path = malloc(length + 1);
    if (!*path) return fail(env, napi_throw_error, "Out of memory");
    return succeeded(env, napi_get_value_string_utf8(env, value, *path, length + 1, NULL));
}

static void execute(napi_env env, void *data) {
    (void)env;
    clone_job *job = data;
    job->error = clonefile(job->source, job->target, CLONE_NOOWNERCOPY) ? errno : 0;
}

static bool settle(napi_env env, const clone_job *job) {
    napi_value result, message, number;
    if (!job->error)
        return succeeded(env, napi_get_undefined(env, &result)) &&
               succeeded(env, napi_resolve_deferred(env, job->deferred, result));
    char text[128];
    (void)strerror_r(job->error, text, sizeof text);
    return succeeded(env, napi_create_string_utf8(env, text, NAPI_AUTO_LENGTH, &message)) &&
           succeeded(env, napi_create_error(env, NULL, message, &result)) &&
           succeeded(env, napi_create_int32(env, job->error, &number)) &&
           succeeded(env, napi_set_named_property(env, result, "errno", number)) &&
           succeeded(env, napi_reject_deferred(env, job->deferred, result));
}

static void complete(napi_env env, napi_status status, void *data) {
    (void)status;
    (void)settle(env, data);
    free_job(env, data);
}

static napi_value clone_file(napi_env env, napi_callback_info info) {
    size_t count = 2;
    napi_value args[2], name, promise;
    if (!succeeded(env, napi_get_cb_info(env, info, &count, args, NULL, NULL))) return NULL;
    clone_job *job = calloc(1, sizeof *job);
    if (!job) {
        (void)fail(env, napi_throw_error, "Out of memory");
        return NULL;
    }
    if (read_path(env, args[0], &job->source) && read_path(env, args[1], &job->target) &&
        succeeded(env, napi_create_string_utf8(env, "cloneFile", NAPI_AUTO_LENGTH, &name)) &&
        succeeded(env, napi_create_async_work(env, NULL, name, execute, complete, job, &job->work)) &&
        succeeded(env, napi_create_promise(env, &job->deferred, &promise)) &&
        succeeded(env, napi_queue_async_work(env, job->work)))
        return promise;
    free_job(env, job);
    return NULL;
}

NAPI_MODULE_INIT() {
    napi_value function;
    if (succeeded(env, napi_create_function(env, "cloneFile", NAPI_AUTO_LENGTH, clone_file, NULL, &function)) &&
        succeeded(env, napi_set_named_property(env, exports, "cloneFile", function)))
        return exports;
    return NULL;
}
