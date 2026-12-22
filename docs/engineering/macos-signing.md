# macOS app: signing and the security warning

macOS refuses downloaded apps that Apple has not notarised. No setting in the app changes that. The
warning goes away only when the app is signed with a *Developer ID Application* certificate and
notarised, which needs a paid Apple Developer Program membership; a free Apple account cannot do it.

Version 1.0.0 has no signature over the app bundle at all, which macOS may report as "damaged".
Later builds are signed ad hoc (`signingIdentity: "-"` in `tauri.conf.json`). That makes the bundle
valid but does not remove the warning.

## Until then

After dragging the app to Applications, run once in Terminal:

```bash
xattr -dr com.apple.quarantine /Applications/FlowState.app
```

This removes the "downloaded" mark from this one app. Do it only for a file from the Releases page
whose SHA-256 matches `SHA256SUMS.txt`.

## Getting notarised

| Option | Notes |
|---|---|
| Membership of an organisation | USD 99 a year. Apple waives it for non-profit organisations, accredited educational institutions and government bodies that distribute only free apps. A university may already have one: ask its IT or software office. |
| Membership of an individual | USD 99 a year, no waiver. The person's name is shown as the developer. |

On a Mac with the certificate in its keychain, Tauri signs and notarises during the build:

```bash
export APPLE_SIGNING_IDENTITY="Developer ID Application: <name> (<team id>)"
export APPLE_API_ISSUER=... APPLE_API_KEY=... APPLE_API_KEY_PATH=/path/to/AuthKey.p8
cargo tauri build --target universal-apple-darwin -- --profile desktop
```

Keep the certificate and the key out of the repository. Check the result on another Mac:
`spctl -a -vv /Applications/FlowState.app` should say `source=Notarized Developer ID`.
See [Tauri's guide](https://v2.tauri.app/distribute/sign/macos/) and
[Apple's fee waiver](https://developer.apple.com/support/fee-waiver).
