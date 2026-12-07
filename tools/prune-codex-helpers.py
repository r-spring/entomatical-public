"""Release a finished Codex thread's local stdio transports. Never signal the app-server."""
import argparse
import ctypes
from functools import lru_cache
import json
import os
from pathlib import Path
import select
import shutil
import signal
import sqlite3
import subprocess
import sys
import time


class ProcError(Exception):
    pass


class NoSuchProcess(ProcError):
    pass


class ZombieProcess(NoSuchProcess):
    pass


class AccessDenied(ProcError):
    pass


def _read_proc_stat(pid, proc_root="/proc"):
    try:
        raw = Path(proc_root, str(pid), "stat").read_bytes()
    except (FileNotFoundError, ProcessLookupError) as exc:
        raise NoSuchProcess(pid) from exc
    except PermissionError as exc:
        raise AccessDenied(pid) from exc
    lparen = raw.find(b"(")
    rparen = raw.rfind(b") ")
    if lparen < 0 or rparen < lparen:
        raise NoSuchProcess(pid)
    comm = os.fsdecode(raw[lparen + 1:rparen])
    fields = raw[rparen + 2:].split()
    if len(fields) < 20:
        raise NoSuchProcess(pid)
    try:
        return comm, fields[0], int(fields[1]), int(fields[19])
    except ValueError as exc:
        raise NoSuchProcess(pid) from exc


class LinuxProcess:
    """Stdlib /proc process wrapper matching the psutil.Process subset used here (no psutil dependency on Linux)."""

    def __init__(self, pid, proc_root="/proc", stat=None):
        self.pid = int(pid)
        self._proc_root = str(proc_root)
        comm, state, _ppid, start_ticks = stat if stat is not None else _read_proc_stat(self.pid, self._proc_root)
        self._comm = comm
        self._start_ticks = start_ticks
        self.info = {"name": comm}
        if state == b"Z" and stat is None:
            raise ZombieProcess(self.pid)

    def __eq__(self, other):
        return isinstance(other, LinuxProcess) and self.pid == other.pid and self._start_ticks == other._start_ticks

    def __hash__(self):
        return hash((self.pid, self._start_ticks))

    def _verify(self):
        comm, state, ppid, start_ticks = _read_proc_stat(self.pid, self._proc_root)
        if start_ticks != self._start_ticks:
            raise NoSuchProcess(self.pid)
        if state == b"Z":
            raise ZombieProcess(self.pid)
        return comm, state, ppid, start_ticks

    def is_running(self):
        try:
            self._verify()
            return True
        except NoSuchProcess:
            return False
        except AccessDenied:
            return True

    def cmdline(self):
        self._verify()
        try:
            raw = Path(self._proc_root, str(self.pid), "cmdline").read_bytes()
        except (FileNotFoundError, ProcessLookupError) as exc:
            raise NoSuchProcess(self.pid) from exc
        except PermissionError as exc:
            raise AccessDenied(self.pid) from exc
        self._verify()
        if not raw:
            return []
        if raw.endswith(b"\0"):
            raw = raw[:-1]
        return [os.fsdecode(part) for part in raw.split(b"\0")]

    def name(self):
        comm, _, _, _ = self._verify()
        if len(comm) >= 15:
            try:
                argv = self.cmdline()
                if argv:
                    base = os.path.basename(argv[0])
                    if base.startswith(comm):
                        return base
            except ProcError:
                pass
        return comm

    def cwd(self):
        self._verify()
        try:
            link = os.readlink(os.path.join(self._proc_root, str(self.pid), "cwd"))
        except (FileNotFoundError, ProcessLookupError) as exc:
            raise NoSuchProcess(self.pid) from exc
        except PermissionError as exc:
            raise AccessDenied(self.pid) from exc
        self._verify()
        return link

    def exe(self):
        self._verify()
        try:
            link = os.readlink(os.path.join(self._proc_root, str(self.pid), "exe"))
        except (FileNotFoundError, ProcessLookupError) as exc:
            raise NoSuchProcess(self.pid) from exc
        except PermissionError as exc:
            raise AccessDenied(self.pid) from exc
        self._verify()
        return link

    def username(self):
        self._verify()
        try:
            status = Path(self._proc_root, str(self.pid), "status").read_bytes()
        except (FileNotFoundError, ProcessLookupError) as exc:
            raise NoSuchProcess(self.pid) from exc
        except PermissionError as exc:
            raise AccessDenied(self.pid) from exc
        self._verify()
        for line in status.splitlines():
            if line.startswith(b"Uid:"):
                parts = line.split()
                if len(parts) >= 2:
                    return int(parts[1])
        raise AccessDenied(self.pid)

    def parent(self):
        _, _, ppid, _ = self._verify()
        if ppid <= 0:
            return None
        try:
            p = LinuxProcess(ppid, self._proc_root)
        except NoSuchProcess:
            return None
        if p._start_ticks > self._start_ticks:
            return None
        return p

    def parents(self):
        out = []
        seen = {self}
        cur = self
        while True:
            try:
                p = cur.parent()
            except ProcError:
                break
            if p is None or p in seen:
                break
            seen.add(p)
            out.append(p)
            cur = p
        return out

    def children(self, recursive=False):
        self._verify()
        by_ppid = {}
        try:
            entries = os.listdir(self._proc_root)
        except OSError:
            return []
        for entry in entries:
            if not entry.isdigit():
                continue
            pid = int(entry)
            try:
                stat = _read_proc_stat(pid, self._proc_root)
                if stat[1] == b"Z":
                    continue
                by_ppid.setdefault(stat[2], []).append(LinuxProcess(pid, self._proc_root, stat=stat))
            except ProcError:
                continue
        if not recursive:
            return [c for c in by_ppid.get(self.pid, []) if c._start_ticks >= self._start_ticks]
        out = []
        seen = {self.pid}
        queue = [(self.pid, self._start_ticks)]
        while queue:
            parent_pid, parent_start = queue.pop(0)
            for child in by_ppid.get(parent_pid, []):
                if child.pid in seen or child._start_ticks < parent_start:
                    continue
                seen.add(child.pid)
                out.append(child)
                queue.append((child.pid, child._start_ticks))
        return out


