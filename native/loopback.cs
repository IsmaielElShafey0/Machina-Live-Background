// machina-loopback: captures whatever the default speakers play (WASAPI loopback) and streams it
// to stdout as mono float32 packets: [uint32 sampleRate][uint32 frameCount][frameCount x float32].
// Survives device switches and silence. Build: build-native.cmd (uses the .NET Framework compiler
// that ships with Windows, C# 5).
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;

namespace Machina
{
    [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
    class MMDeviceEnumeratorComObject { }

    [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IMMDeviceEnumerator
    {
        int EnumAudioEndpoints(int dataFlow, int stateMask, out IntPtr devices);
        int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice endpoint);
    }

    [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IMMDevice
    {
        int Activate(ref Guid iid, int clsCtx, IntPtr activationParams, [MarshalAs(UnmanagedType.IUnknown)] out object iface);
        int OpenPropertyStore(int access, out IntPtr props);
        int GetId([MarshalAs(UnmanagedType.LPWStr)] out string id);
        int GetState(out int state);
    }

    [ComImport, Guid("1CB9AD4C-DBFA-4c32-B178-C2F568A703B2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioClient
    {
        int Initialize(int shareMode, int streamFlags, long bufferDuration, long periodicity, IntPtr format, IntPtr sessionGuid);
        int GetBufferSize(out uint size);
        int GetStreamLatency(out long latency);
        int GetCurrentPadding(out uint padding);
        int IsFormatSupported(int shareMode, IntPtr format, out IntPtr closest);
        int GetMixFormat(out IntPtr format);
        int GetDevicePeriod(out long defaultPeriod, out long minPeriod);
        int Start();
        int Stop();
        int Reset();
        int SetEventHandle(IntPtr handle);
        int GetService(ref Guid iid, [MarshalAs(UnmanagedType.IUnknown)] out object service);
    }

    [ComImport, Guid("C8ADBD64-E71E-48a0-A4DE-185C395CD317"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioCaptureClient
    {
        int GetBuffer(out IntPtr data, out uint frames, out uint flags, out long devicePosition, out long qpcPosition);
        int ReleaseBuffer(uint frames);
        int GetNextPacketSize(out uint frames);
    }

    static class Program
    {
        const int eRender = 0;
        const int eConsole = 0;
        const int CLSCTX_ALL = 23;
        const int AUDCLNT_SHAREMODE_SHARED = 0;
        const int AUDCLNT_STREAMFLAGS_LOOPBACK = 0x00020000;
        const uint AUDCLNT_BUFFERFLAGS_SILENT = 0x2;
        const ushort WAVE_FORMAT_PCM = 1;
        const ushort WAVE_FORMAT_IEEE_FLOAT = 3;
        const ushort WAVE_FORMAT_EXTENSIBLE = 0xFFFE;

        static readonly Stream Out = Console.OpenStandardOutput();
        static volatile bool running = true;
        static string lastProblem; // the last capture failure that was logged, until a capture works again

        static void Log(string msg)
        {
            Console.Error.WriteLine("[loopback] " + msg);
            Console.Error.Flush();
        }

        static int Main(string[] args)
        {
            // Exit when the parent closes our stdin (app quit or crash).
            var watcher = new Thread(delegate ()
            {
                try { Console.OpenStandardInput().Read(new byte[1], 0, 1); } catch { }
                running = false;
            });
            watcher.IsBackground = true;
            watcher.Start();

            while (running)
            {
                try
                {
                    // Returns when the default output changed: capture the new one straight away.
                    Capture();
                }
                catch (Exception e)
                {
                    // No output device, or one unplugged in the middle of a read: try again at a calm
                    // pace, and say why only once (a PC without speakers would repeat it for ever).
                    if (e.Message != lastProblem) Log("capture stopped: " + e.Message);
                    lastProblem = e.Message;
                    if (running) Thread.Sleep(1500);
                }
            }
            return 0;
        }

        static void Capture()
        {
            var enumerator = (IMMDeviceEnumerator)new MMDeviceEnumeratorComObject();
            IMMDevice device;
            Check(enumerator.GetDefaultAudioEndpoint(eRender, eConsole, out device), "GetDefaultAudioEndpoint");
            string deviceId;
            device.GetId(out deviceId);

            Guid iidAudioClient = typeof(IAudioClient).GUID;
            object o;
            Check(device.Activate(ref iidAudioClient, CLSCTX_ALL, IntPtr.Zero, out o), "Activate");
            var client = (IAudioClient)o;

            IntPtr fmt;
            Check(client.GetMixFormat(out fmt), "GetMixFormat");
            ushort tag = (ushort)Marshal.ReadInt16(fmt, 0);
            int channels = Marshal.ReadInt16(fmt, 2);
            int rate = Marshal.ReadInt32(fmt, 4);
            int bits = Marshal.ReadInt16(fmt, 14);
            bool isFloat = tag == WAVE_FORMAT_IEEE_FLOAT;
            if (tag == WAVE_FORMAT_EXTENSIBLE)
            {
                // SubFormat GUID starts at byte 24; its first 2 bytes carry the base format tag.
                ushort sub = (ushort)Marshal.ReadInt16(fmt, 24);
                isFloat = sub == WAVE_FORMAT_IEEE_FLOAT;
                if (!isFloat && sub != WAVE_FORMAT_PCM) throw new Exception("unsupported subformat " + sub);
            }

            Check(client.Initialize(AUDCLNT_SHAREMODE_SHARED, AUDCLNT_STREAMFLAGS_LOOPBACK, 2000000, 0, fmt, IntPtr.Zero), "Initialize");
            Guid iidCapture = typeof(IAudioCaptureClient).GUID;
            Check(client.GetService(ref iidCapture, out o), "GetService");
            var capture = (IAudioCaptureClient)o;
            Check(client.Start(), "Start");
            Log(string.Format("capturing {0} Hz, {1} ch, {2}-bit {3}", rate, channels, bits, isFloat ? "float" : "pcm"));
            lastProblem = null;

            var mono = new float[0];
            var bytes = new byte[0];
            var lastCheck = DateTime.UtcNow;
            try
            {
                while (running)
                {
                    Thread.Sleep(8);
                    uint packet;
                    Check(capture.GetNextPacketSize(out packet), "GetNextPacketSize");
                    while (packet > 0)
                    {
                        IntPtr data;
                        uint frames, flags;
                        long devPos, qpc;
                        Check(capture.GetBuffer(out data, out frames, out flags, out devPos, out qpc), "GetBuffer");
                        int n = (int)frames;
                        if (mono.Length < n) mono = new float[n];
                        if ((flags & AUDCLNT_BUFFERFLAGS_SILENT) != 0 || data == IntPtr.Zero)
                        {
                            Array.Clear(mono, 0, n);
                        }
                        else
                        {
                            Downmix(data, n, channels, bits, isFloat, mono);
                        }
                        capture.ReleaseBuffer(frames);
                        Write(rate, mono, n, ref bytes);
                        Check(capture.GetNextPacketSize(out packet), "GetNextPacketSize");
                    }

                    // Follow the user when they switch outputs (headset ↔ speakers).
                    if ((DateTime.UtcNow - lastCheck).TotalSeconds > 0.5)
                    {
                        lastCheck = DateTime.UtcNow;
                        IMMDevice current;
                        if (enumerator.GetDefaultAudioEndpoint(eRender, eConsole, out current) == 0)
                        {
                            string id;
                            current.GetId(out id);
                            Marshal.ReleaseComObject(current);
                            if (id != deviceId)
                            {
                                Log("default output changed");
                                break;
                            }
                        }
                    }
                }
            }
            finally
            {
                client.Stop();
                Marshal.FreeCoTaskMem(fmt);
                Marshal.ReleaseComObject(capture);
                Marshal.ReleaseComObject(client);
                Marshal.ReleaseComObject(device);
                Marshal.ReleaseComObject(enumerator);
            }
        }

        static unsafe void Downmix(IntPtr data, int frames, int channels, int bits, bool isFloat, float[] mono)
        {
            // Normalize like a stereo fold-down so 7.1 headsets don't read four times quieter.
            float scale = 1f / Math.Min(channels, 2);
            if (isFloat && bits == 32)
            {
                float* p = (float*)data;
                for (int i = 0; i < frames; i++)
                {
                    float s = 0;
                    for (int c = 0; c < channels; c++) s += p[i * channels + c];
                    mono[i] = s * scale;
                }
            }
            else if (!isFloat && bits == 16)
            {
                short* p = (short*)data;
                for (int i = 0; i < frames; i++)
                {
                    float s = 0;
                    for (int c = 0; c < channels; c++) s += p[i * channels + c] / 32768f;
                    mono[i] = s * scale;
                }
            }
            else if (!isFloat && (bits == 24 || bits == 32))
            {
                // 24-bit audio arrives in 32-bit containers in shared mode; read the top bits.
                int bytesPer = bits / 8;
                byte* p = (byte*)data;
                for (int i = 0; i < frames; i++)
                {
                    float s = 0;
                    for (int c = 0; c < channels; c++)
                    {
                        byte* q = p + (i * channels + c) * bytesPer;
                        int v = bytesPer == 4 ? *(int*)q : (q[0] << 8 | q[1] << 16 | q[2] << 24);
                        s += v / 2147483648f;
                    }
                    mono[i] = s * scale;
                }
            }
            else
            {
                Array.Clear(mono, 0, frames);
            }
        }

        static void Write(int rate, float[] mono, int n, ref byte[] bytes)
        {
            int size = 8 + n * 4;
            if (bytes.Length < size) bytes = new byte[size];
            BitConverter.GetBytes(rate).CopyTo(bytes, 0);
            BitConverter.GetBytes(n).CopyTo(bytes, 4);
            Buffer.BlockCopy(mono, 0, bytes, 8, n * 4);
            Out.Write(bytes, 0, size);
            Out.Flush();
        }

        static void Check(int hr, string what)
        {
            if (hr != 0) throw new Exception(what + " failed: 0x" + hr.ToString("X8"));
        }
    }
}
