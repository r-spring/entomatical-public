"""End verified card helpers by pidfd. Called only for cwd holders found by an ordinary Linux Finish."""
import json
import os
from pathlib import Path
import select
import signal
import sys
import time
from contextlib import ExitStack


def stat_fields(proc):
    parts = (proc / "stat").read_bytes().rsplit(b") ", 1)
    if len(parts) < 2:
        raise ProcessLookupError(f"malformed stat for {proc}")
    fields = parts[1].split()
    if len(fields) < 20:
        raise ProcessLookupError(f"truncated stat for {proc}")
    return fields


def release(repo, folder, task, thread, candidates):
    # Never follow a redirected card folder or a symlinked .entomatical/wt into another checkout.
    repo_real = repo.resolve(strict=True)
    wt_real = [p for p in (repo_real / ".entomatical/wt", repo_real / ".entomatical-speech/wt") if p.exists()]
    if not any(folder.parent == p or (not folder.parent.is_symlink() and folder.parent.resolve(strict=True) == p.resolve(strict=True)) for p in (repo / ".entomatical/wt", repo / ".entomatical-speech/wt", *wt_real)):
        raise ValueError("The folder is outside this board's worktree directory.")
    expected = repo_real / (folder.resolve(strict=True).relative_to(repo_real) if folder.parent.resolve(strict=True) != folder.parent else folder.relative_to(repo))
    original = expected.lstat()

    protected = {1}
    pid = os.getpid()
    while pid > 1 and pid not in protected:
        protected.add(pid)
        try:
            pid = int(stat_fields(Path(f"/proc/{pid}"))[1])
        except (FileNotFoundError, ProcessLookupError, PermissionError, ValueError):
            break

    def owned(pid, started, descendant):
        if folder.resolve(strict=True) != expected or not os.path.samestat(original, folder.lstat()):
            raise ValueError("The card's worktree folder changed during helper cleanup.")
        proc = Path(f"/proc/{pid}")
        fields = stat_fields(proc)
        if pid in protected or fields[19] != started.encode():
            return False
        link = os.readlink(proc / "cwd")
        # A working folder deleted under the process reads "<folder> (deleted)"; it cannot be opened, so only its text is compared.
        deleted = link.endswith(" (deleted)")
        cwd = Path(link.removesuffix(" (deleted)"))
        if not cwd.is_relative_to(expected) or (not deleted and not os.path.samefile(cwd, proc / "cwd")):
            return False
        uid = next((line for line in (proc / "status").read_bytes().splitlines() if line.startswith(b"Uid:")), None)
        if uid is None:
            return False
        uid_parts = uid.split()
        if len(uid_parts) < 3 or int(uid_parts[2]) != os.geteuid():
            return False
        exe = Path(os.readlink(proc / "exe").removesuffix(" (deleted)")).name
        argv = (proc / "cmdline").read_bytes().split(b"\0")
        if (exe in ("code", "code-insiders", "codium", "electron") or (exe == "codex" and b"app-server" in argv)
                or (exe == "git" and int(fields[1]) == os.getppid())):
            return False
        env = dict(entry.split(b"=", 1) for entry in (proc / "environ").read_bytes().split(b"\0") if b"=" in entry)
        card, project, conversation = (env.get(key) for key in (b"ENTOMATICAL_TASK", b"ENTOMATICAL_REPO", b"CODEX_THREAD_ID"))
        if ((card and card != os.fsencode(task)) or (project and project != os.fsencode(repo))
                or (thread and conversation and conversation != os.fsencode(thread))):
            return False
        return descendant or (card == os.fsencode(task) and project == os.fsencode(repo)) or (thread and conversation == os.fsencode(thread))

    ended, waiting = [], {}
    poll = select.poll()
    with ExitStack() as handles:
        for entry in candidates:
            number, started, descendant = entry.split(":")
            pid = int(number)
            try:
                fd = os.pidfd_open(pid)
                handles.callback(os.close, fd)
                if not owned(pid, started, descendant == "1"):
                    continue
                signal.pidfd_send_signal(fd, signal.SIGTERM)
                waiting[fd] = (pid, started, descendant == "1")
                poll.register(fd, select.POLLIN)
            except (FileNotFoundError, ProcessLookupError, PermissionError, OSError):
                # OSError: a kernel before 5.3 has no pidfd_open (ENOSYS). The independent cwd scan still reports anything left in the worktree.
                continue

        def wait_for_exit():
            deadline = time.monotonic() + 1
            while waiting and (remaining := deadline - time.monotonic()) > 0:
                for fd, _event in poll.poll(remaining * 1000):
                    ended.append(waiting.pop(fd)[0])
                    poll.unregister(fd)

        wait_for_exit()
        for fd, identity in waiting.items():
            try:
                if owned(*identity):
                    signal.pidfd_send_signal(fd, signal.SIGKILL)
            except (FileNotFoundError, ProcessLookupError, PermissionError):
                pass
        wait_for_exit()
    return ended


if __name__ == "__main__":
    repo, folder, task, thread, *candidates = sys.argv[1:]
    print(json.dumps(release(Path(repo), Path(folder), task, thread, candidates)))