def linux_process_iter(proc_root="/proc"):
    try:
        entries = os.listdir(proc_root)
    except OSError:
        return
    for entry in entries:
        if not entry.isdigit():
            continue
        pid = int(entry)
        try:
            stat = _read_proc_stat(pid, proc_root)
            if stat[1] == b"Z":
                continue
            proc = LinuxProcess(pid, proc_root, stat=stat)
            proc.info = {"name": proc.name()}
            yield proc
        except ProcError:
            continue


def linux_wait_procs(procs, timeout=3):
    deadline = time.monotonic() + timeout
    remaining = list(procs)
    gone = []
    # Use pidfd polling when available on Linux >= 5.3; fall back to short polling otherwise.
    pidfds = {}
    poll = select.poll() if hasattr(select, "poll") else None
    if poll is not None and hasattr(os, "pidfd_open"):
        for p in list(remaining):
            if not p.is_running():
                remaining.remove(p)
                gone.append(p)
                continue
            try:
                fd = os.pidfd_open(p.pid)
            except OSError:
                continue
            if not p.is_running():
                os.close(fd)
                remaining.remove(p)
                gone.append(p)
                continue
            pidfds[fd] = p
            poll.register(fd, select.POLLIN)
    try:
        while remaining:
            left = deadline - time.monotonic()
            if left <= 0:
                break
            if poll is not None and pidfds:
                ready = poll.poll(min(left, 0.05) * 1000)
                for fd, _ev in ready:
                    p = pidfds.pop(fd, None)
                    poll.unregister(fd)
                    os.close(fd)
                    if p in remaining:
                        remaining.remove(p)
                        gone.append(p)
            else:
                time.sleep(min(left, 0.05))
            for p in list(remaining):
                if not p.is_running():
                    remaining.remove(p)
                    gone.append(p)
                    for fd, proc in list(pidfds.items()):
                        if proc == p:
                            pidfds.pop(fd, None)
                            if poll is not None:
                                poll.unregister(fd)
                            os.close(fd)
    finally:
        for fd in pidfds:
            os.close(fd)
    return gone, remaining


