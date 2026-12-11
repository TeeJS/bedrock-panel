// keystrokes.m: a tiny in-process Node-API addon for pasting into other apps on macOS. It is
// LucidType's proven Mac paste code (internal/mac/paste/paste.go), so both apps behave the same.
//
// Why native code: Electron can only ask "is Accessibility on?" (isTrustedAccessibilityClient).
// macOS 27.3 turned that permission into "System & App Protection Override", where the user can allow
// just the apps they choose; keystrokes into any other app are silently dropped while the old check
// still says yes. Only AXIsProcessTrustedWithOptions with a target app tells the two apart.
//
// Built by build-mac-helpers.js into app/native/mac/keystrokes.node, loaded by app/macPaste.js. Like
// noactivate.m it declares the few Node-API (version 1) functions it needs instead of using headers.
//
// JS: permission()        -> 'granted' | 'chosen-apps' | 'not-granted'   never prompts
//     canPrompt()         -> bool    may the app ask macOS for it? (not from 27.3: the user adds it)
//     canControl(bundle)  -> bool    may we send keystrokes to this app?
//     frontmost()         -> 'pid\nbundle id\nname' of the app in front ('0\n\n' when unknown)
//     request()           -> undefined   macOS's own permission box (before 27.3)
//     pasteCmdV()         -> bool    presses Cmd+V in the app in front

#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>

typedef struct napi_env__ *napi_env;
typedef struct napi_value__ *napi_value;
typedef struct napi_callback_info__ *napi_callback_info;
typedef int napi_status;   // napi_ok == 0
typedef napi_value (*napi_callback)(napi_env, napi_callback_info);

extern napi_status napi_get_cb_info(napi_env, napi_callback_info, size_t *, napi_value *, napi_value *, void **);
extern napi_status napi_get_value_string_utf8(napi_env, napi_value, char *, size_t, size_t *);
extern napi_status napi_get_boolean(napi_env, bool, napi_value *);
extern napi_status napi_create_string_utf8(napi_env, const char *, size_t, napi_value *);
extern napi_status napi_create_function(napi_env, const char *, size_t, napi_callback, void *, napi_value *);
extern napi_status napi_set_named_property(napi_env, napi_value, const char *, napi_value);

static napi_value str(napi_env env, NSString *s) {
  napi_value v = NULL;
  napi_create_string_utf8(env, s.UTF8String, (size_t)-1, &v);   // (size_t)-1 == NAPI_AUTO_LENGTH
  return v;
}
static napi_value boolean(napi_env env, BOOL b) {
  napi_value v = NULL;
  napi_get_boolean(env, b ? true : false, &v);
  return v;
}

// From macOS 27.3 an app can't ask for this permission or add itself to its list.
static BOOL is273(void) {
  NSOperatingSystemVersion v = { 27, 3, 0 };
  return [NSProcessInfo.processInfo isOperatingSystemAtLeastVersion:v];
}
static BOOL trusted(NSDictionary *opts) { return AXIsProcessTrustedWithOptions((__bridge CFDictionaryRef)opts) ? YES : NO; }
static BOOL trustedQuietly(void) { return trusted(@{ (__bridge NSString *)kAXTrustedCheckOptionPrompt: @NO }); }
// The key's constant isn't in the 27.2 SDK, so it is spelled out. "*" asks about every app at once.
static BOOL trustedFor(NSString *bundle) { return trusted(@{ @"AXTrustedCheckOptionTargetBundleIdentifier": bundle }); }

static NSString *permission(void) {
  if (is273()) {
    if (!trustedQuietly()) return @"not-granted";
    return trustedFor(@"*") ? @"granted" : @"chosen-apps";
  }
  return (trustedQuietly() || CGPreflightPostEventAccess()) ? @"granted" : @"not-granted";
}

static napi_value Permission(napi_env env, napi_callback_info info) { return str(env, permission()); }
static napi_value CanPrompt(napi_env env, napi_callback_info info) { return boolean(env, !is273()); }

static napi_value CanControl(napi_env env, napi_callback_info info) {
  NSString *p = permission();
  if (![p isEqualToString:@"chosen-apps"]) return boolean(env, [p isEqualToString:@"granted"]);
  size_t argc = 1, len = 0;
  napi_value argv[1] = { NULL };
  char buf[512];
  if (napi_get_cb_info(env, info, &argc, argv, NULL, NULL) != 0 || argc < 1) return boolean(env, NO);
  if (napi_get_value_string_utf8(env, argv[0], buf, sizeof buf, &len) != 0 || len == 0) return boolean(env, NO);
  NSString *bundle = [NSString stringWithUTF8String:buf];
  return boolean(env, bundle && trustedFor(bundle));
}

static napi_value Frontmost(napi_env env, napi_callback_info info) {
  NSRunningApplication *app = NSWorkspace.sharedWorkspace.frontmostApplication;
  return str(env, [NSString stringWithFormat:@"%d\n%@\n%@", app ? (int)app.processIdentifier : 0,
                   app.bundleIdentifier ?: @"", app.localizedName ?: @""]);
}

static napi_value Request(napi_env env, napi_callback_info info) {
  if (!is273()) {
    trusted(@{ (__bridge NSString *)kAXTrustedCheckOptionPrompt: @YES });
    CGRequestPostEventAccess();   // also lists the app, switched off, where the first call doesn't
  }
  return NULL;
}

// Command only, set on each event, from a private source and posted at the SESSION tap: at the HID tap
// macOS merges in whatever modifiers the user is still holding from the hotkey (LucidType measured a
// Ctrl+Cmd+C that copied nothing). 0x09 is kVK_ANSI_V.
static napi_value PasteCmdV(napi_env env, napi_callback_info info) {
  CGEventSourceRef src = CGEventSourceCreate(kCGEventSourceStatePrivate);
  CGEventRef down = CGEventCreateKeyboardEvent(src, (CGKeyCode)0x09, true);
  CGEventRef up = CGEventCreateKeyboardEvent(src, (CGKeyCode)0x09, false);
  BOOL ok = down && up;
  if (ok) {
    CGEventSetFlags(down, kCGEventFlagMaskCommand);
    CGEventSetFlags(up, kCGEventFlagMaskCommand);
    CGEventPost(kCGSessionEventTap, down);
    CGEventPost(kCGSessionEventTap, up);
  }
  if (down) CFRelease(down);
  if (up) CFRelease(up);
  if (src) CFRelease(src);
  return boolean(env, ok);
}

__attribute__((visibility("default")))
napi_value napi_register_module_v1(napi_env env, napi_value exports) {
  struct { const char *name; napi_callback fn; } fns[] = {
    { "permission", Permission }, { "canPrompt", CanPrompt }, { "canControl", CanControl },
    { "frontmost", Frontmost }, { "request", Request }, { "pasteCmdV", PasteCmdV },
  };
  for (size_t i = 0; i < sizeof fns / sizeof fns[0]; i++) {
    napi_value fn = NULL;
    if (napi_create_function(env, fns[i].name, (size_t)-1, fns[i].fn, NULL, &fn) == 0)
      napi_set_named_property(env, exports, fns[i].name, fn);
  }
  return exports;
}
