// call-audio-tap.exe — records the call app's audio when it plays through a device that is NOT the
// Windows default output. [MIT]
//
// The meeting recorder's system-audio channel is a loopback of the default output device only. When
// Teams/Zoom plays through another device (a headset, a second speaker) that channel is silent and the
// other people are missing from the recording. This helper runs for the length of one recording:
//   - "base" = the default output device when it starts, i.e. the one the recorder already captures;
//   - once a second it looks for output devices where an allowlisted app has an ACTIVE audio session;
//   - every such device other than base is loopback-captured and its audio written to stdout.
// When the call is on the default device (the normal case) nothing is captured here at all.
//
// Device loopback on purpose, NOT Windows' per-process loopback: that is reported to return silence for
// Teams desktop meetings (microsoft/Windows-classic-samples issue 414).
//
// stdout: binary frames [uint32 source id][uint32 byte count][16 kHz mono int16 PCM], little-endian.
// stderr: one UTF-8 JSON line per change:
//   {"base":"Speakers","call":["Headset"],"onBase":false,"tapped":["Headset"],"failed":[]}
// Exits when stdin closes (parent gone) or stdout breaks.
// Args: exe names, comma/space/semicolon separated.
//
// Build: csc (see build-smtc.js). Raw COM interop: the vtable ORDER of each interface is load-bearing.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

class CallAudioTap {
    const int eRender = 0, eConsole = 0;
    const int DEVICE_STATE_ACTIVE = 1, CLSCTX_ALL = 0x17, SessionActive = 1, STGM_READ = 0;
    const int RATE = 16000;
    const uint LOOPBACK = 0x00020000, AUTOCONVERTPCM = 0x80000000, SRC_DEFAULT_QUALITY = 0x08000000;
    const uint BUFFERFLAGS_SILENT = 2;
    const int RELEASE_AFTER_POLLS = 5;   // keep a device this many polls after the app's session goes idle

