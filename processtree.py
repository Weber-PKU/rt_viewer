"""A program together with everything that it starts, so that all of it can be ended at once.

On Linux that is a process group. On Windows it is a job object: Git Bash starts programs in a way that leaves no trace of who started
them, so ending the tree by its parents would leave ssh and tar at work.
"""
from __future__ import annotations

import contextlib
import os
import signal
import subprocess

SUSPENDED = 0x00000004


def start(words: list[str], **how) -> subprocess.Popen:
    """subprocess.Popen(words, **how), of which end() ends everything."""
    if os.name != "nt":
        return subprocess.Popen(words, start_new_session=True, **how)
    import ctypes
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.CreateJobObjectW.restype = ctypes.c_void_p
    process = subprocess.Popen(words, creationflags=SUSPENDED | subprocess.CREATE_NEW_PROCESS_GROUP, **how)    # it waits until it is in the job
    handle, process.job = ctypes.c_void_p(int(process._handle)), ctypes.c_void_p(kernel.CreateJobObjectW(None, None))
    kernel.AssignProcessToJobObject(process.job, handle)
    ctypes.WinDLL("ntdll").NtResumeProcess(handle)
    return process


def end(process: subprocess.Popen) -> None:
    if os.name != "nt":
        with contextlib.suppress(ProcessLookupError):
            os.killpg(process.pid, signal.SIGKILL)
        return
    import ctypes
    ctypes.WinDLL("kernel32").TerminateJobObject(process.job, 1)


def forget(process: subprocess.Popen) -> None:
    """After the process has ended: give back what start() took."""
    if os.name == "nt":
        import ctypes
        ctypes.WinDLL("kernel32").CloseHandle(process.job)
