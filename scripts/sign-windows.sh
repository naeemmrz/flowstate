#!/usr/bin/env bash
# Sign a built Windows installer. Needs internet for the timestamp (run on the login node, after
# the build). Without a trusted code-signing certificate the installer stays unsigned, and Windows
# SmartScreen warns about an unknown publisher: see docs/engineering/windows-signing.md.
#
#   scripts/sign-windows.sh <installer.exe>
#
# Either a certificate file:      SIGN_PFX=/path/cert.pfx SIGN_PFX_PASSWORD=... (needs osslsigncode)
# or Azure Artifact Signing:      AZURE_ENDPOINT=https://eus.codesigning.azure.net AZURE_ACCOUNT=<account>
#                                 AZURE_PROFILE=<profile> (needs trusted-signing-cli and the usual AZURE_* login variables)
set -euo pipefail
exe="${1:?usage: sign-windows.sh <installer.exe>}"
if [ -n "${SIGN_PFX:-}" ]; then
  command -v osslsigncode >/dev/null || { echo "osslsigncode not found (conda install -c conda-forge osslsigncode)"; exit 1; }
  osslsigncode sign -pkcs12 "$SIGN_PFX" -pass "${SIGN_PFX_PASSWORD:-}" -h sha256 \
    -n FlowState -ts http://timestamp.digicert.com -in "$exe" -out "$exe.signed"
  mv "$exe.signed" "$exe"
elif [ -n "${AZURE_ACCOUNT:-}" ]; then
  trusted-signing-cli -e "${AZURE_ENDPOINT:?}" -a "$AZURE_ACCOUNT" -c "${AZURE_PROFILE:?}" -d FlowState "$exe"
else
  echo "No signing credentials set (SIGN_PFX or AZURE_ACCOUNT): leaving $exe unsigned."; exit 2
fi
echo "signed: $exe"