if os.name == "nt":
    try:
        import psutil
    except ImportError:
        psutil = None

    if psutil is not None:
        ProcError = psutil.Error
        NoSuchProcess = psutil.NoSuchProcess
        ZombieProcess = psutil.ZombieProcess
        AccessDenied = psutil.AccessDenied

    def _require_psutil():
        if psutil is None:
            raise ModuleNotFoundError("No module named 'psutil'")
        return psutil

    def current_user():
        return _require_psutil().Process().username()

    def process_iter():
        return _require_psutil().process_iter(["name"])

    def wait_procs(procs, timeout=3):
        return _require_psutil().wait_procs(procs, timeout=timeout)
else:
    def current_user():
        return os.getuid()

    def process_iter():
        return linux_process_iter()

    def wait_procs(procs, timeout=3):
        return linux_wait_procs(procs, timeout=timeout)


def canonical(path):
    value = os.path.normcase(os.path.realpath(path))
    if os.name == "nt" and value.startswith("\\\\?\\"):
        value = value[4:]
        if value.startswith("unc\\"):
            value = "\\\\" + value[4:]
    return value


def at_folder(proc, folder):
    try:
        return canonical(proc.cwd()) == folder
    except (ProcError, OSError):
        return False


def launcher(proc, command, args):
    """Match a configured executable and its entire argument list, including Windows npx.cmd."""
    exe = shutil.which(command)
    if not exe:
        return False
    argv = proc.cmdline()
    if not argv:
        return False
    if os.name == "nt" and Path(exe).suffix.lower() in (".cmd", ".bat"):
        if proc.name().lower() != "cmd.exe":
            return False
        flags = [v.lower() for v in argv[1:]]
        if "/c" not in flags:
            return False
        pos = flags.index("/c")
        if any(v not in ("/d", "/s", "/e:on", "/v:off") for v in flags[:pos]):
            return False
        # Rust's cmd wrapper can split a quoted batch path with spaces into two argv entries.
        # Accept only the configured literal invocation, never a compound shell command.
        if any(any(c in v for c in '&|<>^%!"\r\n') for v in [exe, *args]):
            return False
        tail = argv[pos + 2:]
        if not tail or any(any(c in v for c in '&|<>^%!\r\n') for v in tail):
            return False
        if len(tail) == 1 + len(args) and os.path.normcase(tail[0].strip('"')) == os.path.normcase(exe) and tail[1:] == args:
            return True
        invocation = " ".join(tail)
        expected = (" " + subprocess.list2cmdline(args), " " + " ".join(args)) if args else ("",)
        for prefix in (exe, '"' + exe + '"'):
            if os.path.normcase(invocation[:len(prefix)]) == os.path.normcase(prefix):
                return invocation[len(prefix):] in expected
        return False
    return canonical(proc.exe()) == canonical(exe) and argv[1:] == args


def console_host(p):
    try:
        return os.name == "nt" and p.name().lower() == "conhost.exe" and canonical(p.exe()) == canonical(
            Path(os.environ["SystemRoot"]) / "System32" / "conhost.exe")
    except (NoSuchProcess, ZombieProcess, AccessDenied):
        return False


def same_executable(path, exe):
    try:
        return bool(path) and os.path.samefile(path, exe)
    except FileNotFoundError:
        return False


def codex_server(parent, cli):
    exe = parent.exe()
    if same_executable(cli, exe):
        return True
    # The editor can launch the standalone binary while PATH selects a shell wrapper.
    standalone = Path.home() / ".codex/packages/standalone/current/bin/codex"
    return sys.platform == "linux" and same_executable(standalone, exe)


def bundled_repl(parent, proc):
    if sys.platform != "linux" or proc.name() != "node_repl":
        return False
    bundled = Path("/usr/lib/chatgpt/resources/cua_node/bin/node_repl")
    if not same_executable(bundled, proc.exe()) or len(proc.cmdline()) != 1:
        return False
    try:
        stdio = {os.readlink(f"/proc/{proc.pid}/fd/{fd}") for fd in (0, 1)}
        if len(stdio) != 2 or not all(link.startswith("pipe:[") for link in stdio):
            return False
        for fd in Path(f"/proc/{parent.pid}/fd").iterdir():
            try:
                stdio.discard(os.readlink(fd))
            except FileNotFoundError:
                continue
            if not stdio:
                return True
    except FileNotFoundError:
        return False
    return False


