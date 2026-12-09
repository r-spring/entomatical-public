# Which processes have a folder open, and, when asked, the end of the ones named. Windows only; src/holders.ts runs it for Finish.
#
# A folder on Windows cannot be renamed or deleted while a process has it as its working folder, has a file or folder inside it open
# (an editor's language server watching it, a log being written), or runs a program stored in it. The process list tells none of
# that: a helper started by a session names the folder nowhere on its command line. So this reads the system's handle table, copies
# each file handle of each process it may open, and asks Windows for the path behind it.
#
# Input, in environment variables so that no path is quoted on a command line:
#   ENTOMATICAL_HOLDERS_FOLDER  the folder
#   ENTOMATICAL_HOLDERS_SELF    a process id: its parents are listed, so the caller never ends the window it runs in
#   ENTOMATICAL_HOLDERS_END     "pid:created pid:created ...": each is ended first, then the folder is read again. A process is ended
#                               through a handle whose creation time is the one given, so an id Windows has handed to another
#                               process since is never ended.
# Output: one line of JSON in ASCII (other characters as \uXXXX). created is a string: a FILETIME does not fit a JSON number.
# Per holder, count is how many handles it has in the folder and blocking how many of those are in a delete's way (see Watched).
# The C# is C# 5: Windows PowerShell 5.1 compiles it with the .NET Framework compiler.
$ErrorActionPreference = 'Stop'
$source = @'
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

