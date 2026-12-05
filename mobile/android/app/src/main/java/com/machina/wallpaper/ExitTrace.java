package com.machina.wallpaper;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Plain Java (no Android classes, so it runs in a desktop unit test): turns what
 * ApplicationExitInfo hands back into a few readable lines.
 *
 * - subreason(): ApplicationExitInfo.getSubReason() is @hide, but its public toString()
 *   prints "subreason=41 (INPUT DISPATCHING TIMEOUT ANR)" (AOSP android16 ApplicationExitInfo).
 * - gpuHang(): an ANR whose text says the GPU hung (see there).
 * - anr(): the ANR trace text (getTraceInputStream for REASON_ANR): its "Subject:" line, then the
 *   main thread's Java stack, or, when the process was frozen or stopped and could not dump, the
 *   main thread's kernel wait channel from "----- Waiting Channels".
 * - tombstone(): the tombstone protobuf (getTraceInputStream for REASON_CRASH_NATIVE, Android 12+,
 *   system/core debuggerd/proto/tombstone.proto): signal, abort message, cause, crashing thread
 *   and its first frames, and the process's last log lines. A tombstone cut short still gives
 *   what it holds up to the cut.
 */
final class ExitTrace {

    private ExitTrace() {}

    private static final Pattern SUB = Pattern.compile("subreason=(\\d+) \\(([^)]*)\\)");

    /** { code, name } from ApplicationExitInfo.toString(), or { "0", "" }. */
    static String[] subreason(String exitToString) {
        Matcher m = SUB.matcher(exitToString == null ? "" : exitToString);
        return m.find() ? new String[] { m.group(1), m.group(2) } : new String[] { "0", "" };
    }

    // ------------------------------------------------------------------ a GPU that hung

    // Android 14 QPR1 to 16: a GPU hang is only an input dispatching ANR, whose description and
    // Subject end with "... is stuck due to an unsignaled fence (window=..., bufferId=...,
    // frameNumber=...). This potentially indicates a GPU hang." (InputDispatcher). Android 13 and
    // 14.0 said "Buffer processing hung up due to stuck fence. Indicates GPU hang".
    private static final Pattern FENCE = Pattern.compile("unsignaled fence \\(window=([^,)]*)(?:, bufferId=[^,)]*)?(?:, frameNumber=(\\d+))?");
    private static final String[] HUNG = { "unsignaled fence", "indicates a gpu hang", "stuck fence" };

    /**
     * "GPU: stuck fence on <window>, frame <n>" when the text says the GPU hung, else "". Give it
     * the whole description or Subject: the words that matter are at the end.
     */
    static String gpuHang(String text) {
        if (text == null || text.isEmpty()) {
            return "";
        }
        Matcher m = FENCE.matcher(text);
        if (m.find()) {
            String frame = m.group(2);
            return "GPU: stuck fence on " + cut(m.group(1).trim(), 120) + (frame == null ? "" : ", frame " + frame);
        }
        String lower = text.toLowerCase(Locale.ROOT);
        for (String words : HUNG) {
            int at = lower.indexOf(words);
            if (at >= 0) {
                return "GPU: stuck fence (" + cut(sentence(text, at), 140) + ")";
            }
        }
        return "";
    }

    // The sentence around text[at].
    private static String sentence(String text, int at) {
        int from = Math.max(text.lastIndexOf(". ", at), text.lastIndexOf(": ", at));
        from = from < 0 ? 0 : from + 2;
        int to = text.indexOf('.', at);
        return text.substring(from, to < 0 ? text.length() : to).trim();
    }

    /** The whole "Subject:" line of an ANR trace (after "Subject: "), or "". */
    static String subject(String trace) {
        if (trace == null) {
            return "";
        }
        int at = trace.startsWith("Subject: ") ? 0 : trace.indexOf("\nSubject: ");
        if (at < 0) {
            return "";
        }
        int from = trace.indexOf("Subject: ", at) + "Subject: ".length();
        int to = trace.indexOf('\n', from);
        return trace.substring(from, to < 0 ? trace.length() : to);
    }

