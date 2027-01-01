#!/usr/bin/env bash
set -euo pipefail
root="$(dirname "$(dirname "$(realpath "$0")")")"
# Race imports the other crates in library mode. Build deployable dependencies
# separately afterward so feature unification cannot suppress their entry points.
# Terra Classic also limits each Wasm function to 100 locals. For the larger
# modules, size-focused LLVM plus Binaryen -O1 avoids merging large functions.
for crate in racer-race racer-reinvestment racer-beacon-verifier racer-skins racer-clans racer-payments racer-liquidity racer-treasury racer-recruitment racer-marketplace racer-pause racer-rewards racer-fleet racer-randomness racer-local-token racer-local-lp racer-equipment racer-collection; do
  case "$crate" in
    racer-race|racer-randomness|racer-beacon-verifier) opt_level=z ;;
    *) opt_level=s ;;
  esac
  CARGO_PROFILE_RELEASE_OPT_LEVEL="$opt_level" cargo +1.81.0 build --manifest-path "$root/Cargo.toml" --locked --release --target wasm32-unknown-unknown -p "$crate"
done
artifacts="$root/target/wasm32-unknown-unknown/release"
optimizer=cosmwasm/optimizer@sha256:b9c92b2900b7ebaab3499203615c1b8589592bc557355ed3432e48851ffde69e
docker_user="$(id -u):$(id -g)"
if [[ "$(docker info --format '{{json .SecurityOptions}}')" == *rootless* ]]; then
  docker_user=0:0
fi
for name in race randomness beacon_verifier; do
  docker run --rm --user "$docker_user" -v "$artifacts:/artifacts:z" --entrypoint wasm-opt \
    "$optimizer" -O1 --signext-lowering "/artifacts/racer_${name}.wasm" -o "/artifacts/racer_${name}.optimized.wasm"
  mv "$artifacts/racer_${name}.optimized.wasm" "$artifacts/racer_${name}.wasm"
done
node "$root/local/size-check.mjs"
