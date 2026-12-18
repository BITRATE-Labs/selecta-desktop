# Selecta

Selecta is a DJ app for Windows with two or four decks.
Play from your own music folders or Rekordbox collection.
Go back to back with a friend over the internet, each playing tracks from your own library.

![Selecta on Windows with four decks and an empty library](Design/selecta.png)

## Download

Get the latest version from [GitHub releases](https://github.com/BITRATE-Labs/selecta-desktop/releases/latest). Choose **Selecta-<version>-x64-Setup.exe** to install it, or **Selecta-win-x64.zip** for a portable copy.

Requires Windows 10 or 11 (x64).

### "Windows protected your PC"

Selecta is not code-signed yet, so Windows shows **Windows protected your PC** and an unknown publisher the first time you run the installer. To continue, choose **More info → Run anyway**.

To check that the download is the one we published, compare its SHA-256 hash with the **SHA256SUMS** file on the same release page. In PowerShell:

```powershell
Get-FileHash .\Selecta-0.7.0-x64-Setup.exe -Algorithm SHA256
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
