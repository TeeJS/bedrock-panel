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
//     keyCombo(key, mods) -> 'ok' | 'unknown-key' | 'unknown-modifier' | 'failed'
//                         a macro's key combo, posted exactly like pasteCmdV (private source, session
//                         tap, the modifiers as flags on BOTH events). key: one character (mapped through
//                         the current keyboard layout, as robotjs does) or one of robotjs's macOS key names;
//                         mods: comma-separated control,shift,alt,command. Anything unknown is refused
//                         BEFORE an event is created.

#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>
#import <Carbon/Carbon.h>   // kVK_* key codes and the keyboard layout (TIS / UCKeyTranslate)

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
  // NULL is a valid source for CGEventCreateKeyboardEvent (the default one), so a failed private source
  // must stop here: falling back would mix in the user's held keys, the thing the private source prevents.
  if (!src) return boolean(env, NO);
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

// robotjs's macOS key names (its key_names table and keycode.h), minus the ones it maps to no key on the
// Mac (f21–f24, insert, printscreen, menu, numpad_lock) and the media/light keys, which are system events
// that stay in robotjs. Same names, same kVK codes, so an existing macro means the same thing.
static const struct { const char *name; CGKeyCode code; } NAMED[] = {
  { "backspace", kVK_Delete }, { "delete", kVK_ForwardDelete }, { "enter", kVK_Return }, { "tab", kVK_Tab },
  { "escape", kVK_Escape }, { "up", kVK_UpArrow }, { "down", kVK_DownArrow }, { "right", kVK_RightArrow },
  { "left", kVK_LeftArrow }, { "home", kVK_Home }, { "end", kVK_End }, { "pageup", kVK_PageUp },
  { "pagedown", kVK_PageDown }, { "space", kVK_Space }, { "capslock", kVK_CapsLock },
  { "f1", kVK_F1 }, { "f2", kVK_F2 }, { "f3", kVK_F3 }, { "f4", kVK_F4 }, { "f5", kVK_F5 }, { "f6", kVK_F6 },
  { "f7", kVK_F7 }, { "f8", kVK_F8 }, { "f9", kVK_F9 }, { "f10", kVK_F10 }, { "f11", kVK_F11 }, { "f12", kVK_F12 },
  { "f13", kVK_F13 }, { "f14", kVK_F14 }, { "f15", kVK_F15 }, { "f16", kVK_F16 }, { "f17", kVK_F17 },
  { "f18", kVK_F18 }, { "f19", kVK_F19 }, { "f20", kVK_F20 },
  { "command", kVK_Command }, { "alt", kVK_Option }, { "right_alt", kVK_Option }, { "control", kVK_Control },
  { "left_control", kVK_Control }, { "right_control", kVK_RightControl }, { "shift", kVK_Shift },
  { "right_shift", kVK_RightShift },
  { "numpad_0", kVK_ANSI_Keypad0 }, { "numpad_1", kVK_ANSI_Keypad1 }, { "numpad_2", kVK_ANSI_Keypad2 },
  { "numpad_3", kVK_ANSI_Keypad3 }, { "numpad_4", kVK_ANSI_Keypad4 }, { "numpad_5", kVK_ANSI_Keypad5 },
  { "numpad_6", kVK_ANSI_Keypad6 }, { "numpad_7", kVK_ANSI_Keypad7 }, { "numpad_8", kVK_ANSI_Keypad8 },
  { "numpad_9", kVK_ANSI_Keypad9 }, { "numpad_+", kVK_ANSI_KeypadPlus }, { "numpad_-", kVK_ANSI_KeypadMinus },
  { "numpad_*", kVK_ANSI_KeypadMultiply }, { "numpad_/", kVK_ANSI_KeypadDivide }, { "numpad_.", kVK_ANSI_KeypadDecimal },
};

