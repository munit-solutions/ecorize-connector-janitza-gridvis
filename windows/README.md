# ecorize connector for Janitza GridVis on Windows

The connector sends measurement data from Janitza GridVis to ecorize. It runs as the Windows service _ecorize connector - Janitza GridVis_ and only makes outgoing connections:

- to ecorize (`ECORIZE_URL`, HTTPS)
- to the GridVis server (`GRIDVIS_URL`)

Everything it needs is in this folder, including Node.js. Nothing else has to be installed.

## Requirements

- Windows Server 2016 or newer, 64-bit
- An account with administrator rights
- The API key that ecorize shows once, when the connector is created
- PowerShell may run scripts that aren't signed. If a Group Policy sets the execution policy, the scripts can't be allowed for one PowerShell window as in the steps below. `Get-ExecutionPolicy -List` shows it as `MachinePolicy` or `UserPolicy`. Then the Group Policy has to allow the scripts on this server.

## Install

1. Unblock the downloaded zip, so Windows runs the scripts in it. In PowerShell:

   ```powershell
   Unblock-File .\ecorize-connector-janitza-gridvis-<version>-windows-x64.zip
   ```

2. Extract the zip to any folder, for example your downloads.
3. Open PowerShell as administrator in the extracted folder and run:

   ```powershell
   Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass
   .\install.ps1
   ```

   The first line allows the scripts of the connector, which aren't signed, to run in this PowerShell window only. This copies the connector to `ecorize\connector-janitza-gridvis` in Program Files, usually `C:\Program Files`, and creates its settings file `.env` there. The script shows where.

4. Fill in the settings in `.env` (see [Settings](#settings)). Open it with an editor started as administrator, for example `notepad "$env:ProgramW6432\ecorize\connector-janitza-gridvis\.env"` in the PowerShell from step 3.
5. Run `.\install.ps1` again. It registers and starts the Windows service and shows the last lines of its logs.
6. Check in ecorize that the connector is connected.

## Settings

| Setting            | Value                                                                                                                                                                                                                             |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ECORIZE_URL`      | `https://api.ecorize.com`                                                                                                                                                                                                         |
| `ECORIZE_API_KEY`  | The API key shown in ecorize when the connector was created                                                                                                                                                                       |
| `GRIDVIS_URL`      | The address of the GridVis server, as seen from this server                                                                                                                                                                       |
| `GRIDVIS_USERNAME` | The GridVis user, if GridVis requires a login                                                                                                                                                                                     |
| `GRIDVIS_PASSWORD` | The password of that user                                                                                                                                                                                                         |
| `LOG_LEVEL`        | Optional: `info` by default. `debug` for more details in the logs. `trace` for everything the connector sends and receives, without passwords and API keys: only while reproducing a problem, as it fills the logs within minutes |
| `LOG_FORMAT`       | Optional: `json` if the logs are collected by a log aggregator, for example                                                                                                                                                       |

Restart the service after changing the settings:

```powershell
Restart-Service ecorize-connector-janitza-gridvis
```

Only administrators and the service can read `.env`, because it contains the API key and the GridVis password.

The connector trusts the certificates in the Windows certificate store. If GridVis uses a certificate from your own certificate authority, add that authority to the trusted root certification authorities of the computer.

## Update

1. Take a checkpoint of the virtual machine, if the connector runs on one, so you can go back if something goes wrong.
2. Unblock and extract the zip of the new version, as for the installation.
3. Open PowerShell as administrator in the extracted folder and run:

   ```powershell
   Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass
   .\install.ps1
   ```

   It stops the service, replaces the connector, keeps the settings and logs, and starts the service again.

4. Check in ecorize that the connector is connected and shows the new version. Afterwards, delete the checkpoint.

## Status and logs

- The service is called _ecorize connector - Janitza GridVis_ in the Windows services. It starts with Windows and restarts by itself if the connector stops because of an error.
- Its logs are in the `logs` folder of the installation folder:
  - `ecorize-connector-janitza-gridvis.out.log`: what the connector does
  - `ecorize-connector-janitza-gridvis.err.log`: errors that stopped it
  - `ecorize-connector-janitza-gridvis.wrapper.log`: starting and stopping of the service

  They are rotated at 10 MB, keeping the last 5 files.

## Uninstall

Open PowerShell as administrator in the installation folder and run:

```powershell
Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass
.\uninstall.ps1
```

It removes the Windows service and keeps the installation folder with the settings and logs, which you can delete afterwards.

## Licenses

The `licenses` folder contains the licenses of the included Node.js and of WinSW, which runs the connector as a Windows service.
