# Dexter

Dexter is an experimental C++ RV32 emulator compiled to WebAssembly. It can boot
a particular no-MMU Linux image with a BusyBox userspace in a browser. It is
not a general-purpose RISC-V emulator or a security isolation boundary.

## Run Linux

Requirements: a C++17 compiler, Emscripten (`em++`), Make, Node.js, `curl`,
`unzip`, and `sha256sum`.

```sh
make linux
npm start
```

Open <http://127.0.0.1:8080/> and select **Boot Linux**. At the `login:` prompt,
enter `root` in the console input and press **Send**. Enter commands the same
way; **Ctrl-C** sends an interrupt character. Set `PORT` to change the HTTP
port. The server binds to loopback only.

`make linux` downloads a pinned, SHA-256-checked Linux 6.1.14 image containing
BusyBox and a matching device tree from the
[mini-rv32ima image repository](https://github.com/cnlohr/mini-rv32ima-images)
and [emulator repository](https://github.com/cnlohr/mini-rv32ima), respectively.
They are stored in the ignored `build/guest/` directory. This is an older
third-party image, not a maintained production guest. The image includes
GPL-licensed components; before redistributing it, obtain its exact
corresponding sources and comply with their licenses. The upstream emulator
repository contains build configuration and a Buildroot-based build workflow,
but this project has not verified that they reproduce this exact image.

The guest has 64 MiB of RAM, no MMU, no persistent disk, and no guest
networking or port forwarding. Stopping or refreshing discards its state. The
console is line-oriented rather than a full terminal; ANSI text colors and
styles are rendered, but cursor-control sequences are not. The kernel and
emulator are incomplete and must not be used to isolate untrusted workloads.

## Bare-metal programs

`make` builds the emulator without downloading the Linux guest. Press **Run
demo** to run a built-in bare-metal program that prints `A`. To run another
program, select a raw little-endian RV32IMA machine-code image linked at
`0x80000000`; this is not an ELF loader. Byte stores to `0x10000000` produce
serial output, and `ebreak` stops the bare-metal prototype.

`build/dexter.wasm` is the binary generated from the C++ source; the generated
JavaScript loader and browser page are also required to run it.

## Tests

`make test` runs native CPU, WebAssembly, and simulated browser-app tests.
`make test-linux` also downloads the guest if needed and tests Linux boot,
root login, and a BusyBox command in native and WebAssembly execution, including
the browser app with a simulated DOM.
