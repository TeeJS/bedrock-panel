// noactivate.m: a tiny in-process Node-API addon for the hands-free recording bar on macOS.
//
// Why it exists: the recording bar must never take the user's app out of the front, or the paste
// lands in Bedrock Panel instead of where the user was typing. Electron's focusable:false stops the
// window from becoming key, but a click on it still ACTIVATES the app (measured: TextEdit lost the
// front on the first click, room #873). AppKit's private -[NSWindow _setPreventsActivation:] is what
// stops that; it is the same call LucidType's standalone Mac bar has used since v0.3.0. It has to be
// made inside this process (a helper process can't reach our windows), hence an addon rather than a
// Swift helper.
//
// Built by build-mac-helpers.js with xcrun clang into app/native/mac/noactivate.node. The handful of
// Node-API functions used are declared below instead of including node_api.h: Node-API is a stable C
// ABI (all five are Node-API version 1), and this keeps the build to the Xcode Command Line Tools with
// no header download. `napi_register_module_v1` is the entry point Node and Electron look up.
//
// JS: require('noactivate.node').preventActivation(win.getNativeWindowHandle()) returns
//   'ok'         the window will no longer activate the app when clicked
//   'no-window'  the handle didn't lead to an NSWindow
//   'no-method'  this macOS doesn't have the private method (the bar still works; clicks activate)
// app/macNoActivate.js turns that into the boolean the rest of the app uses.

#import <AppKit/AppKit.h>
#import <objc/message.h>

typedef struct napi_env__ *napi_env;
typedef struct napi_value__ *napi_value;
typedef struct napi_callback_info__ *napi_callback_info;
typedef int napi_status;   // napi_ok == 0
typedef napi_value (*napi_callback)(napi_env, napi_callback_info);

extern napi_status napi_get_cb_info(napi_env, napi_callback_info, size_t *, napi_value *, napi_value *, void **);
extern napi_status napi_get_buffer_info(napi_env, napi_value, void **, size_t *);
extern napi_status napi_create_string_utf8(napi_env, const char *, size_t, napi_value *);
extern napi_status napi_create_function(napi_env, const char *, size_t, napi_callback, void *, napi_value *);
extern napi_status napi_set_named_property(napi_env, napi_value, const char *, napi_value);

static napi_value result(napi_env env, const char *s) {
  napi_value v = NULL;
  napi_create_string_utf8(env, s, (size_t)-1, &v);   // (size_t)-1 == NAPI_AUTO_LENGTH
  return v;
}

// preventActivation(handle: Buffer) -> 'ok' | 'no-window' | 'no-method'. The Buffer is what Electron's
// getNativeWindowHandle() returns on macOS: the window's content NSView*, stored as raw pointer bytes.
// Electron runs main-process JS on the AppKit main thread, so touching the window here is safe.
static napi_value PreventActivation(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1] = { NULL };
  if (napi_get_cb_info(env, info, &argc, argv, NULL, NULL) != 0 || argc < 1) return result(env, "no-window");
  void *data = NULL;
  size_t len = 0;
  if (napi_get_buffer_info(env, argv[0], &data, &len) != 0 || !data || len < sizeof(void *)) return result(env, "no-window");
  NSView *view = (__bridge NSView *)(*(void **)data);
  NSWindow *win = [view isKindOfClass:[NSView class]] ? [view window] : nil;
  if (!win) return result(env, "no-window");
  // Private API: check it exists first, so a future macOS that drops it degrades instead of crashing.
  SEL sel = NSSelectorFromString(@"_setPreventsActivation:");
  if (![win respondsToSelector:sel]) return result(env, "no-method");
  ((void (*)(id, SEL, BOOL))objc_msgSend)(win, sel, YES);
  return result(env, "ok");
}

__attribute__((visibility("default")))
napi_value napi_register_module_v1(napi_env env, napi_value exports) {
  napi_value fn = NULL;
  if (napi_create_function(env, "preventActivation", (size_t)-1, PreventActivation, NULL, &fn) == 0)
    napi_set_named_property(env, exports, "preventActivation", fn);
  return exports;
}
