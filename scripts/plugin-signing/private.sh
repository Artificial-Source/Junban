#!/usr/bin/env bash
# Called only from ceremony.sh, with a clean environment and an already-built signer.
set +x +v
set -euo pipefail
umask 077
ulimit -c 0
mode=$1 private=$2 archive=$3 sealed=$4
[[ -t 0 && -t 1 && ($mode = rotate || $mode = resign) && -d $private && ! -L $private && -O $private &&
   $(stat -f -c %T -- "$private") = tmpfs && $(stat -c %a -- "$private") = 700 ]]
tool=target/release/junban-plugin-artifact
private=$private/keys
mkdir -m 700 -- "$private"
registry=plugins/registry
wipe() {
    local rc=$? file
    trap - EXIT
    trap '' HUP INT TERM
    for file in "$private"/{publisher.seed,root.seed,pair,verify-pair}; do
        if [[ -f $file && ! -L $file ]]; then shred -u -- "$file" || rc=1; fi
    done
    if [[ -d $private/gpg ]]; then gpgconf --homedir "$private/gpg" --kill gpg-agent || rc=1; fi
    # Remove everything, even when an overwrite or agent shutdown failed. The
    # parent also removes its backing directory after this namespace exits.
    rm -rf --one-file-system -- "$private" || rc=1
    exit "$rc"
}
trap wipe EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP
mkdir -m 700 "$private/gpg"
gpg_cmd=(gpg --no-options --homedir "$private/gpg" --no-symkey-cache --pinentry-mode loopback)
if [[ $mode = rotate ]]; then
    head -c 32 /dev/urandom >"$private/publisher.seed"
    head -c 32 /dev/urandom >"$private/root.seed"
    cat "$private/publisher.seed" "$private/root.seed" >"$private/pair"
    "${gpg_cmd[@]}" --cipher-algo AES256 --s2k-mode 3 --s2k-digest-algo SHA512 --s2k-count 65011712 \
        --set-filename '' --symmetric --output - "$private/pair" >"$sealed"
    "${gpg_cmd[@]}" --max-output 64 --decrypt --output "$private/verify-pair" "$sealed"
    cmp -s "$private/pair" "$private/verify-pair" || { echo 'Encrypted archive did not round-trip.' >&2; exit 1; }
else
    "${gpg_cmd[@]}" --max-output 64 --decrypt --output "$private/pair" "$archive"
    [[ $(stat -c %s "$private/pair") = 64 ]] || { echo 'Wrong archive format.' >&2; exit 1; }
    head -c 32 "$private/pair" >"$private/publisher.seed"
    tail -c 32 "$private/pair" >"$private/root.seed"
fi
for role in publisher root; do
    "$tool" key public --key-file "$private/$role.seed" --output "signed/$role-public-key.bin"
    if [[ $mode = resign ]]; then
        cmp -s "signed/$role-public-key.bin" "$registry/$role-public-key.bin" || { echo 'Archive does not match current trust anchors.' >&2; exit 1; }
    fi
done
for name in automation import-typescript pomodoro; do
    dir=plugins/reference/$name-rust
    if [[ $name = import-typescript ]]; then dir=plugins/reference/import-typescript; fi
    "$tool" package sign --source "$dir/plugin-source.json" --component "$dir/artifacts/$name.wasm" \
        --key-file "$private/publisher.seed" --output signed/package.jbp
    hash=$(sha256sum signed/package.jbp)
    mv signed/package.jbp "signed/sha256/${hash%% *}.jbp"
done
"$tool" index sign --packages signed/sha256 --metadata "$registry/registry-source.json" --publisher-public-key signed/publisher-public-key.bin --key-file "$private/root.seed" --root-public-key-output signed/index-root.bin --output signed/index.jri
cmp -s signed/index-root.bin signed/root-public-key.bin
