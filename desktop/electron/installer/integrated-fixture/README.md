# Additional native fixture proposal (not product code)

Run only on an approved, disposable GitHub-hosted **native** runner. This is a supplement to immutable installer install/upgrade/launch checks, not their replacement and **not** an installed-package end-to-end business test: it uses the unmodified, SHA-verified official Electron 45.8.2 binary, a test-only BrowserWindow lifecycle, the candidate's original UI, preload policy, local server and vault, a real OS safeStorage backend and the original server's injectable *in-process synthetic* provider. It never launches the installed product, changes its login/profile, exposes a debug endpoint, opens a real official page, replaces DNS, or performs real communications, charges, account writes or external network calls. Supply the already-downloaded official runtime ZIP from the existing native verification step; this fixture does not download.

Example (native hosted runner, from repository root):

```bash
python3 /path/vault-integrated-ci-proposal/run.py \
  --source . \
  --manifest candidate/Xiaosi-AgentPhone-1.2.0-Mac-Apple-Silicon.pkg.json \
  --runtime-zip "$RUNNER_TEMP/electron-v45.8.2-darwin-arm64.zip"
```

Windows use `python`, the corresponding immutable MSI manifest and official matching architecture runtime ZIP. The driver verifies all 11 frozen source file hashes, version, runtime ZIP and architecture. Every freshly launched Electron process also verifies 11 source hashes and its official version. The temporary isolated profile is reused across three complete, separate process launches, then discarded:

1. **Enter/save**: original UI shows secure remember selected, enters a random fake canary, clicks Connect, validates through the in-process read-only provider, verifies live synced UI and one synthetic line, verifies ciphertext present and not containing the plaintext canary, and clicks the original Exit button.
2. **Restore/forget**: second process has only the SHA-256 comparison digest, not the fake key, and performs no UI action until original UI autonomously verifies the exact key from OS-protected storage and renders a live synthetic line. It then clicks the original Disconnect and forget button, verifies login view/masked cleared state, no provider calls from forget, and no saved ciphertext. Clicks Exit and waits for actual loopback server/process shutdown.
3. **Forgotten restart**: third process has no ciphertext and must stay at initial connection form, with no saved-key restore option and zero provider calls, after normal UI startup/focus settle. It clicks Exit and exits.

Provider rejects every non-GET, unknown path, wrong canary, and any provider request in the third phase; no network-capable implementation is supplied. Browser policy allows only the local app. Neither synthetic plaintext nor comparison digest appears in emitted phase receipts; digest is temporary local process coordination only. All phases require the real OS store's availability; denied/locked/native failure is a failure, never substituted with mock or plaintext. A Mac Keychain prompt on a runner should be treated as a timeout/failure, not bypassed.

Read-only source manifest verification (any platform; **not** a native test):
```bash
python3 /path/vault-integrated-ci-proposal/run.py --source . --manifest path/to/frozen.pkg.json --verify-only
```

A passing extra fixture does not demonstrate the installed binary's specific identity, ad hoc signature trust, user Keychain prompt policy, real AgentPhone API compatibility, hardware-dependent behavior on non-tested platforms, or successful public release. Production installer and direct OS vault receipts remain separately required; no app source or workflow files are changed by this proposal.


Native stage diagnostics are a fixed label allowlist (entry / ready registration / ready / OS probe / seal / read / write / renderer / forget / quit). The ESM entry registers app.whenReady().then(...) without top-level await, then completes immediately. The driver drains both output pipes in bounded chunks, emits only known labels, and also reads a 4 KiB-capped phase-only ledger in the disposable temp directory, for detached Windows GUI processes with no inherited stdout. On failure or timeout it reports the last observed stage without exposing the synthetic key, comparison digest, paths, environment, raw Chromium diagnostics, or arbitrary stdout/stderr. The timeout is unchanged.