    // ------------------------------------------------------------------ ANR traces

    // Kernel wait channels of a process that is not running at all: SIGSTOP, the cgroup v2
    // freezer (do_freezer_trap), the v1 freezer (__refrigerator).
    private static final String[] FROZEN = { "do_signal_stop", "do_freezer_trap", "__refrigerator", "freezer" };

    /** A few lines from an ANR trace. */
    static String anr(String text, int maxStackLines) {
        if (text == null || text.isEmpty()) {
            return "";
        }
        StringBuilder out = new StringBuilder();
        String[] lines = text.split("\n");
        for (String line : lines) {
            if (line.startsWith("Subject: ")) {
                out.append(cut(line, 260)).append('\n');
                break;
            }
        }
        // The main thread, first in "DALVIK THREADS" when the process could dump its stacks.
        for (int i = 0; i < lines.length; i++) {
            if (lines[i].startsWith("\"main\" ")) {
                int n = 0;
                for (int j = i; j < lines.length && n <= maxStackLines; j++, n++) {
                    String l = lines[j];
                    if (l.trim().isEmpty()) {
                        break;
                    }
                    out.append(cut(l, 160)).append('\n');
                }
                return out.toString().trim();
            }
        }
        // No Java stacks: the process could not answer the dump. The main thread's wait channel
        // (its sysTid is the pid) says why.
        String pid = null;
        for (String line : lines) {
            if (line.startsWith("----- dumping pid: ") || line.startsWith("----- pid ")) {
                Matcher m = Pattern.compile("pid:? (\\d+)").matcher(line);
                if (m.find()) {
                    pid = m.group(1);
                    break;
                }
            }
        }
        boolean inWait = false;
        for (String line : lines) {
            if (line.startsWith("----- Waiting Channels")) {
                inWait = true;
                continue;
            }
            if (inWait && line.startsWith("sysTid=")) {
                String[] parts = line.trim().split("\\s+");
                String tid = parts[0].substring("sysTid=".length());
                if (pid == null || pid.equals(tid)) {
                    String wchan = parts.length > 1 ? parts[1] : "?";
                    out.append("no Java stacks; main thread waits in ").append(wchan);
                    for (String f : FROZEN) {
                        if (wchan.contains(f)) {
                            out.append(" (the process was frozen or stopped, not busy)");
                            break;
                        }
                    }
                    return out.toString().trim();
                }
            }
        }
        out.append("no Java stacks in the trace");
        return out.toString().trim();
    }

    // ------------------------------------------------------------------ tombstone protobuf

    /**
     * Signal, abort message, cause, the crashing thread's first frames and the last log lines.
     * Read leniently: a tombstone cut short (the read stops at a few MB, or the file was) gives
     * what it holds up to the cut.
     */
    static String tombstone(byte[] pb, int maxFrames) {
        if (pb == null || pb.length == 0) {
            return "";
        }
        Proto top = new Proto(pb, 0, pb.length);
        long tid = -1;
        String signal = "";
        String abort = "";
        String cause = "";
        List<byte[]> threads = new ArrayList<>();
        List<byte[]> logs = new ArrayList<>();
        StringBuilder out = new StringBuilder();
        try {
            while (top.next()) {
                switch (top.field) {
                    case 6: tid = top.varint; break;
                    case 10: signal = signal(top.bytes()); break;
                    case 14: abort = top.string(); break;
                    case 15: if (cause.isEmpty()) cause = firstString(top.bytes(), 1); break;
                    case 16: threads.add(top.bytes()); break;
                    case 18: logs.add(top.bytes()); break; // LogBuffer: the process's own logcat
                    default: break;
                }
            }
            if (signal.isEmpty() && abort.isEmpty() && cause.isEmpty() && threads.isEmpty() && logs.isEmpty()) {
                return top.cut ? "unreadable tombstone" : "";
            }
            out.append(signal);
            if (!abort.isEmpty()) out.append("\nabort: ").append(cut(abort, 240));
            if (!cause.isEmpty()) out.append("\ncause: ").append(cut(cause, 200));
            for (byte[] entry : threads) {
                // map<uint32, Thread>: key = 1, value = 2
                Proto e = new Proto(entry, 0, entry.length);
                long key = -1;
                byte[] thread = null;
                while (e.next()) {
                    if (e.field == 1) key = e.varint;
                    else if (e.field == 2) thread = e.bytes();
                }
                if (thread != null && (key == tid || threads.size() == 1)) {
                    out.append('\n').append(thread(thread, maxFrames));
                    break;
                }
            }
            out.append(logTail(logs, 6));
        } catch (RuntimeException e) {
            out.append("\n(the rest is unreadable: ").append(e).append(')');
        }
        if (top.cut) {
            out.append("\n(the tombstone ends early; this is what it holds)");
        }
        return out.toString().trim();
    }

