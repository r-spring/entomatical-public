# Build Entomatical from source

From the release checkout, install a recent Node.js with npm and run `npm ci` followed by `npm run build`. TypeScript writes the extension to `out/`.

Entomatical ships as one universal package for Windows x64 and Linux x64. To build it, install PowerShell 7 and the .NET Framework C# compiler on Windows x64, then run `npm run package`. The build compiles the Windows launcher and microphone recorder, then packages them with the terminal binaries for both systems into `dist/entomatical.vsix`. Packaging uses the pinned VSCE version and checks the compiled code, bundled helpers, terminal dependencies and both systems' native files.

Run `npm run vsix-check -- dist/entomatical.vsix --list` to inspect the archive. In the editor, run **Extensions: Install from VSIX…** to install the inspected archive.