def has_nested_server(proc, members, cli, user):
    # An editor started from a Codex session can host its own server. Its helpers
    # are checked separately when the process scan reaches that inner server.
    for ancestor in proc.parents():
        if ancestor not in members:
            break
        try:
            if (ancestor.name().lower() in ("codex", "codex.exe") and ancestor.username() == user
                    and "app-server" in ancestor.cmdline()[1:] and codex_server(ancestor, cli)):
                return True
        except (NoSuchProcess, ZombieProcess, AccessDenied):
            continue
    return False


def owned_groups(folder, servers):
    groups = []
    cli = shutil.which("codex.exe" if os.name == "nt" else "codex")
    user = current_user()
    for parent in process_iter():
        if (parent.info["name"] or "").lower() not in ("codex", "codex.exe"):
            continue
        try:
            if "app-server" not in parent.cmdline()[1:] or parent.username() != user:
                continue
            children = parent.children()
        except ProcError:
            continue
        for root in children:
            try:
                try:
                    descendants = root.children(recursive=True)
                except AccessDenied:
                    descendants = []
                members = [root, *(p for p in descendants if not console_host(p))]
                local = [p for p in members if at_folder(p, folder)]
                if not local:
                    continue
                if root not in local and all(has_nested_server(proc, members, cli, user) for proc in local):
                    continue
                if not codex_server(parent, cli):
                    raise RuntimeError("The Codex server holding this worktree has a different executable.")
                if local == [root] and members == [root] and bundled_repl(parent, root):
                    groups.append((None, parent, root, members, local))
                    continue
                matched = [name for name, command, args in servers if launcher(root, command, args)]
                if not matched:
                    raise RuntimeError("A process in the worktree does not match a configured Codex helper.")
                if len(matched) != 1 or (root not in local and not (
                    root.name().lower() in ("python.exe", "pythonw.exe") and
                    len(members) == 2 and members[1] in local and
                    root.cmdline()[1:] == members[1].cmdline()[1:]
                )):
                    raise RuntimeError("A helper's working folder or launcher is ambiguous.")
                if any(p != root and p not in local for p in members):
                    raise RuntimeError("A helper has a child outside this worktree.")
                wrappers = {"node", "node.exe", "cmd.exe", "python", "python3", "python.exe", "sh", "dash", "bash"}
                if any(p.name().lower() not in wrappers for p in members[1:]):
                    raise RuntimeError("A helper has a child outside its recognized stdio transport.")
                groups.append((matched[0], parent, root, members, local))
            except (NoSuchProcess, ZombieProcess):
                continue
            except AccessDenied:
                raise RuntimeError("A process in the worktree could not be verified.")
    configured = [g[0] for g in groups if g[0] is not None]
    if len(set(configured)) != len(configured) or len({g[1] for g in groups}) > 1:
        raise RuntimeError("Multiple Codex sessions may own these helpers.")
    return groups


@lru_cache(maxsize=None)
def indexed_folder(cwd):
    return canonical(cwd)


