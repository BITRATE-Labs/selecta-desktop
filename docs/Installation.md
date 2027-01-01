# Selecta on Windows

Download **Selecta-<version>-x64-Setup.exe** or the portable **Selecta-win-x64.zip** from the [latest release](https://github.com/BITRATE-Labs/selecta-desktop/releases/latest). Compare its hash with **SHA256SUMS** on the same page. Then open **Start → Selecta**. The installed copy opens on your own [music library](Rekordbox.md).

## Which copy am I using?

Upgrading an earlier installation? Close the player and its tools first. Setup checks the registered installation and moves the existing Data folder as a unit. It refuses to merge two different profiles. On first launch the desktop imports the WebView settings it recognizes. The portable ZIP never imports the installed profile.

| Launch | Library, mappings, settings and recordings |
| --- | --- |
| Start menu or installed Selecta.exe | `%LOCALAPPDATA%\Selecta\Data` |
| Selecta.exe from an extracted ZIP | `Data` beside that copy |
| Automated test with `--lab` | The explicit test directory, including its own WebView files |

An in-place upgrade of the Start menu copy keeps the same profile, including playlists, cues, deck preferences, layout, MIDI mappings and recordings. Decks start stopped. Audio inputs stay disarmed until you enable them. Each portable folder has a separate profile. Changes made in a preview stay there and never merge into the installed copy automatically.

The Windows installer writes to `%LOCALAPPDATA%\Programs\Selecta` for the current account. It adds a Start menu shortcut and a Windows Installed apps entry. It leaves the first launch to you. The program requires Windows x64 and the WebView2 Runtime. Windows may show an unknown publisher because Setup has no Authenticode certificate. The update channel verifies releases separately with Ed25519. Review [how updates work](Versions.md) under **Help → About Selecta**.

Keep the contents of the installed program folder together. Back up the personal **Data** directory while the app is closed. Keep your original music separately. A replay needs the same audio to recreate the sound.

## Install again or remove

Finish recording, leave your room and close Selecta and its tools. For an installable release, run the matching **Selecta** setup program. A portable preview runs directly from its extracted folder. Setup can upgrade a recognized older install in place. Once the new version is in place, it removes the previous program folder and any older **Selecta.before-** folders beside it. A folder that contains a **Data** folder or a link stays. If Windows still holds a file, the rest of that folder goes the next time you start Selecta or run Setup. The Start menu shortcut continues to open the current version. Your personal library stays in the same location.

Setup stops if the app is busy, an unrecognized path is occupied, or that version or a newer one is already installed. To remove the current program use **Settings → Apps → Installed apps → Selecta → Uninstall**. This also removes the versions Selecta has updated itself to. It keeps your personal data.

## Verify a build

Run **Verify.ps1** inside the program folder in PowerShell. It checks the packaged files against the local SHA-256 list. A hash comparison can detect changed files. It cannot authenticate a publisher.

For a developer rehearsal, build a package under `work/<name>`. Run `./Scripts/installer.ps1 -Trial <name> -Rehearsal <new-folder>` and then `./Scripts/verify-install.ps1 -Trial <name> -Rehearsal <new-folder>`. This variant puts its shortcut and program under the project, checks the files and shortcut, and rehearses removal with an unrelated file present. `./Tests/installer-leftovers.ps1 -Run <new-folder>` checks with stand-in programs that earlier versions go and everything else stays. Without **-Rehearsal**, the verification script checks the installed program and shortcut without launching it.
