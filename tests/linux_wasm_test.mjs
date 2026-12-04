import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import createDexter from '../build/dexter.js';

const wasmBinary = await readFile(new URL('../build/dexter.wasm', import.meta.url));
const vm = await createDexter({ wasmBinary });
const kernel = await readFile(process.argv[2]);
const dtb = await readFile(process.argv[3]);
const kernelPtr = vm._malloc(kernel.length);
const dtbPtr = vm._malloc(dtb.length);
assert.ok(kernelPtr && dtbPtr);
vm.HEAPU8.set(kernel, kernelPtr);
vm.HEAPU8.set(dtb, dtbPtr);
assert.equal(vm._vm_boot(kernelPtr, kernel.length, dtbPtr, dtb.length), 1);
vm._free(kernelPtr);
vm._free(dtbPtr);

let output = '';
let loggedIn = false;
let sentCommand = false;
for (let batch = 0; batch < 20000; batch++) {
  vm._vm_advance_time(1000);
  const result = vm._vm_step(50000);
  let chunk = '';
  for (let byte = vm._vm_output_read(); byte !== -1; byte = vm._vm_output_read()) {
    chunk += String.fromCharCode(byte);
  }
  output += chunk;
  assert.ok(!output.includes('Kernel panic'), output);
  if (!loggedIn && output.includes('login: ')) {
    for (const byte of Buffer.from('root\n')) assert.equal(vm._vm_input_write(byte), 1);
    loggedIn = true;
  }
  if (!sentCommand && output.includes('# ')) {
    for (const byte of Buffer.from('echo DEXTER_BOOT_OK\n')) assert.equal(vm._vm_input_write(byte), 1);
    sentCommand = true;
  }
  if (sentCommand && output.includes('\nDEXTER_BOOT_OK')) {
    console.log('WebAssembly Linux boot and BusyBox command passed');
    process.exit(0);
  }
  assert.equal(result, 0, `Guest stopped at 0x${(vm._vm_pc() >>> 0).toString(16)}\n${output}`);
  assert.ok(output.length <= 1024 * 1024, 'Excessive guest output');
}
throw new Error(`Guest boot timed out at 0x${(vm._vm_pc() >>> 0).toString(16)}\n${output}`);