    [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
    class MMDeviceEnumerator { }

    [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IMMDeviceEnumerator {
        void EnumAudioEndpoints(int flow, int stateMask, out IMMDeviceCollection devices);
        void GetDefaultAudioEndpoint(int flow, int role, out IMMDevice device);
    }
    [ComImport, Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IMMDeviceCollection {
        void GetCount(out int count);
        void Item(int index, out IMMDevice device);
    }
    [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IMMDevice {
        void Activate(ref Guid iid, int clsCtx, IntPtr activationParams, [MarshalAs(UnmanagedType.IUnknown)] out object iface);
        void OpenPropertyStore(int access, out IPropertyStore store);
        void GetId([MarshalAs(UnmanagedType.LPWStr)] out string id);
    }
    [ComImport, Guid("886d8eeb-8cf2-4446-8d02-cdba1dbdcf99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IPropertyStore {
        void GetCount(out int count);
        void GetAt(int index, out PropertyKey key);
        void GetValue(ref PropertyKey key, out PropVariant value);
    }
    [StructLayout(LayoutKind.Sequential)]
    struct PropertyKey { public Guid fmtid; public int pid; }
    [StructLayout(LayoutKind.Sequential)]
    struct PropVariant { public ushort vt; public ushort r1, r2, r3; public IntPtr p; public IntPtr p2; }
    [DllImport("ole32.dll")]
    static extern int PropVariantClear(ref PropVariant v);

    [ComImport, Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioSessionManager2 {
        void GetAudioSessionControl();
        void GetSimpleAudioVolume();
        void GetSessionEnumerator(out IAudioSessionEnumerator enumerator);
    }
    [ComImport, Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioSessionEnumerator {
        void GetCount(out int count);
        void GetSession(int index, [MarshalAs(UnmanagedType.IUnknown)] out object session);
    }
    [ComImport, Guid("bfb7ff88-7239-4fc9-8fa2-07c950be9c6d"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioSessionControl2 {
        void GetState(out int state);                   // 1
        void GetDisplayName();                          // 2
        void SetDisplayName();                          // 3
        void GetIconPath();                             // 4
        void SetIconPath();                             // 5
        void GetGroupingParam();                        // 6
        void SetGroupingParam();                        // 7
        void RegisterAudioSessionNotification();        // 8
        void UnregisterAudioSessionNotification();      // 9
        void GetSessionIdentifier();                    // 10
        void GetSessionInstanceIdentifier();            // 11
        void GetProcessId(out int pid);                 // 12
    }
    [ComImport, Guid("1CB9AD4C-DBFA-4c32-B178-C2F568A703B2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioClient {
        void Initialize(int shareMode, uint flags, long bufferDuration, long period, ref WaveFormat format, IntPtr session);
        void GetBufferSize();
        void GetStreamLatency();
        void GetCurrentPadding();
        void IsFormatSupported();
        void GetMixFormat();
        void GetDevicePeriod();
        void Start();
        void Stop();
        void Reset();
        void SetEventHandle();
        void GetService(ref Guid iid, [MarshalAs(UnmanagedType.IUnknown)] out object service);
    }
    [ComImport, Guid("C8ADBD64-E71E-48a0-A4DE-185C395CD317"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioCaptureClient {
        void GetBuffer(out IntPtr data, out uint frames, out uint flags, IntPtr devicePosition, IntPtr qpcPosition);
        void ReleaseBuffer(uint frames);
        void GetNextPacketSize(out uint frames);
    }
    [StructLayout(LayoutKind.Sequential, Pack = 2)]
    struct WaveFormat { public ushort tag, channels; public uint rate, bytesPerSec; public ushort blockAlign, bits, extra; }

    static Guid IID_Manager = new Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F");
    static Guid IID_Client = new Guid("1CB9AD4C-DBFA-4c32-B178-C2F568A703B2");
    static Guid IID_Capture = new Guid("C8ADBD64-E71E-48a0-A4DE-185C395CD317");

    // One loopback capture of one output device.
    class Tap {
        static uint nextId = 1;
        public readonly uint Id = nextId++;
        public int Idle;                  // polls since the call app last had an active session here
        IAudioClient client; IAudioCaptureClient capture;

        public Tap(IMMDevice dev) {
            object o;
            dev.Activate(ref IID_Client, CLSCTX_ALL, IntPtr.Zero, out o);
            client = (IAudioClient)o;
            try {
                var f = new WaveFormat { tag = 1, channels = 1, rate = RATE, bytesPerSec = RATE * 2, blockAlign = 2, bits = 16, extra = 0 };
                client.Initialize(0, LOOPBACK | AUTOCONVERTPCM | SRC_DEFAULT_QUALITY, 10000000L, 0, ref f, IntPtr.Zero);
                client.GetService(ref IID_Capture, out o);
                capture = (IAudioCaptureClient)o;
                client.Start();
            } catch { Close(); throw; }
        }

        // Writes everything captured since the last call. A COM failure (device unplugged) throws.
        public void Drain(Stream output) {
            while (true) {
                uint frames; capture.GetNextPacketSize(out frames);
                if (frames == 0) return;
                IntPtr data; uint flags;
                capture.GetBuffer(out data, out frames, out flags, IntPtr.Zero, IntPtr.Zero);
                var frame = new byte[8 + frames * 2];
                if (frames > 0 && (flags & BUFFERFLAGS_SILENT) == 0) Marshal.Copy(data, frame, 8, (int)frames * 2);
                capture.ReleaseBuffer(frames);
                if (frames == 0) return;
                BitConverter.GetBytes(Id).CopyTo(frame, 0);
                BitConverter.GetBytes(frames * 2).CopyTo(frame, 4);
                try { output.Write(frame, 0, frame.Length); output.Flush(); }
                catch (IOException) { Environment.Exit(0); }   // parent pipe gone
            }
        }

        public void Close() {
            if (client != null) { try { client.Stop(); } catch { } }
            if (capture != null) { Marshal.ReleaseComObject(capture); capture = null; }
            if (client != null) { Marshal.ReleaseComObject(client); client = null; }
        }
    }

    static void Release(object o) { if (o != null) Marshal.ReleaseComObject(o); }

    static string FriendlyName(IMMDevice dev) {
        IPropertyStore store = null;
        var v = new PropVariant();
        try {
            dev.OpenPropertyStore(STGM_READ, out store);
            var key = new PropertyKey { fmtid = new Guid("a45c254e-df1c-4efd-8020-67d146a850e0"), pid = 14 };   // PKEY_Device_FriendlyName
            store.GetValue(ref key, out v);
            return v.vt == 31 ? Marshal.PtrToStringUni(v.p) : "another device";
        } catch { return "another device"; }
        finally { PropVariantClear(ref v); Release(store); }
    }

    static bool HasActiveSession(IMMDevice dev, HashSet<string> allow) {
        object mgr = null; IAudioSessionEnumerator sessions = null;
        try {
            dev.Activate(ref IID_Manager, CLSCTX_ALL, IntPtr.Zero, out mgr);
            ((IAudioSessionManager2)mgr).GetSessionEnumerator(out sessions);
            int n; sessions.GetCount(out n);
            for (int i = 0; i < n; i++) {
                object s = null;
                try {
                    sessions.GetSession(i, out s);
                    var ctl = (IAudioSessionControl2)s;
                    int state; ctl.GetState(out state);
                    if (state != SessionActive) continue;
                    int pid; ctl.GetProcessId(out pid);
                    if (pid <= 0) continue;
                    using (var p = Process.GetProcessById(pid)) if (allow.Contains(p.ProcessName + ".exe")) return true;
                } catch { /* system sounds, exited process */ }
                finally { Release(s); }
            }
        } catch { /* endpoint we can't inspect */ }
        finally { Release(sessions); Release(mgr); }
        return false;
    }

    static string Json(List<string> items) {
        var sb = new StringBuilder("[");
        for (int i = 0; i < items.Count; i++) sb.Append(i > 0 ? "," : "").Append(Json(items[i]));
        return sb.Append("]").ToString();
    }
    static string Json(string s) {
        var sb = new StringBuilder("\"");
        foreach (char c in s ?? "") { if (c == '"' || c == '\\') sb.Append('\\').Append(c); else if (c >= ' ') sb.Append(c); }
        return sb.Append("\"").ToString();
    }

    [MTAThread]
    static int Main(string[] args) {
        var allow = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var a in args) foreach (var part in a.Split(',', ' ', ';')) if (part.Trim().Length > 0) allow.Add(part.Trim());

        var stdin = Console.OpenStandardInput();
        var watch = new Thread(() => {
            try { var b = new byte[16]; while (stdin.Read(b, 0, b.Length) > 0) { } } catch { }
            Environment.Exit(0);
        });
        watch.IsBackground = true; watch.Start();

        var pcm = Console.OpenStandardOutput();
        var status = new StreamWriter(Console.OpenStandardError(), new UTF8Encoding(false)) { AutoFlush = true };
        var devices = (IMMDeviceEnumerator)(new MMDeviceEnumerator());

        string baseId = null, baseName = "";
        IMMDevice def = null;
        try { devices.GetDefaultAudioEndpoint(eRender, eConsole, out def); def.GetId(out baseId); baseName = FriendlyName(def); }
        catch { /* no output device at all */ }
        finally { Release(def); }

        var taps = new Dictionary<string, Tap>();
        string last = null;
        var clock = Stopwatch.StartNew();
        long nextPoll = 0;
        while (true) {
            if (clock.ElapsedMilliseconds >= nextPoll) {
                nextPoll = clock.ElapsedMilliseconds + 1000;
                var call = new List<string>(); var tapped = new List<string>(); var failed = new List<string>();
                bool onBase = false;
                var active = new HashSet<string>();
                IMMDeviceCollection all = null;
                try {
                    devices.EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE, out all);
                    int n; all.GetCount(out n);
                    for (int i = 0; i < n; i++) {
                        IMMDevice dev = null;
                        try {
                            all.Item(i, out dev);
                            if (!HasActiveSession(dev, allow)) continue;
                            string id; dev.GetId(out id);
                            string name = FriendlyName(dev);
                            call.Add(name); active.Add(id);
                            if (id == baseId) { onBase = true; continue; }
                            if (!taps.ContainsKey(id)) {
                                try { taps[id] = new Tap(dev); } catch { failed.Add(name); continue; }
                            }
                            tapped.Add(name);
                        } catch { /* device vanished mid-poll */ }
                        finally { Release(dev); }
                    }
                } catch { /* audio service restarting: try again next poll */ }
                finally { Release(all); }
                foreach (var id in new List<string>(taps.Keys)) {
                    if (active.Contains(id)) taps[id].Idle = 0;
                    else if (++taps[id].Idle >= RELEASE_AFTER_POLLS) { taps[id].Close(); taps.Remove(id); }
                }
                string line = "{\"base\":" + Json(baseName) + ",\"call\":" + Json(call) + ",\"onBase\":" + (onBase ? "true" : "false")
                    + ",\"tapped\":" + Json(tapped) + ",\"failed\":" + Json(failed) + "}";
                if (line != last) { last = line; try { status.WriteLine(line); } catch { return 0; } }
            }
            foreach (var id in new List<string>(taps.Keys)) {
                try { taps[id].Drain(pcm); }
                catch { taps[id].Close(); taps.Remove(id); }   // unplugged or reconfigured: the next poll reopens it
            }
            Thread.Sleep(20);
        }
    }
}
