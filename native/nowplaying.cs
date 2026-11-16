// machina-nowplaying: tells which track the PC is playing, for the wallpaper's HUD. Asks the Windows
// media session (the same source as the volume flyout) every two seconds and prints one line of JSON
// to stdout whenever the answer changes: {"title":"...","artist":"...","playing":true}, or null when
// nothing is playing. It only reads, keeps nothing and talks to nobody but its parent.
//
// The media session is a Windows Runtime API and this is built with the .NET Framework compiler
// that ships with Windows (C# 5, no SDK), so every call goes through reflection.
// Build: build-native.cmd. Needs Windows 10 1809 or later; on anything older it exits with code 2.
using System;
using System.IO;
using System.Reflection;
using System.Text;
using System.Threading;
using System.Threading.Tasks;

namespace Machina
{
    static class NowPlaying
    {
        const string Namespace = "Windows.Media.Control.";
        const int Playing = 4; // GlobalSystemMediaTransportControlsSessionPlaybackStatus.Playing
        const int PollMs = 2000;
        const int MaxText = 300;

        static readonly Stream Out = Console.OpenStandardOutput();
        static volatile bool running = true;
        static MethodInfo asTask;

        static void Log(string msg)
        {
            Console.Error.WriteLine("[nowplaying] " + msg);
            Console.Error.Flush();
        }

        static Type RuntimeType(string name)
        {
            return Type.GetType(Namespace + name + ", Windows.Media.Control, ContentType=WindowsRuntime", true);
        }

        // IAsyncOperation<T> → its result, through the framework's own bridge to Task<T>.
        static object Await(object operation, Type result)
        {
            if (asTask == null)
            {
                Assembly bridge = Assembly.Load("System.Runtime.WindowsRuntime, Version=4.0.0.0, Culture=neutral, PublicKeyToken=b77a5c561934e089");
                foreach (MethodInfo m in bridge.GetType("System.WindowsRuntimeSystemExtensions", true).GetMethods())
                {
                    ParameterInfo[] p = m.GetParameters();
                    if (m.Name == "AsTask" && m.IsGenericMethodDefinition && p.Length == 1 && p[0].ParameterType.Name == "IAsyncOperation`1") asTask = m;
                }
                if (asTask == null) throw new MissingMethodException("AsTask");
            }
            var task = (Task)asTask.MakeGenericMethod(result).Invoke(null, new object[] { operation });
            if (!task.Wait(5000)) throw new TimeoutException("the media session did not answer");
            return task.GetType().GetProperty("Result").GetValue(task, null);
        }

        static string Text(Type type, object target, string property)
        {
            var value = type.GetProperty(property).GetValue(target, null) as string;
            if (value == null) return "";
            value = value.Trim();
            return value.Length > MaxText ? value.Substring(0, MaxText) : value;
        }

        // Plain ASCII JSON, so the pipe's encoding never matters.
        static string Quote(string s)
        {
            var sb = new StringBuilder("\"");
            foreach (char c in s)
            {
                if (c == '"' || c == '\\') sb.Append('\\').Append(c);
                else if (c < 0x20 || c > 0x7e) sb.Append("\\u").Append(((int)c).ToString("x4"));
                else sb.Append(c);
            }
            return sb.Append('"').ToString();
        }

        static string Read(Type managerType, object manager, Type sessionType, Type propsType)
        {
            object session = managerType.GetMethod("GetCurrentSession").Invoke(manager, null);
            if (session == null) return "null";
            object props = Await(sessionType.GetMethod("TryGetMediaPropertiesAsync").Invoke(session, null), propsType);
            if (props == null) return "null";
            string title = Text(propsType, props, "Title");
            if (title.Length == 0) return "null";
            object info = sessionType.GetMethod("GetPlaybackInfo").Invoke(session, null);
            object status = info == null ? null : info.GetType().GetProperty("PlaybackStatus").GetValue(info, null);
            bool playing = status != null && Convert.ToInt32(status) == Playing;
            return "{\"title\":" + Quote(title) + ",\"artist\":" + Quote(Text(propsType, props, "Artist")) + ",\"playing\":" + (playing ? "true" : "false") + "}";
        }

        static int Main(string[] args)
        {
            // Exit when the parent closes our stdin (app quit or crash).
            var watcher = new Thread(delegate ()
            {
                try { Console.OpenStandardInput().Read(new byte[1], 0, 1); } catch { }
                running = false;
                Environment.Exit(0);
            });
            watcher.IsBackground = true;
            watcher.Start();

            Type managerType, sessionType, propsType;
            object manager;
            try
            {
                managerType = RuntimeType("GlobalSystemMediaTransportControlsSessionManager");
                sessionType = RuntimeType("GlobalSystemMediaTransportControlsSession");
                propsType = RuntimeType("GlobalSystemMediaTransportControlsSessionMediaProperties");
                manager = Await(managerType.GetMethod("RequestAsync").Invoke(null, null), managerType);
            }
            catch (Exception e)
            {
                // An older Windows, or one without the media session: nothing to report, ever.
                Log("not available: " + (e.InnerException ?? e).Message);
                return 2;
            }
            Log("watching the media session");

            string last = null;
            string lastProblem = null;
            while (running)
            {
                try
                {
                    string now = Read(managerType, manager, sessionType, propsType);
                    lastProblem = null;
                    if (now != last)
                    {
                        last = now;
                        byte[] line = Encoding.ASCII.GetBytes(now + "\n");
                        Out.Write(line, 0, line.Length);
                        Out.Flush();
                    }
                }
                catch (Exception e)
                {
                    // A player closing in the middle of a question: ask again next time, say why once.
                    string problem = (e.InnerException ?? e).Message;
                    if (problem != lastProblem) Log("could not read the session: " + problem);
                    lastProblem = problem;
                }
                Thread.Sleep(PollMs);
            }
            return 0;
        }
    }
}
