# TachyonPulse — Compatibility Audit (Day 1, 11 Dec 2026)

This audit records what was checked, what was verified, and what is still open. Nothing here is marked as working unless it was actually run.

## Verified so far

| Item | Result | Evidence |
|---|---|---|
| Project folder | Empty; not a git repository as seen from the working sandbox | `ls -la` on the mounted `TachyonPulse` folder returned no files |
| Sandbox OS | Ubuntu 22.04.5 LTS, x86_64 | `/etc/os-release`, `uname -m` |
| Sandbox Python | 3.10.12 only | `python3 --version`; `python3.13`/`3.14`/`3.15` not found |

The sandbox is not the target machine. External PID attachment must be tested on the development machine, which is Windows 11 Home (10.0.26300).

## Not yet verified (must be checked on the Windows machine)

| Item | Why it matters | How to check (PowerShell) |
|---|---|---|
| Python 3.15 build present | Required by the brief | `py -0p` then `py -3.15 --version` |
| Tachyon profiler API present and its invocation | Core of Module A | Inspect `py -3.15 -c "import sys; print(sys.version)"` and the stdlib for the Tachyon module |
| External PID attachment on Windows | Brief does not specify OS; attach may require elevation | Start a dummy Python process, then attempt attach with the verified API |
| `sys.monitoring` event coverage | Needed for blocker detection (Module B) | `py -3.15 -c "import sys; print(sys.monitoring)"` and list available events |
| Frame-pointer / async-aware stack features | Needed for `--async-aware` | Confirm against the Python 3.15 docs/build |
| Rust toolchain need | Only if the compiler path requires it | Decide after the sample format is defined (Day 9) |
| Git remote and branch state | Two commits exist per the brief, not visible here | `git log --oneline -5`, `git remote -v`, `git branch` |

## Open risks

1. If Python 3.15 or the Tachyon API is not available on Windows, the plan says to stop and ask the mentor, not to substitute another profiler (`py-spy`, `cProfile`, `yappi`). Record the evidence and raise it.
2. If external attach is not possible on Windows, a supported Linux/WSL target environment may be needed. This is a question for the mentor.
3. The under-2% overhead target is unmeasured and must not be claimed without benchmark data.

## Status

Day 1 documentation is in progress. The checks above remain open until run on the Windows machine.
