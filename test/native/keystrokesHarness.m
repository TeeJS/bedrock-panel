// TEST-ONLY. Compiles the REAL native/mac/keystrokes.m into a Node-API add-on whose operating-system calls
// on the key path are redirected to in-memory recorders, so test/keystrokesNative.test.js can drive the
// actual keyCombo / pasteCmdV code without posting an event, reading the real keyboard layout, or asking
// macOS about any permission. Never shipped: built only by test/native/build-keystrokes-harness.js into
// test/native/out/ (git-ignored).
//
// INTERCEPTION INVENTORY (macro-renamed before the system headers, so the headers declare kh_* with the
// real signatures and keystrokes.m's calls land here):
//   recorded:  CGEventSourceCreate, CGEventCreateKeyboardEvent, CGEventSetFlags, CGEventPost,
//              TISCopyCurrentASCIICapableKeyboardInputSource, TISGetInputSourceProperty, CFDataGetBytePtr,
//              UCKeyTranslate, LMGetKbdType, CFRelease (fake objects recorded; anything else is passed to
//              the real CFRelease)
//   tripwires (print and abort(): any hit ends the run with a failure): AXIsProcessTrustedWithOptions,
//              CGPreflightPostEventAccess, CGRequestPostEventAccess
// EXPORTS: only keyCombo, pasteCmdV and the controls __configure / __reset / __log. The production
// module's register function is made static and unused, so permission, canPrompt, canControl, frontmost
// and request are not exported and (unreferenced at -O2) not even emitted. The test checks the export
// list and, with nm, that no real event/TCC/workspace/layout symbol is imported. No constructors, no
// module-init effects: registering only creates functions.

#define CGEventSourceCreate kh_CGEventSourceCreate
#define CGEventCreateKeyboardEvent kh_CGEventCreateKeyboardEvent
#define CGEventSetFlags kh_CGEventSetFlags
#define CGEventPost kh_CGEventPost
#define CFRelease kh_CFRelease
#define TISCopyCurrentASCIICapableKeyboardInputSource kh_TISCopyCurrentASCIICapableKeyboardInputSource
#define TISGetInputSourceProperty kh_TISGetInputSourceProperty
#define CFDataGetBytePtr kh_CFDataGetBytePtr
#define UCKeyTranslate kh_UCKeyTranslate
#define LMGetKbdType kh_LMGetKbdType
#define AXIsProcessTrustedWithOptions kh_AXIsProcessTrustedWithOptions
#define CGPreflightPostEventAccess kh_CGPreflightPostEventAccess
#define CGRequestPostEventAccess kh_CGRequestPostEventAccess
// The production register function: static and unused here, so nothing it references is exported.
#define napi_register_module_v1 __attribute__((unused)) static keystrokes_production_register

#include "../../native/mac/keystrokes.m"

#undef napi_register_module_v1
#undef CFRelease
#undef CFDataGetBytePtr
extern void CFRelease(CFTypeRef cf);
extern const UInt8 *CFDataGetBytePtr(CFDataRef theData);
extern napi_status napi_throw_error(napi_env, const char *, const char *);

static void kh_tripwire(const char *what);

// ---- fake objects: addresses inside this pool are ours; nothing else is ----
enum { KH_SOURCE = 1, KH_EVENT, KH_TIS, KH_DATA };
typedef struct { int kind, id, released; } kh_obj;
static kh_obj pool[256];
static int poolUsed = 0;
static void *kh_new(int kind) {
  if (poolUsed >= 256) return NULL;
  kh_obj *o = &pool[poolUsed]; o->kind = kind; o->id = poolUsed; o->released = 0; poolUsed++;
  return o;
}
static kh_obj *kh_ours(const void *p) {
  return (p >= (const void *)pool && p < (const void *)(pool + 256)) ? (kh_obj *)p : NULL;
}

// ---- configuration (set by __configure) ----
static int failSource = 0, failDown = 0, failUp = 0, noLayout = 0, noLayoutData = 0;
static const char *layoutName = "us";
static NSMutableArray *calls;   // the log, in call order

// An object's id for the log, or null (one ObjC type, so the conditional needs no cross-class casts).
static id kid(const void *p) { kh_obj *o = kh_ours(p); return o ? (id)@(o->id) : (id)[NSNull null]; }
static void rec(NSDictionary *d) { if (!calls) calls = [NSMutableArray array]; [calls addObject:d]; }

