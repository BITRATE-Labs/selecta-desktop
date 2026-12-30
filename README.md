# Selecta

DJ on Windows or [open Selecta in your browser](https://selecta.basicbit.net/app).
Play solo or go back to back online. In a shared room, you can see each other’s
waveforms, build a playlist together, and take turns on the same decks.

![Selecta on Windows with four decks and an empty library](Design/selecta.png)

## Download

Get the latest version from [GitHub releases](https://github.com/BITRATE-Labs/selecta-desktop/releases/latest). Choose **Selecta-<version>-x64-Setup.exe** to install it, or **Selecta-win-x64.zip** for a portable copy.

Requires Windows 10 or 11 (x64).

The Windows app supports up to eight decks. Load music from your folders or
import your Rekordbox collection.

### "Windows protected your PC"

Selecta is not code-signed yet, so Windows shows **Windows protected your PC** and an unknown publisher the first time you run the installer. To continue, choose **More info → Run anyway**.

To check that the download is the one we published, compare its SHA-256 hash with the **SHA256SUMS** file on the same release page. In PowerShell:

```powershell
Get-FileHash .\Selecta-*-x64-Setup.exe -Algorithm SHA256
```

The hash it prints should match the line for that file. Once installed, Selecta checks the signature of every update before it installs one.

## Help

Report problems or ask questions in [GitHub Issues](https://github.com/BITRATE-Labs/selecta-desktop/issues). **Help → Diagnostics → Review report** saves a report you can attach. Nothing is sent automatically.

## Read more

- [Manual](docs/manual.md)
- [B2B rooms](docs/Rooms.md)
- [Privacy](docs/Privacy.md)
- [Installation and updates](docs/Installation.md)
- [Build on Windows](docs/BUILD.md) · [Credits](docs/ORIGINS.md) · [License](LICENSE)
- [Test a fresh profile](docs/BUILD.md#test-the-first-launch) · [Connect a local agent](docs/Agent-control.md#mcp-server)