namespace Entomatical {
  public static class FolderHolders {
    [DllImport("ntdll.dll")] static extern int NtQuerySystemInformation(int cls, IntPtr buffer, int length, out int returned);
    [DllImport("ntdll.dll")] static extern int NtQueryInformationProcess(IntPtr process, int cls, IntPtr buffer, int length, out int returned);
    [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool DuplicateHandle(IntPtr from, IntPtr handle, IntPtr to, out IntPtr copy, uint access, bool inherit, uint options);
    [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
    [DllImport("kernel32.dll")] static extern int GetCurrentProcessId();
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll")] static extern uint GetFileType(IntPtr handle);
    [DllImport("kernel32.dll", SetLastError = true)] static extern uint GetFinalPathNameByHandleW(IntPtr handle, IntPtr path, uint size, uint flags);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern IntPtr CreateFileW(string name, uint access, uint share, IntPtr security, uint disposition, uint flags, IntPtr template);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern uint GetFileAttributesW(string name);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool QueryFullProcessImageNameW(IntPtr process, uint flags, IntPtr name, ref uint size);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool GetProcessTimes(IntPtr process, out long created, out long exited, out long kernel, out long user);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool TerminateProcess(IntPtr process, uint code);
    [DllImport("kernel32.dll", SetLastError = true)] static extern uint WaitForSingleObject(IntPtr handle, uint ms);
    delegate bool WindowProc(IntPtr window, IntPtr state);
    [DllImport("user32.dll")] static extern bool EnumWindows(WindowProc each, IntPtr state);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
    [DllImport("user32.dll")] static extern int GetWindowTextLengthW(IntPtr window);

    const uint DUP_HANDLE = 0x0040, QUERY_LIMITED = 0x1000, TERMINATE = 0x0001, SYNCHRONIZE = 0x00100000;
    static readonly IntPtr Invalid = new IntPtr(-1);
    // A file handle whose owner is blocked in a read (a helper waiting on its input pipe) blocks whoever asks about it. The thread
    // that asked is then left where it is and another takes over; the process's exit ends it.
    const int HangMs = 150, Workers = 8, PathChars = 4096;

    class Item { public int Pid; public IntPtr Process; public long Handle; }
    class Holder { public int Pid; public int Count; public int Blocking; public bool Runs; public List<string> Paths = new List<string>(); }
    class Worker { public volatile int Item = -1; public volatile int Since; public volatile bool Done; public volatile bool Abandoned; }

    static string Root = "", RootDos = "";
    static List<Item> Items = new List<Item>();
    static int Cursor, Skipped;
    static readonly object Gate = new object();
    static Dictionary<int, Holder> Found = new Dictionary<int, Holder>();

    static bool Inside(string path, string root) {
      return path.Length >= root.Length && string.Compare(path, 0, root, 0, root.Length, StringComparison.OrdinalIgnoreCase) == 0
        && (path.Length == root.Length || path[root.Length] == '\\');
    }

    static Holder Get(int pid) {
      Holder h;
      if (!Found.TryGetValue(pid, out h)) { h = new Holder(); h.Pid = pid; Found[pid] = h; }
      return h;
    }

    // A program that only watches a folder for changes opens it with delete shared, and Windows deletes a folder under such a handle
    // (4 December 2026: Codex's server watches .agents\skills of each conversation it has loaded). So a handle is in a delete's way
    // unless it is on a folder that can be opened for deleting right now, which Windows grants only while every handle open on that
    // folder shares delete. A working folder does not. Nothing is deleted: the handle asked for is closed at once.
    static bool Watched(string path) {
      uint attributes = GetFileAttributesW(path);
      if (attributes == 0xFFFFFFFF || (attributes & 0x10) == 0) return false; // gone, or a file
      IntPtr h = CreateFileW(path, 0x00010000, 7, IntPtr.Zero, 3, 0x02000000 | 0x00200000, IntPtr.Zero); // DELETE, shared with everything
      if (h == Invalid) return false;
      CloseHandle(h);
      return true;
    }

    static void Probe(Item item, IntPtr buffer) {
      IntPtr copy;
      if (!DuplicateHandle(item.Process, new IntPtr(item.Handle), GetCurrentProcess(), out copy, 0, false, 2)) return;
      try {
        if (GetFileType(copy) != 1) return; // a pipe, a console, a device: only files and folders on a disk have a place in the folder
        uint n = GetFinalPathNameByHandleW(copy, buffer, PathChars, 0);
        if (n == 0 || n >= PathChars) return;
        string path = Marshal.PtrToStringUni(buffer, (int)n);
        if (!Inside(path, Root)) return;
        string shown = path.Length == Root.Length ? "." : path.Substring(Root.Length + 1);
        bool watched = Watched(path);
        lock (Gate) {
          Holder h = Get(item.Pid);
          h.Count++;
          if (!watched) h.Blocking++;
          if (h.Paths.Count < 5 && !h.Paths.Contains(shown)) h.Paths.Add(shown);
          else if (shown == "." && h.Paths.Count > 0 && !h.Paths.Contains(".")) h.Paths[h.Paths.Count - 1] = ".";
        }
      } finally { CloseHandle(copy); }
    }

    static void Work(object state) {
      Worker w = (Worker)state;
      IntPtr buffer = Marshal.AllocHGlobal(PathChars * 2);
      try {
        for (;;) {
          if (w.Abandoned) break;
          int i = Interlocked.Increment(ref Cursor) - 1;
          if (i >= Items.Count || w.Abandoned) break;
          w.Since = Environment.TickCount;
          w.Item = i;
          try { Probe(Items[i], buffer); } catch (Exception) { }
          w.Item = -1;
        }
      } finally {
        w.Done = true;
        Marshal.FreeHGlobal(buffer);
      }
    }

    static Worker Start() {
      Worker w = new Worker();
      Thread t = new Thread(Work, 256 * 1024);
      t.IsBackground = true;
      t.Start(w);
      return w;
    }

    static IntPtr Table(out int length) {
      int size = 1 << 23;
      for (;;) {
        IntPtr buffer = Marshal.AllocHGlobal(size);
        int returned;
        int status = NtQuerySystemInformation(64, buffer, size, out returned); // SystemExtendedHandleInformation
        if (status == 0) { length = returned; return buffer; }
        Marshal.FreeHGlobal(buffer);
        if (status != unchecked((int)0xC0000004) || size >= (1 << 30)) throw new InvalidOperationException("Windows did not list its handles (0x" + status.ToString("X8") + ").");
        size = Math.Max(size * 2, returned + (1 << 20));
      }
    }

    static long Created(IntPtr process) {
      long created, exited, kernel, user;
      return GetProcessTimes(process, out created, out exited, out kernel, out user) ? created : 0;
    }

    static long CreatedOf(int pid) {
      IntPtr p = OpenProcess(QUERY_LIMITED, false, pid);
      if (p == IntPtr.Zero) return 0;
      try { return Created(p); } finally { CloseHandle(p); }
    }

    static int ParentOf(IntPtr process) {
      int size = IntPtr.Size * 6, returned;
      IntPtr buffer = Marshal.AllocHGlobal(size);
      try { return NtQueryInformationProcess(process, 0, buffer, size, out returned) == 0 ? (int)Marshal.ReadIntPtr(buffer, IntPtr.Size * 5).ToInt64() : 0; }
      finally { Marshal.FreeHGlobal(buffer); }
    }

    static string ImageOf(IntPtr process) {
      IntPtr buffer = Marshal.AllocHGlobal(PathChars * 2);
      try { uint size = PathChars; return QueryFullProcessImageNameW(process, 0, buffer, ref size) ? Marshal.PtrToStringUni(buffer, (int)size) : ""; }
      finally { Marshal.FreeHGlobal(buffer); }
    }

    static string CommandOf(IntPtr process) {
      int size = 1 << 16, returned;
      IntPtr buffer = Marshal.AllocHGlobal(size);
      try {
        if (NtQueryInformationProcess(process, 60, buffer, size, out returned) != 0) return ""; // ProcessCommandLineInformation
        int length = (ushort)Marshal.ReadInt16(buffer, 0);
        IntPtr text = Marshal.ReadIntPtr(buffer, IntPtr.Size);
        return text == IntPtr.Zero ? "" : Marshal.PtrToStringUni(text, length / 2);
      } finally { Marshal.FreeHGlobal(buffer); }
    }

    /** The parents of a process, nearest first. A parent that started after its child is another process with a reused id: the chain ends there. */
    static List<int> Ancestors(int pid) {
      List<int> list = new List<int>();
      long created = CreatedOf(pid);
      for (int n = 0; n < 32 && pid > 4; n++) {
        IntPtr p = OpenProcess(QUERY_LIMITED, false, pid);
        if (p == IntPtr.Zero) break;
        int parent;
        try { parent = ParentOf(p); } finally { CloseHandle(p); }
        if (parent <= 4 || list.Contains(parent)) break;
        long was = CreatedOf(parent);
        if (was == 0 || (created != 0 && was > created)) break;
        list.Add(parent);
        pid = parent;
        created = was;
      }
      return list;
    }

    static HashSet<int> Windowed() {
      HashSet<int> pids = new HashSet<int>();
      EnumWindows(delegate(IntPtr window, IntPtr state) {
        if (IsWindowVisible(window) && GetWindowTextLengthW(window) > 0) { uint pid; GetWindowThreadProcessId(window, out pid); pids.Add((int)pid); }
        return true;
      }, IntPtr.Zero);
      return pids;
    }

    static void Text(StringBuilder o, string s) {
      o.Append('"');
      foreach (char c in s ?? "") {
        if (c == '"' || c == '\\') o.Append('\\').Append(c);
        else if (c < 0x20 || c > 0x7e) o.Append("\\u").Append(((int)c).ToString("x4"));
        else o.Append(c);
      }
      o.Append('"');
    }

    static void End(string spec, List<int> ended, List<KeyValuePair<int, string>> failed) {
      List<KeyValuePair<int, IntPtr>> waiting = new List<KeyValuePair<int, IntPtr>>();
      foreach (string token in spec.Split(new char[] { ' ' }, StringSplitOptions.RemoveEmptyEntries)) {
        string[] parts = token.Split(':');
        int pid; long created;
        if (parts.Length != 2 || !int.TryParse(parts[0], out pid) || !long.TryParse(parts[1], out created) || pid <= 4 || pid == GetCurrentProcessId()) continue;
        IntPtr p = OpenProcess(TERMINATE | QUERY_LIMITED | SYNCHRONIZE, false, pid);
        if (p == IntPtr.Zero) {
          int error = Marshal.GetLastWin32Error();
          if (error == 87) ended.Add(pid); // no such process: it ended by itself
          else failed.Add(new KeyValuePair<int, string>(pid, new Win32Exception(error).Message));
          continue;
        }
        if (Created(p) != created) { CloseHandle(p); ended.Add(pid); continue; } // gone: its id is another process's now, which is left alone
        if (!TerminateProcess(p, 1)) {
          int error = Marshal.GetLastWin32Error();
          if (WaitForSingleObject(p, 0) != 0) {
            failed.Add(new KeyValuePair<int, string>(pid, new Win32Exception(error).Message));
            CloseHandle(p);
            continue;
          }
        }
        waiting.Add(new KeyValuePair<int, IntPtr>(pid, p));
      }
      int start = Environment.TickCount;
      foreach (KeyValuePair<int, IntPtr> w in waiting) {
        int left = Math.Max(0, 5000 - unchecked(Environment.TickCount - start));
        if (WaitForSingleObject(w.Value, (uint)left) == 0) ended.Add(w.Key);
        else failed.Add(new KeyValuePair<int, string>(w.Key, "it was told to end and had not after 5 seconds"));
        CloseHandle(w.Value);
      }
    }

    public static string Run(string folder, string self, string end) {
      int began = Environment.TickCount;
      List<int> ended = new List<int>();
      List<KeyValuePair<int, string>> failed = new List<KeyValuePair<int, string>>();
      if (!string.IsNullOrEmpty(end)) End(end, ended, failed);

      StringBuilder o = new StringBuilder();
      // No access asked for and shared with everything, so this holds nothing. A folder that is a link is opened as the link, never
      // as where it leads: what is open behind a link belongs to that other place, and nothing there is listed.
      IntPtr root = CreateFileW(folder, 0, 7, IntPtr.Zero, 3, 0x02000000 | 0x00200000, IntPtr.Zero);
      bool missing = root == Invalid;
      if (!missing) {
        IntPtr buffer = Marshal.AllocHGlobal(PathChars * 2);
        try {
          uint n = GetFinalPathNameByHandleW(root, buffer, PathChars, 0);
          if (n == 0 || n >= PathChars) throw new InvalidOperationException("Windows did not give the folder's full path.");
          Root = Marshal.PtrToStringUni(buffer, (int)n).TrimEnd('\\');
          RootDos = Root.StartsWith("\\\\?\\UNC\\") ? "\\\\" + Root.Substring(8) : Root.StartsWith("\\\\?\\") ? Root.Substring(4) : Root;
        } finally {
          CloseHandle(root);
          Marshal.FreeHGlobal(buffer);
        }
      }

      int own = GetCurrentProcessId(), unreadable = 0, processes = 0;
      Dictionary<int, IntPtr> open = new Dictionary<int, IntPtr>();
      List<Worker> allWorkers = new List<Worker>();
      try {
        if (!missing) {
          // The type number of a file handle differs between Windows versions: it is read off a handle of this process's own.
          IntPtr nul = CreateFileW("NUL", 0x80000000, 3, IntPtr.Zero, 3, 0, IntPtr.Zero);
          if (nul == Invalid) throw new InvalidOperationException("Windows did not open NUL.");
          IntPtr table = IntPtr.Zero;
          HashSet<int> denied = new HashSet<int>();
          try {
            int length;
            table = Table(out length);
            int p = IntPtr.Size, entry = 3 * p + 16, header = 2 * p;
            long count = Marshal.ReadIntPtr(table, 0).ToInt64();
            int type = -1;
            for (long i = 0; i < count && type < 0; i++) {
              IntPtr at = new IntPtr(table.ToInt64() + header + i * entry);
              if ((int)Marshal.ReadIntPtr(at, p).ToInt64() == own && Marshal.ReadIntPtr(at, 2 * p).ToInt64() == nul.ToInt64()) type = (ushort)Marshal.ReadInt16(at, 3 * p + 6);
            }
            CloseHandle(nul);
            nul = Invalid;
            if (type < 0) throw new InvalidOperationException("Windows did not list this process's own handle.");
            for (long i = 0; i < count; i++) {
              IntPtr at = new IntPtr(table.ToInt64() + header + i * entry);
              int pid = (int)Marshal.ReadIntPtr(at, p).ToInt64();
              if (pid <= 4 || pid == own || denied.Contains(pid)) continue;
              IntPtr process;
              if (!open.TryGetValue(pid, out process)) {
                process = OpenProcess(DUP_HANDLE | QUERY_LIMITED | SYNCHRONIZE, false, pid);
                if (process == IntPtr.Zero) { denied.Add(pid); continue; } // another user's, the system's, or one that ended meanwhile
                open[pid] = process;
              }
              if ((ushort)Marshal.ReadInt16(at, 3 * p + 6) != type) continue;
              Item item = new Item();
              item.Pid = pid; item.Process = process; item.Handle = Marshal.ReadIntPtr(at, 2 * p).ToInt64();
              Items.Add(item);
            }
          } finally {
            if (nul != Invalid) CloseHandle(nul);
            if (table != IntPtr.Zero) Marshal.FreeHGlobal(table);
          }
          unreadable = denied.Count;
          processes = open.Count;

          List<Worker> live = new List<Worker>();
          for (int i = 0; i < Workers; i++) { Worker w = Start(); live.Add(w); allWorkers.Add(w); }
          // Past 256 blocked threads the rest of the handles are left unread (skipped says so): a list that is short beats no answer.
          while (live.Count > 0 && Skipped < 256) {
            Thread.Sleep(10);
            for (int i = live.Count - 1; i >= 0; i--) {
              Worker w = live[i];
              if (w.Done) { live.RemoveAt(i); continue; }
              if (w.Item >= 0 && unchecked(Environment.TickCount - w.Since) > HangMs) { w.Abandoned = true; Skipped++; Worker next = Start(); live[i] = next; allWorkers.Add(next); }
            }
          }
          foreach (Worker w in live) w.Abandoned = true;
          // A program stored in the folder keeps its file from being deleted while it runs.
          foreach (KeyValuePair<int, IntPtr> each in open) {
            string image = ImageOf(each.Value);
            if (image.Length > 0 && Inside(image, RootDos)) lock (Gate) { Holder h = Get(each.Key); h.Runs = true; }
          }
        }

        HashSet<int> windowed = Windowed();
        o.Append("{\"folder\":"); Text(o, RootDos);
        o.Append(",\"missing\":").Append(missing ? "true" : "false");
        o.Append(",\"handles\":").Append(Items.Count).Append(",\"processes\":").Append(processes).Append(",\"unreadable\":").Append(unreadable).Append(",\"skipped\":").Append(Skipped);
        o.Append(",\"ancestors\":[");
        int selfPid;
        if (int.TryParse(self ?? "", out selfPid)) { List<int> up = Ancestors(selfPid); for (int i = 0; i < up.Count; i++) o.Append(i > 0 ? "," : "").Append(up[i]); }
        o.Append("],\"ended\":[");
        for (int i = 0; i < ended.Count; i++) o.Append(i > 0 ? "," : "").Append(ended[i]);
        o.Append("],\"failed\":[");
        for (int i = 0; i < failed.Count; i++) { o.Append(i > 0 ? "," : "").Append("{\"pid\":").Append(failed[i].Key).Append(",\"why\":"); Text(o, failed[i].Value); o.Append('}'); }
        o.Append("],\"holders\":[");
        bool first = true;
        List<Holder> holders = new List<Holder>();
        lock (Gate) {
          foreach (Holder src in Found.Values) {
            Holder copy = new Holder();
            copy.Pid = src.Pid;
            copy.Count = src.Count;
            copy.Blocking = src.Blocking;
            copy.Runs = src.Runs;
            copy.Paths = new List<string>(src.Paths);
            holders.Add(copy);
          }
        }
        holders.Sort(delegate(Holder a, Holder b) { return a.Pid.CompareTo(b.Pid); });
        foreach (Holder h in holders) {
          IntPtr process;
          if (!open.TryGetValue(h.Pid, out process)) continue;
          if (WaitForSingleObject(process, 0) == 0) continue; // it ended while the others were read
          string image = ImageOf(process), command = CommandOf(process), parentImage = "";
          if (command.Length > 4096) command = command.Substring(0, 4096);
          int parent = ParentOf(process);
          long created = Created(process);
          // The parent's program, when the parent is still the process that started this one (its id may be another's by now).
          IntPtr up = parent > 4 ? OpenProcess(QUERY_LIMITED, false, parent) : IntPtr.Zero;
          if (up != IntPtr.Zero) {
            long was = Created(up);
            if (was != 0 && was <= created) parentImage = ImageOf(up);
            CloseHandle(up);
          }
          o.Append(first ? "" : ",").Append("{\"pid\":").Append(h.Pid).Append(",\"parent\":").Append(parent);
          o.Append(",\"name\":"); Text(o, image.Substring(image.LastIndexOf('\\') + 1));
          o.Append(",\"image\":"); Text(o, image);
          o.Append(",\"parentImage\":"); Text(o, parentImage);
          o.Append(",\"command\":"); Text(o, command);
          o.Append(",\"created\":\"").Append(created).Append('"');
          o.Append(",\"window\":").Append(windowed.Contains(h.Pid) ? "true" : "false");
          o.Append(",\"runs\":").Append(h.Runs ? "true" : "false");
          o.Append(",\"count\":").Append(h.Count).Append(",\"blocking\":").Append(h.Blocking).Append(",\"paths\":[");
          for (int i = 0; i < h.Paths.Count; i++) { o.Append(i > 0 ? "," : ""); Text(o, h.Paths[i]); }
          o.Append("]}");
          first = false;
        }
        o.Append("],\"ms\":").Append(unchecked(Environment.TickCount - began)).Append('}');
        return o.ToString();
      } finally {
        foreach (Worker w in allWorkers) w.Abandoned = true;
        bool allDone = true;
        for (int wait = 0; wait < 10; wait++) {
          allDone = true;
          foreach (Worker w in allWorkers) if (!w.Done) { allDone = false; break; }
          if (allDone) break;
          Thread.Sleep(5);
        }
        if (allDone) {
          foreach (KeyValuePair<int, IntPtr> each in open) CloseHandle(each.Value);
        }
      }
    }
  }
}
'@
try {
  Add-Type -TypeDefinition $source -Language CSharp
  [Console]::Out.Write([Entomatical.FolderHolders]::Run([string]$env:ENTOMATICAL_HOLDERS_FOLDER, [string]$env:ENTOMATICAL_HOLDERS_SELF, [string]$env:ENTOMATICAL_HOLDERS_END))
  exit 0
} catch {
  [Console]::Error.WriteLine($_.Exception.Message)
  exit 1
}