def confirm_thread(db, thread, folder, rollout, stamp):
    # Include all non-archived peers, even ones Entomatical did not launch.
    rows = db.execute("SELECT id, cwd, rollout_path FROM threads WHERE archived = 0")
    owners = [(tid, path) for tid, cwd, path in rows if cwd and
              (indexed_folder(cwd) == folder or indexed_folder(cwd).startswith(folder + os.sep))]
    if len(owners) != 1 or owners[0][0] != thread or canonical(owners[0][1]) != canonical(rollout):
        raise RuntimeError("Codex does not identify this thread as the sole owner of the worktree.")
    s = os.stat(rollout)
    if (s.st_size, s.st_mtime_ns // 1_000_000) != stamp:
        raise RuntimeError("The Codex conversation changed during Finish.")


def end(proc):
    # Signal the same kernel object whose creation time we checked, including across PID reuse.
    if os.name != "nt":
        fd = os.pidfd_open(proc.pid)
        try:
            if proc.is_running():
                signal.pidfd_send_signal(fd, signal.SIGTERM)
        finally:
            os.close(fd)
        return
    from ctypes import wintypes
    k = ctypes.WinDLL("kernel32", use_last_error=True)
    k.OpenProcess.restype = wintypes.HANDLE
    k.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    k.GetProcessTimes.argtypes = [wintypes.HANDLE] + [ctypes.POINTER(wintypes.FILETIME)] * 4
    k.TerminateProcess.argtypes = [wintypes.HANDLE, wintypes.UINT]
    k.CloseHandle.argtypes = [wintypes.HANDLE]
    handle = k.OpenProcess(0x1000 | 0x0001, False, proc.pid)
    if not handle:
        if proc.is_running():
            raise OSError("Cannot open the verified helper.")
        return
    try:
        times = [wintypes.FILETIME() for _ in range(4)]
        if not k.GetProcessTimes(handle, *(ctypes.byref(t) for t in times)):
            raise OSError("Cannot verify the helper's creation time.")
        ticks = (times[0].dwHighDateTime << 32) | times[0].dwLowDateTime
        if abs((ticks - 116444736000000000) / 10_000_000 - proc.create_time()) > 0.000001:
            raise RuntimeError("The helper PID now belongs to a different process.")
        if not k.TerminateProcess(handle, 0) and proc.is_running():
            raise OSError("Windows refused to release the helper.")
    finally:
        k.CloseHandle(handle)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("repo", type=Path)
    parser.add_argument("worktree", type=Path)
    parser.add_argument("home", type=Path)
    parser.add_argument("thread")
    parser.add_argument("rollout", type=Path)
    parser.add_argument("size", type=int)
    parser.add_argument("mtime", type=int)
    parser.add_argument("--inspect", action="store_true")
    a = parser.parse_args()
    folder = canonical(a.worktree)
    if Path(folder).parent not in [Path(canonical(a.repo / prefix / "wt")) for prefix in (".entomatical", ".entomatical-speech")]:
        raise RuntimeError("The folder is outside this board's worktree directory.")
    # A Git worktree can have been removed between attempts.
    if not os.path.isdir(folder):
        return
    codex = shutil.which("codex.exe" if os.name == "nt" else "codex")
    if not codex:
        raise RuntimeError("Codex is unavailable for identifying its configured helpers.")
    result = subprocess.run([codex, "mcp", "list", "--json"], cwd=a.home, capture_output=True,
                            env={**os.environ, "CODEX_HOME": str(a.home)}, timeout=15, check=True)
    servers = [(s["name"], t["command"], t.get("args", [])) for s in json.loads(result.stdout)
               if (t := s.get("transport", {})).get("type") == "stdio" and not t.get("cwd") and s.get("enabled", True)]
    groups = owned_groups(folder, servers)
    if not groups:
        return
    db = sqlite3.connect((a.home / "state_5.sqlite").resolve().as_uri() + "?mode=ro", uri=True)
    def verify():
        confirm_thread(db, a.thread, folder, a.rollout, (a.size, a.mtime))
    verify()
    for name, parent, root, members, local in groups:
        if a.inspect:
            print(f"{name or 'bundled node_repl'}: " + ", ".join(str(p.pid) for p in members))
            continue
        for p in reversed(members):
            try:
                if not p.is_running():
                    continue
                verify()
                if not parent.is_running():
                    raise RuntimeError("A helper changed ownership during cleanup.")
                root_alive = True
                try:
                    if root.parent() != parent:
                        raise RuntimeError("A helper changed ownership during cleanup.")
                except (NoSuchProcess, ZombieProcess):
                    root_alive = False
                if p == root:
                    if not root_alive:
                        continue
                    if p in local and not at_folder(p, folder):
                        raise RuntimeError("A helper changed ownership during cleanup.")
                    if name is None and (root.children() or not codex_server(parent, codex) or not bundled_repl(parent, root)):
                        raise RuntimeError("A bundled Codex helper changed ownership during cleanup.")
                else:
                    if (root_alive and root not in p.parents()) or not at_folder(p, folder):
                        raise RuntimeError("A helper changed ownership during cleanup.")
                end(p)
            except (NoSuchProcess, ZombieProcess, ProcessLookupError):
                pass
        _, alive = wait_procs(members, timeout=3)
        if alive:
            raise RuntimeError("A Codex helper is still running.")
    if not a.inspect and owned_groups(folder, servers):
        raise RuntimeError("Codex started another helper during cleanup.")


if __name__ == "__main__":
    try:
        main()
    except (RuntimeError, OSError, sqlite3.Error, ProcError, subprocess.SubprocessError, ValueError, KeyError) as error:
        # CLI output and process command lines may include private settings.
        print(str(error) if isinstance(error, RuntimeError) else "Could not verify or release Codex helpers (" + type(error).__name__ + ").", file=sys.stderr)
        sys.exit(1)