    /**
     * The process's last warnings and errors before it died (a GPU driver or Chromium usually
     * says why before it aborts: "lost context", GL_OUT_OF_MEMORY, a CHECK), and its last
     * renderer readout, from the log buffers debuggerd puts in the tombstone.
     */
    private static String logTail(List<byte[]> buffers, int max) {
        List<String[]> loud = new ArrayList<>(); // { timestamp, line }
        String[] lastOwn = null;
        for (byte[] buffer : buffers) {
            Proto b = new Proto(buffer, 0, buffer.length);
            while (b.next()) {
                if (b.field != 2 || b.wire != 2) {
                    continue;
                }
                byte[] m = b.bytes();
                Proto p = new Proto(m, 0, m.length);
                String time = "";
                long priority = 0;
                String tag = "";
                String message = "";
                while (p.next()) {
                    switch (p.field) {
                        case 1: time = p.string(); break;
                        case 4: priority = p.varint; break;
                        case 5: tag = p.string(); break;
                        case 6: message = p.string(); break;
                        default: break;
                    }
                }
                if (time.isEmpty() && message.isEmpty()) {
                    continue; // cut off before it said anything
                }
                String[] line = { time, level(priority) + " " + tag + ": " + message.trim(), tag };
                if (priority >= 5) {
                    // A Java stack logs one line per frame at the same instant: its first line says it all.
                    String[] before = loud.isEmpty() ? null : loud.get(loud.size() - 1);
                    if (before == null || !before[0].equals(time) || !before[2].equals(tag)) {
                        loud.add(line);
                    }
                } else if ("MachinaWallpaper".equals(tag) || "Machina".equals(tag)) {
                    lastOwn = line;
                }
            }
        }
        loud.sort((a, c) -> a[0].compareTo(c[0]));
        List<String[]> shown = new ArrayList<>(loud.subList(Math.max(0, loud.size() - max), loud.size()));
        if (lastOwn != null) {
            shown.add(lastOwn); // the page's last readout: what it was drawing when it died
            shown.sort((a, c) -> a[0].compareTo(c[0]));
        }
        StringBuilder out = new StringBuilder();
        for (String[] l : shown) {
            String t = l[0].length() > 6 ? l[0].substring(6) : l[0]; // "MM-DD " dropped
            out.append("\nlog ").append(cut(t, 12)).append(' ').append(cut(l[1], 150));
        }
        return out.toString();
    }

    private static String level(long priority) {
        switch ((int) priority) {
            case 5: return "W";
            case 6: return "E";
            case 7: return "F";
            default: return "I";
        }
    }

    private static String signal(byte[] b) {
        Proto p = new Proto(b, 0, b.length);
        String name = "";
        String code = "";
        boolean hasFault = false;
        long fault = 0;
        while (p.next()) {
            switch (p.field) {
                case 2: name = p.string(); break;
                case 4: code = p.string(); break;
                case 8: hasFault = p.varint != 0; break;
                case 9: fault = p.varint; break;
                default: break;
            }
        }
        return name + (code.isEmpty() ? "" : " (" + code + ")") + (hasFault ? " fault 0x" + Long.toHexString(fault) : "");
    }