// Deterministic layouts: virtual key code -> the character it types unshifted. Only what the tests need.
typedef struct { UInt16 code; UniChar ch; } kh_key;
static const kh_key US[] = {
  { kVK_ANSI_A, 'a' }, { kVK_ANSI_S, 's' }, { kVK_ANSI_D, 'd' }, { kVK_ANSI_Q, 'q' }, { kVK_ANSI_W, 'w' },
  { kVK_ANSI_Z, 'z' }, { kVK_ANSI_C, 'c' }, { kVK_ANSI_V, 'v' }, { kVK_ANSI_T, 't' }, { kVK_ANSI_1, '1' },
  { kVK_ANSI_Equal, '=' }, { kVK_ANSI_Minus, '-' }, { kVK_ANSI_Slash, '/' },
};
static const kh_key AZERTY[] = {
  { kVK_ANSI_Q, 'a' }, { kVK_ANSI_A, 'q' }, { kVK_ANSI_W, 'z' }, { kVK_ANSI_Z, 'w' }, { kVK_ANSI_S, 's' },
  { kVK_ANSI_D, 'd' }, { kVK_ANSI_C, 'c' }, { kVK_ANSI_V, 'v' }, { kVK_ANSI_T, 't' }, { kVK_ANSI_Equal, '=' },
};

CGEventSourceRef kh_CGEventSourceCreate(CGEventSourceStateID state) {
  void *o = failSource ? NULL : kh_new(KH_SOURCE);
  rec(@{ @"call": @"CGEventSourceCreate", @"state": @(state), @"id": kid(o) });
  return (CGEventSourceRef)o;
}
CGEventRef kh_CGEventCreateKeyboardEvent(CGEventSourceRef source, CGKeyCode key, bool down) {
  kh_obj *s = kh_ours(source);
  void *o = (down ? failDown : failUp) ? NULL : kh_new(KH_EVENT);
  rec(@{ @"call": @"CGEventCreateKeyboardEvent", @"source": kid(s), @"sourceIsFake": @(s != NULL),
         @"key": @(key), @"down": @(down), @"id": kid(o) });
  return (CGEventRef)o;
}
void kh_CGEventSetFlags(CGEventRef event, CGEventFlags flags) {
  kh_obj *e = kh_ours(event);
  rec(@{ @"call": @"CGEventSetFlags", @"id": kid(e), @"flags": @((unsigned long long)flags) });
}
void kh_CGEventPost(CGEventTapLocation tap, CGEventRef event) {
  kh_obj *e = kh_ours(event);
  rec(@{ @"call": @"CGEventPost", @"tap": @(tap), @"id": kid(e) });
}
void kh_CFRelease(CFTypeRef cf) {
  kh_obj *o = kh_ours(cf);
  if (!o) { if (cf) CFRelease(cf); return; }   // a real CoreFoundation object: the real release
  rec(@{ @"call": @"CFRelease", @"id": @(o->id), @"kind": @(o->kind), @"again": @(o->released) });
  o->released++;
}
TISInputSourceRef kh_TISCopyCurrentASCIICapableKeyboardInputSource(void) {
  void *o = noLayout ? NULL : kh_new(KH_TIS);
  rec(@{ @"call": @"TISCopyCurrentASCIICapableKeyboardInputSource", @"id": kid(o) });
  return (TISInputSourceRef)o;
}
void *kh_TISGetInputSourceProperty(TISInputSourceRef src, CFStringRef key) {
  kh_obj *s = kh_ours(src);
  BOOL layoutKey = key == kTISPropertyUnicodeKeyLayoutData;
  void *o = (noLayoutData || !s || !layoutKey) ? NULL : kh_new(KH_DATA);
  rec(@{ @"call": @"TISGetInputSourceProperty", @"source": kid(s), @"layoutKey": @(layoutKey) });
  return o;   // "Get" rule: not owned by the caller, so it must never be released
}
const UInt8 *kh_CFDataGetBytePtr(CFDataRef data) {
  kh_obj *d = kh_ours(data);
  if (!d) return CFDataGetBytePtr(data);
  return (const UInt8 *)d;   // stands in for the layout bytes; kh_UCKeyTranslate checks it is ours
}
UInt8 kh_LMGetKbdType(void) { return 40; }
OSStatus kh_UCKeyTranslate(const UCKeyboardLayout *layout, UInt16 code, UInt16 action, UInt32 mods, UInt32 kbd,
                           OptionBits opts, UInt32 *dead, UniCharCount max, UniCharCount *len, UniChar *chars) {
  if (!kh_ours(layout) || max < 1) { *len = 0; return -1; }
  const kh_key *t = strcmp(layoutName, "azerty") == 0 ? AZERTY : US;
  size_t n = strcmp(layoutName, "azerty") == 0 ? sizeof AZERTY / sizeof AZERTY[0] : sizeof US / sizeof US[0];
  *len = 0;
  for (size_t i = 0; i < n; i++) if (t[i].code == code) { chars[0] = t[i].ch; *len = 1; break; }
  return noErr;
}
Boolean kh_AXIsProcessTrustedWithOptions(CFDictionaryRef o) { kh_tripwire("AXIsProcessTrustedWithOptions"); return false; }
bool kh_CGPreflightPostEventAccess(void) { kh_tripwire("CGPreflightPostEventAccess"); return false; }
bool kh_CGRequestPostEventAccess(void) { kh_tripwire("CGRequestPostEventAccess"); return false; }

