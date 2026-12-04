import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import createDexter from '../build/dexter.js';

const wasmBinary = await readFile(new URL('../build/dexter.wasm', import.meta.url));
const vm = await createDexter({ wasmBinary });
const bytes = new Uint8Array(new Uint32Array([0x100000b7, 0x04100113, 0x00208023, 0x00100073]).buffer);
const ptr = vm._malloc(bytes.length);
assert.ok(ptr);
vm.HEAPU8.set(bytes, ptr);
assert.equal(vm._vm_load(ptr, bytes.length), 1);
vm._free(ptr);
assert.equal(vm._vm_step(10), 1);
assert.equal(vm._vm_output_read(), 65);
assert.equal(vm._vm_output_read(), -1);
console.log('WebAssembly test passed');
