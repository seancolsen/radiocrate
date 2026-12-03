# Cross-compiling for the Raspberry Pi

> **Unsupported.** RadioCrate is released for x86-64 Linux only. This is how the
> production binary was once built for a Raspberry Pi 4, kept for the record and
> for the build files it explains (`Cross.toml`, `.cargo/config.toml`, the
> `release-pi` profile, `cargo xtask build-release-pi`).

The production binary (`radiocrate`) can be cross-compiled from an x86
laptop for a Raspberry Pi 4 Model B (BCM2711, Cortex-A72, 32-bit Raspberry Pi
OS userland, target triple `armv7-unknown-linux-gnueabihf`). Two dependencies
— `duckdb-sys` and `audiopus_sys` — compile bundled C/C++ from source, so this
needs a real cross C/C++ toolchain, not just `rustup target add`. We use
[`cross`](https://github.com/cross-rs/cross), which runs the build inside a
Docker image with the right armhf gcc/g++ and sysroot wired up for
`cc-rs`/`cmake-rs`.

**Why a custom image, and why glibc instead of musl.** This took two false
starts, worth recording so nobody re-treads them:

1. The obvious approach is `cross`'s _default_ image for
   `armv7-unknown-linux-gnueabihf` (glibc). But that image links against a
   newer glibc (2.38) than Raspberry Pi OS Bookworm ships (2.36) — the
   resulting binary fails at runtime with
   `version 'GLIBC_2.38' not found (required by ./radiocrate)`, since glibc
   only guarantees backward compatibility, not forward.
2. To sidestep libc-version matching entirely, we tried
   `armv7-unknown-linux-musleabihf` (static musl — no runtime libc dependency
   at all). It compiled and ran, but **crashed the process** the moment any
   query touched a DuckDB code path that throws a C++ exception (introspection
   queries did; a plain `SELECT count(*)` didn't), with
   `libunwind: personality function returned unknown result` /
   `_Unwind_Resume() can't return` / `Aborted`. Cause: Rust's musl targets
   statically link LLVM's `libunwind`, while DuckDB (compiled by the cross
   image's GCC) throws real C++ exceptions expecting GCC's own unwinder —
   mixing the two across a throw is a known, ABI-incompatible combination,
   and it's worse on 32-bit ARM specifically because ARM's exception-handling
   ABI (EHABI) is more fragile across toolchains than the DWARF-based scheme
   x86_64/aarch64 use. This wasn't a one-off bug in one query — it's a
   landmine anywhere in DuckDB's C++ internals that throws, which is
   architecturally central to how DuckDB reports errors.
3. So: **glibc, via [a custom Docker image](cross-armv7-gnueabihf.Dockerfile)**
   based on `debian:bookworm-slim` — the same OS release Raspberry Pi OS is
   built on, so its glibc (2.36) matches exactly. This also keeps Rust and
   DuckDB's C++ sharing the _same_ system `libgcc_s` unwinder instead of two
   incompatible ones, which structurally avoids the musl crash rather than
   patching around one symptom of it. Bonus: glibc's allocator is more mature
   than musl's for DuckDB's allocation-heavy query engine, so this also
   removes a performance question mark, not just a stability one.

If you're chasing broad multi-distro portability for an eventual public
release, note that glibc's compatibility is backward-only: a binary built
against Bookworm's glibc 2.36 runs on essentially any current mainstream
distro with glibc ≥ 2.36 (comparable to how Python's "manylinux" wheels work)
— you don't need a fully static musl binary to get "install almost anywhere"
portability, just a not-too-new glibc baseline. The gap that leaves is
musl-based distros (Alpine etc.), which would need revisiting the musl
exception-handling problem specifically if it ever becomes a real ask.

**Confirming the target triple: don't trust `uname -m` alone.** Raspberry Pi
OS's 32-bit image still boots a 64-bit-capable kernel (the `-v8` kernel
variant), and `uname -m` reports the _kernel's_ architecture, not the
userland's — so it prints `aarch64` even on a fully 32-bit userland. The
reliable check is the actual bitness of an installed binary:

```sh
file /bin/bash
```

If that says `ELF 32-bit ... ARM, EABI5 ... interpreter /lib/ld-linux-armhf.so.3`,
you're on the 32-bit userland and want `armv7-unknown-linux-gnueabihf` (as
below). If it says `ELF 64-bit ... ARM aarch64 ... interpreter
/lib/ld-linux-aarch64.so.1`, you're on 64-bit Raspberry Pi OS and want
`aarch64-unknown-linux-gnu` instead — check that target's glibc version
against your Pi's before relying on the default `cross` image for it, for the
same reason described above — and swap the target triple everywhere below
(`.cargo/config.toml`, `Cross.toml`, the Dockerfile, `xtask`'s
`build_release_pi`) if that's your case.

**This must run on a host with a Docker daemon** — not from inside this
project's own dev container ([README.md](README.md)), which doesn't nest Docker. Run it
directly on your laptop.

## One-time setup (on your x86 laptop, not in the dev container)

1. Install Docker (if you don't already have it).
2. Install `cross` (the crates.io release lags behind fixes, so install from git):

   ```sh
   cargo install cross --git https://github.com/cross-rs/cross --locked
   ```

3. That's it — `cross` installs the `armv7-unknown-linux-gnueabihf` Rust
   target itself inside its build container; you don't need
   `rustup target add` on the host.

## Building

```sh
cargo xtask build-release-pi
```

This builds the frontend (same as `build-release`), then runs:

```sh
cross build --profile release-pi --target armv7-unknown-linux-gnueabihf -p radiocrate
```

producing a single self-contained binary (the frontend is embedded via
`rust-embed`) at:

```
target/armv7-unknown-linux-gnueabihf/release-pi/radiocrate
```

Copy that one file to the Pi and run it — no other assets needed.

The **first** build will take longer than usual: `cross` builds our custom
image (`docker/cross-armv7-gnueabihf.Dockerfile`) from scratch before it can
build the crate. Docker caches that image afterward, so subsequent builds
only rebuild it if the Dockerfile changes.

If you have `sccache` (or any other `rustc-wrapper`) configured globally on
your host, `cargo xtask build-release-pi` strips those env vars before
invoking `cross` — our custom image doesn't have `sccache` installed, and
`cross` would otherwise forward the setting in and break the build with
`could not execute process "sccache rustc -vV"`.

## Notes / things to revisit if hardware changes

- **CPU tuning is hardware-specific.** [`.cargo/config.toml`](../.cargo/config.toml)
  sets `-C target-cpu=cortex-a72` for the `armv7-unknown-linux-gnueabihf`
  target, matching the Pi 4's Cortex-A72 cores. If you ever deploy to
  different hardware (e.g. a Pi 5's Cortex-A76, or a 64-bit Raspberry Pi OS
  install), both this flag _and_ the target triple need to change — CPU
  tuning is per-microarchitecture, and a mismatch can make LLVM emit
  instructions the actual CPU doesn't support, not just miss optimizations.
- **`release-pi` profile** (root `Cargo.toml`) enables fat LTO,
  `codegen-units = 1`, and symbol stripping for a smaller/faster binary. It's
  a separate profile from `release` specifically so this doesn't slow down
  ordinary x86 release builds — worthwhile here only because this is built
  rarely, not on every iteration.
- **NEON.** The generic `armv7-unknown-linux-gnueabihf` Rust target defaults
  to `vfpv3-d16` (no NEON SIMD), since that target also covers ARMv7 hardfloat
  boards without it. The Pi 4's Cortex-A72 does have NEON, so
  `.cargo/config.toml` adds `-C target-feature=+neon` for the Rust side, and
  [`docker/cross-armv7-gnueabihf.Dockerfile`](cross-armv7-gnueabihf.Dockerfile)
  bakes in a matching `-mfpu=neon` `CFLAGS`/`CXXFLAGS` for the bundled C/C++
  builds (Opus, DuckDB) — both need to agree, or compiling Opus's ARM NEON
  intrinsics file fails with "target specific option mismatch". You'll see a
  `warning: unstable feature specified for '-Ctarget-feature': 'neon'` during
  the build — that's expected and harmless (32-bit ARM's `neon` feature isn't
  on rustc's stable allowlist, but it still works when passed explicitly).
- If a future dependency needs a system library (via `pkg-config`) rather
  than building bundled C/C++, add it to the `apt-get install` list in
  [`docker/cross-armv7-gnueabihf.Dockerfile`](cross-armv7-gnueabihf.Dockerfile).
  Not needed today — `duckdb-sys` and `audiopus_sys` both vendor and build
  their own C/C++ sources.
- **Why a custom image instead of extending cross-rs's default one.** We
  build entirely from `debian:bookworm-slim` rather than
  `FROM ghcr.io/cross-rs/armv7-unknown-linux-gnueabihf:main` because the
  glibc-version problem lives in the _base OS_, not something layered on top
  of it — extending the default image would keep its newer Ubuntu-based
  glibc. `cross` mounts your host's rustup/cargo installation into whatever
  image you use, so the custom image only needs the OS/libc and C/C++
  cross-toolchain, not Rust itself.
- **The image needs a _native_ compiler too, not just the ARM cross-toolchain.**
  `crossbuild-essential-armhf` only provides `arm-linux-gnueabihf-gcc` and
  friends. Build scripts and proc-macros (`libc`, `proc-macro2`, `quote`, …)
  compile and run for the _host_ platform (x86_64), not the Pi, so without a
  native `build-essential` too, the build fails with `linker `cc` not found`
  even though the actual Pi target build never touches that compiler.