// A tripwire is a call the key path must never make. It ends the whole process at once (non-zero
// exit), so the test run fails even if no assertion looks at the log.
static void kh_tripwire(const char *what) {
  fprintf(stderr, "keystrokes harness TRIPWIRE: %s was called\n", what);
  abort();
}

// ---- controls ----
static napi_value Reset(napi_env env, napi_callback_info info) {
  calls = [NSMutableArray array]; poolUsed = 0; memset(pool, 0, sizeof pool);
  return NULL;
}
// "layout=us|azerty;failSource=1;failDown=1;failUp=1;noLayout=1;noLayoutData=1" (anything unset = off/us)
static napi_value Configure(napi_env env, napi_callback_info info) {
  size_t argc = 1, len = 0; napi_value argv[1] = { NULL }; char buf[256] = { 0 };
  if (napi_get_cb_info(env, info, &argc, argv, NULL, NULL) != 0 || argc < 1 ||
      napi_get_value_string_utf8(env, argv[0], buf, sizeof buf, &len) != 0) { napi_throw_error(env, NULL, "__configure(string)"); return NULL; }
  failSource = failDown = failUp = noLayout = noLayoutData = 0; layoutName = "us";
  for (NSString *part in [[NSString stringWithUTF8String:buf] componentsSeparatedByString:@";"]) {
    NSArray *kv = [part componentsSeparatedByString:@"="];
    if (kv.count != 2) continue;
    NSString *k = kv[0], *v = kv[1];
    if ([k isEqualToString:@"layout"]) layoutName = [v isEqualToString:@"azerty"] ? "azerty" : "us";
    else if ([k isEqualToString:@"failSource"]) failSource = v.intValue;
    else if ([k isEqualToString:@"failDown"]) failDown = v.intValue;
    else if ([k isEqualToString:@"failUp"]) failUp = v.intValue;
    else if ([k isEqualToString:@"noLayout"]) noLayout = v.intValue;
    else if ([k isEqualToString:@"noLayoutData"]) noLayoutData = v.intValue;
    else { napi_throw_error(env, NULL, "unknown __configure key"); return NULL; }
  }
  return NULL;
}
static napi_value Log(napi_env env, napi_callback_info info) {
  NSData *json = [NSJSONSerialization dataWithJSONObject:(calls ?: @[]) options:0 error:NULL];
  NSString *s = json ? [[NSString alloc] initWithData:json encoding:NSUTF8StringEncoding] : @"[]";
  return str(env, s);
}

__attribute__((visibility("default")))
napi_value napi_register_module_v1(napi_env env, napi_value exports) {
  struct { const char *name; napi_callback fn; } fns[] = {
    { "keyCombo", KeyCombo }, { "pasteCmdV", PasteCmdV },
    { "__configure", Configure }, { "__reset", Reset }, { "__log", Log },
  };
  for (size_t i = 0; i < sizeof fns / sizeof fns[0]; i++) {
    napi_value fn = NULL;
    if (napi_create_function(env, fns[i].name, (size_t)-1, fns[i].fn, NULL, &fn) == 0)
      napi_set_named_property(env, exports, fns[i].name, fn);
  }
  return exports;
}
