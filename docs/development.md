# Build Entomatical from source

From the release checkout, install a recent Node.js with npm and run `npm ci` followed by `npm run build`. TypeScript writes the extension to `out/`.

On Linux x64, run `npm run package:linux`. On Windows x64, install PowerShell 7 and the .NET Framework C# compiler, then run `npm run package:windows`. The Windows build compiles the launcher and microphone recorder before packaging. Packaging uses the pinned VSCE version and checks the compiled code, bundled helpers, terminal dependencies and platform-specific files.

Run `npm run vsix-check -- dist/entomatical-linux.vsix --os linux --list` to inspect the Linux archive. For Windows, use `dist/entomatical-windows.vsix --os windows --list`. In the editor, run **Extensions: Install from VSIX…** to install the inspected archive.