    private static String thread(byte[] b, int maxFrames) {
        Proto p = new Proto(b, 0, b.length);
        long id = 0;
        String name = "";
        StringBuilder frames = new StringBuilder();
        int n = 0;
        while (p.next()) {
            if (p.field == 1) id = p.varint;
            else if (p.field == 2) name = p.string();
            else if (p.field == 4 && n < maxFrames) {
                frames.append("\n  #").append(n < 10 ? "0" : "").append(n).append(' ').append(frame(p.bytes()));
                n++;
            }
        }
        return "thread " + name + " (" + id + ")" + frames;
    }

    private static String frame(byte[] b) {
        Proto p = new Proto(b, 0, b.length);
        String fn = "";
        long off = 0;
        String file = "";
        long relPc = 0;
        while (p.next()) {
            switch (p.field) {
                case 1: relPc = p.varint; break;
                case 4: fn = p.string(); break;
                case 5: off = p.varint; break;
                case 6: file = p.string(); break;
                default: break;
            }
        }
        String lib = file.substring(file.lastIndexOf('/') + 1);
        return cut(lib + (fn.isEmpty() ? " pc 0x" + Long.toHexString(relPc) : " (" + fn + "+" + off + ")"), 150);
    }

    private static String firstString(byte[] b, int field) {
        Proto p = new Proto(b, 0, b.length);
        while (p.next()) {
            if (p.field == field && p.wire == 2) return p.string();
        }
        return "";
    }

    static String cut(String s, int max) {
        return s.length() <= max ? s : s.substring(0, max) + "...";
    }

    /**
     * Just enough protobuf: varints and length-delimited fields; 32/64-bit ones are skipped. Never
     * throws: where the data ends inside a field, a length-delimited one gives the part that is
     * there (read leniently in turn), and next() then says there is no more (cut).
     */
    static final class Proto {
        private final byte[] buf;
        private int pos;
        private final int end;
        int field;
        int wire;
        long varint;
        boolean cut; // the data ended early, or is not protobuf from here on
        private int start;
        private int len;

        Proto(byte[] buf, int from, int to) {
            this.buf = buf;
            this.pos = from;
            this.end = to;
        }

        boolean next() {
            if (cut || pos >= end) return false;
            long tag = readVarint();
            if (cut) return false;
            field = (int) (tag >>> 3);
            wire = (int) (tag & 7);
            switch (wire) {
                case 0:
                    varint = readVarint();
                    return !cut;
                case 1:
                    return skip(8);
                case 2:
                    long n = readVarint();
                    if (cut || n < 0) {
                        cut = true;
                        return false;
                    }
                    start = pos;
                    if (n > end - pos) {
                        len = end - pos; // the part that is there
                        pos = end;
                        cut = true;
                        return true;
                    }
                    len = (int) n;
                    pos += len;
                    return true;
                case 5:
                    return skip(4);
                default:
                    cut = true; // groups (unused here) or not protobuf
                    return false;
            }
        }

        private boolean skip(int n) {
            if (n > end - pos) {
                pos = end;
                cut = true;
                return false;
            }
            pos += n;
            return true;
        }

        byte[] bytes() {
            byte[] out = new byte[len];
            System.arraycopy(buf, start, out, 0, len);
            return out;
        }

        String string() {
            return new String(buf, start, len, StandardCharsets.UTF_8);
        }

        private long readVarint() {
            long result = 0;
            for (int shift = 0; shift < 64; shift += 7) {
                if (pos >= end) {
                    cut = true;
                    return 0;
                }
                byte b = buf[pos++];
                result |= (long) (b & 0x7f) << shift;
                if ((b & 0x80) == 0) return result;
            }
            cut = true;
            return 0;
        }
    }
}
