# Sign Junban’s bundled plugins

Only the release owner runs this procedure, from a private terminal on a trusted Linux x86_64 host. CI, contributors and assistants use public artifacts or disposable rehearsal keys, never the real archive, passphrase or seeds.

## Choose an operation

- Run `scripts/plugin-signing/resign.sh` for routine updates. It checks both keys against the current catalog before signing. Keeping the same publisher lets an operator replace an installed package without uninstalling it and losing plugin settings. New grants and explicit enablement are still required.
- Run `scripts/plugin-signing/rotate.sh` for the first transition from one-time keys, or after loss or suspected compromise. All three packages get a new publisher. Warn users before release: after upgrading the app, old installed copies no longer run in default Restricted Mode, and switching publishers requires uninstall/reinstall, which deletes plugin data. An unchanged Junban installation is unaffected.

## Prepare the host

1. Obtain the focused security review and rehearse with disposable keys in a separate worktree. Commit the reviewed candidate inputs, including intentional changes to the retained TypeScript component and provenance. Start in a clean worktree.
2. Install GnuPG, GNU coreutils, util-linux, Bash, Python 3.10+, and the pinned toolchains from CI. The frontend Node version is in `.node-version`; `JUNBAN_REFERENCE_JS_PATH` must select guest Node 24.13.1 and npm 11.18.0. Preinstall Rust 1.93.0 with target `wasm32-wasip2` and prepopulate the reviewed Rust, npm and pnpm dependency caches. Do not use shared Cargo target directories. If your host limits heavy builds through a synchronous command runner, set `JUNBAN_BUILD_RUNNER` to its absolute executable path. It runs only the key-free build phases; run the signing script directly from the terminal.
3. Use a trusted, unrecorded terminal. Close other terminals, IDEs and AI assistants (including omp and Claude). Do not hibernate, take memory snapshots, or run untrusted processes on the signing account. Plaintext exists briefly in a private directory on `/dev/shm`, which must be tmpfs. Its permissions do not protect against other processes running as you. With active swap, use encrypted swap or consider `sudo swapoff -a` yourself **only** if the host has sufficient memory. The script does not run sudo or change swap.
4. Set `JUNBAN_PLUGIN_KEY_ARCHIVE` to an absolute owner-controlled path outside Git, or use `$HOME/junban-plugin-signing-keys.gpg`. For rotation choose an unused path. Generate a passphrase in your password manager: **at least six random Diceware words or twenty random characters**. Type it only into GnuPG’s terminal prompt. The shell does not read it or measure its length.

## Run and verify

Run the chosen script. It removes stale, owner-private signing directories, prepares dependencies and tools, and compares two independent Rust guest builds. TypeScript is checked structurally against its reviewed retained bytes. The script refuses to open the keys if any process from preparation is still alive, even a detached child. Stop any reported processes before retrying. At `READY`, confirm the host checklist or abort. Ctrl-C interrupts the ceremony; wait for cleanup and the final message before starting another run.

The release signer creates all three packages and signs their index. On rotation GnuPG seals and round-trips the two seeds together with AES256 and salted, iterated SHA512 S2K. No build or package installation takes place while plaintext is present. After the wipe the local matrix builds the final server because it embeds the **new** signed public files, then exercises the plugins. Only on success does rotation publish the archive without overwriting an existing file. The script copies the public outputs back, compares every published file and live pin, and runs the public artifact checker again **in the destination checkout**. `PASS` means these local checks succeeded; it is not permission to merge. Review and commit the public changes and require canonical Linux exact-reference CI to pass on that exact commit before merging.

## Keep the archive and passphrase separate

- **Encrypted archive:** verify its printed SHA-256 on two independent copies: one USB/external drive and either a second drive or a separate personal cloud folder. Never attach it to the password manager or store a passphrase on either drive or in that folder. Remove the working encrypted copy after checking both backups.
- **Passphrase:** keep it in the password manager and on paper physically away from the drives. The paper copy must not accompany an archive copy.
- If **either** the archive or passphrase is lost or suspected compromised, stop signing, notify affected users and arrange a reviewed rotation of both keys to a new archive and passphrase. Do not bypass verification or continue signing with a suspect key.

## Recover a failed run

Do not commit or distribute partial output. Before publication, failure normally leaves the checkout unchanged; correct the error and rerun the same operation. If interrupted, start from a private terminal; the next run removes stale signing directories. Inspect any temporary **ciphertext**, not plaintext seeds, before discarding an abandoned file.

If copying or destination verification fails, keep the encrypted archive and the verified **public** stage named in the output. Run the exact recovery command printed by the script: it checks the original commit, verifies the stage, republishes to that checkout, compares all outputs, and verifies the published registry. Review the diff and remove the temporary stage only after success. If the terminal was interrupted after publication began, the stage is under `.cache/plugin-ceremony.*` in that checkout: use only the reviewed stage for that commit with a passing `target/phase7-reference-matrix/result.json`, and perform the same verification before accepting its outputs.

Rotation never overwrites an existing archive. If its public keys were successfully published and committed, point `resign.sh` at that archive for the next update. If rotation was interrupted before the keys were committed, recover from the matching public stage first; re-signing correctly refuses an archive that does not match the current public keys. If that stage is lost or cannot be trusted, abandon the unpublished rotation, return to a clean reviewed candidate, choose a **new unused** archive path, and repeat rotation. Do not delete or rename an existing production archive merely to bypass the overwrite check.
