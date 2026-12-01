# Project checks

The board reads `workflows/checks.json` from the project where a card runs. Each entry names a shell command, its purpose and its expected duration in minutes. Reference a check in a completion condition with `[check: build]`.

The catalogue in this checkout can compile Entomatical and inspect its packages. Use the Windows wrapper check on Windows.