// One character -> the key that types it unshifted on the CURRENT layout, looked up the way robotjs
// does (keycodes 0–127 through UCKeyTranslate on the current ASCII-capable layout), but fresh each time
// rather than cached forever, so a layout switch is followed. -1 when no key types it.
static int keyForChar(UniChar want) {
  TISInputSourceRef kb = TISCopyCurrentASCIICapableKeyboardInputSource();
  if (!kb) return -1;
  CFDataRef data = (CFDataRef)TISGetInputSourceProperty(kb, kTISPropertyUnicodeKeyLayoutData);
  int found = -1;
  if (data) {
    const UCKeyboardLayout *layout = (const UCKeyboardLayout *)CFDataGetBytePtr(data);
    for (UInt16 code = 0; code < 128 && found < 0; code++) {
      UInt32 dead = 0; UniChar chars[4]; UniCharCount len = 0;
      if (UCKeyTranslate(layout, code, kUCKeyActionDisplay, 0, LMGetKbdType(), kUCKeyTranslateNoDeadKeysBit,
                         &dead, 4, &len, chars) == noErr && len == 1 && chars[0] == want) found = code;
    }
  }
  CFRelease(kb);
  return found;
}

static int keyFor(const char *name) {
  NSString *s = [NSString stringWithUTF8String:name];
  if (s.length == 1) return keyForChar([s characterAtIndex:0]);
  for (size_t i = 0; i < sizeof NAMED / sizeof NAMED[0]; i++) if (strcmp(name, NAMED[i].name) == 0) return NAMED[i].code;
  return -1;
}

static napi_value KeyCombo(napi_env env, napi_callback_info info) {
  size_t argc = 2, len = 0;
  napi_value argv[2] = { NULL, NULL };
  char key[64], mods[128];
  if (napi_get_cb_info(env, info, &argc, argv, NULL, NULL) != 0 || argc < 2) return str(env, @"unknown-key");
  if (napi_get_value_string_utf8(env, argv[0], key, sizeof key, &len) != 0 || len == 0) return str(env, @"unknown-key");
  if (napi_get_value_string_utf8(env, argv[1], mods, sizeof mods, &len) != 0) return str(env, @"unknown-modifier");
  // Everything is resolved before any event exists: an unknown part sends nothing.
  CGEventFlags flags = 0;
  for (NSString *m in [[NSString stringWithUTF8String:mods] componentsSeparatedByString:@","]) {
    if (m.length == 0) continue;
    if ([m isEqualToString:@"command"]) flags |= kCGEventFlagMaskCommand;
    else if ([m isEqualToString:@"control"]) flags |= kCGEventFlagMaskControl;
    else if ([m isEqualToString:@"alt"]) flags |= kCGEventFlagMaskAlternate;
    else if ([m isEqualToString:@"shift"]) flags |= kCGEventFlagMaskShift;
    else return str(env, @"unknown-modifier");
  }
  int code = keyFor(key);
  if (code < 0) return str(env, @"unknown-key");
  CGEventSourceRef src = CGEventSourceCreate(kCGEventSourceStatePrivate);
  if (!src) return str(env, @"failed");   // never fall back to the default source (see PasteCmdV)
  CGEventRef down = CGEventCreateKeyboardEvent(src, (CGKeyCode)code, true);
  CGEventRef up = CGEventCreateKeyboardEvent(src, (CGKeyCode)code, false);
  BOOL ok = down && up;
  if (ok) {
    CGEventSetFlags(down, flags);   // set on both, so held keys are never mixed in and nothing stays "down"
    CGEventSetFlags(up, flags);
    CGEventPost(kCGSessionEventTap, down);
    CGEventPost(kCGSessionEventTap, up);
  }
  if (down) CFRelease(down);
  if (up) CFRelease(up);
  if (src) CFRelease(src);
  return str(env, ok ? @"ok" : @"failed");
}

__attribute__((visibility("default")))
napi_value napi_register_module_v1(napi_env env, napi_value exports) {
  struct { const char *name; napi_callback fn; } fns[] = {
    { "permission", Permission }, { "canPrompt", CanPrompt }, { "canControl", CanControl },
    { "frontmost", Frontmost }, { "request", Request }, { "pasteCmdV", PasteCmdV },
    { "keyCombo", KeyCombo },
  };
  for (size_t i = 0; i < sizeof fns / sizeof fns[0]; i++) {
    napi_value fn = NULL;
    if (napi_create_function(env, fns[i].name, (size_t)-1, fns[i].fn, NULL, &fn) == 0)
      napi_set_named_property(env, exports, fns[i].name, fn);
  }
  return exports;
}
