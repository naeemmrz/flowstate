# Windows installer: signing and the SmartScreen prompt

The installer is not code-signed, so Windows shows "Windows protected your PC" (SmartScreen) or
"unknown publisher". That prompt cannot be removed by configuration; it goes away only when the
installer carries a signature from a certificate Windows trusts. A self-signed certificate does not
help: it is trusted only on the machine that created it.

Until then, per-user install (the installer's default: no administrator rights, installs to
`%LOCALAPPDATA%\FlowState`) keeps the prompts to a minimum. On first run choose **More info**, then
**Run anyway**. If a file was downloaded in a browser, right-click it, choose Properties and tick
**Unblock** first.

## Getting a trusted signature

| Option | Notes |
|---|---|
| Azure Artifact Signing (formerly Trusted Signing) | About USD 10 a month. Organisations in the UK, EU, USA and Canada; individuals only in the USA and Canada. Needs an Azure subscription and identity validation of the organisation. Works from Linux with `trusted-signing-cli`. |
| Certificate from a commercial authority (OV or EV) | Roughly USD 200-600 a year; the private key lives on a hardware token or the authority's cloud service. EV gives instant SmartScreen reputation. |
| SignPath Foundation | Free for open-source projects, but the repository must be public. |

## Signing a build

Build as usual (`scripts/build-windows-local.sh`), then on a machine with internet:

```bash
SIGN_PFX=cert.pfx SIGN_PFX_PASSWORD=... scripts/sign-windows.sh target/x86_64-pc-windows-msvc/release/bundle/nsis/FlowState_<version>_x64-setup.exe
```

or set `AZURE_ENDPOINT`, `AZURE_ACCOUNT`, `AZURE_PROFILE` for Azure Artifact Signing. Upload the signed file to the release.
