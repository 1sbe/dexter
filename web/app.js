import createDexter from '/dexter.js';

const image = document.querySelector('#image');
const run = document.querySelector('#run');
const boot = document.querySelector('#boot');
const stop = document.querySelector('#stop');
const status = document.querySelector('#status');
const output = document.querySelector('#output');
const consoleForm = document.querySelector('#console');
const input = document.querySelector('#input');
const send = document.querySelector('#send');
const interrupt = document.querySelector('#interrupt');
const decoder = new TextDecoder();
const encoder = new TextEncoder();
let active = false;
let linux = false;
let generation = 0;
let outputBytes = 0;
let lastTime = 0;
let vm;

// lui x1,0x10000; addi x2,x0,65; sb x2,0(x1); ebreak
const demo = new Uint8Array([
  0xb7, 0x00, 0x00, 0x10, 0x13, 0x01, 0x10, 0x04,
  0x23, 0x80, 0x20, 0x00, 0x73, 0x00, 0x10, 0x00,
]);

image.addEventListener('change', () => {
  run.textContent = image.files.length ? 'Run image' : 'Run demo';
});

function readError() {
  const start = vm._vm_error();
  let end = start;
  while (vm.HEAPU8[end] !== 0) end++;
  return new TextDecoder().decode(vm.HEAPU8.subarray(start, end));
}

function finish(message) {
  active = false;
  generation++;
  run.disabled = false;
  boot.disabled = false;
  stop.disabled = true;
  input.disabled = send.disabled = interrupt.disabled = true;
  status.textContent = message;
}

function tick(currentGeneration) {
  if (!active || currentGeneration !== generation) return;
  if (linux) {
    const now = performance.now();
    const elapsed = Math.min(Math.floor((now - lastTime) * 1000), 0xffffffff);
    if (elapsed > 0) {
      vm._vm_advance_time(elapsed);
      lastTime += elapsed / 1000;
    }
  }
  const result = vm._vm_step(50000);
  const bytes = [];
  for (let byte = vm._vm_output_read(); byte !== -1; byte = vm._vm_output_read()) {
    bytes.push(byte);
  }
  outputBytes += bytes.length;
  if (outputBytes > 1024 * 1024) {
    output.textContent = output.textContent.slice(-512 * 1024);
    outputBytes = output.textContent.length;
  }
  if (bytes.length) {
    output.append(document.createTextNode(decoder.decode(new Uint8Array(bytes), { stream: true })));
    output.scrollTop = output.scrollHeight;
  }
  if (result === 1) finish('Program halted.');
  else if (result === -1) finish(`Fault at 0x${(vm._vm_pc() >>> 0).toString(16)}: ${readError()}`);
  else setTimeout(() => tick(currentGeneration), 0);
}

function start(isLinux) {
  decoder.decode();
  output.textContent = '';
  outputBytes = 0;
  linux = isLinux;
  active = true;
  stop.disabled = false;
  input.disabled = send.disabled = interrupt.disabled = !isLinux;
  status.textContent = isLinux ? 'Linux running. Log in as root.' : 'Running...';
  lastTime = performance.now();
  tick(++generation);
}

run.addEventListener('click', async () => {
  run.disabled = true;
  boot.disabled = true;
  try {
    const file = image.files[0];
    if (file && (file.size === 0 || file.size > 16 * 1024 * 1024)) {
      throw new Error('Image must contain between 1 byte and 16 MiB.');
    }
    const bytes = file ? new Uint8Array(await file.arrayBuffer()) : demo;
    if (bytes.length === 0 || bytes.length > 16 * 1024 * 1024) {
      throw new Error('Image must contain between 1 byte and 16 MiB.');
    }
    const ptr = vm._malloc(bytes.length);
    if (!ptr) throw new Error('Unable to allocate image memory.');
    try {
      vm.HEAPU8.set(bytes, ptr);
      if (!vm._vm_load(ptr, bytes.length)) throw new Error('Unable to load image.');
    } finally {
      vm._free(ptr);
    }
    start(false);
  } catch (error) {
    finish(`Could not start: ${error.message}`);
  }
});

async function fetchGuest(path, maxSize) {
  const response = await fetch(path);
  if (!response.ok) throw new Error(`Could not load ${path} (HTTP ${response.status}); run make linux.`);
  const size = Number(response.headers.get('content-length'));
  if (!Number.isSafeInteger(size) || size <= 0 || size > maxSize)
    throw new Error(`Invalid size for ${path}.`);
  const data = new Uint8Array(await response.arrayBuffer());
  if (data.length !== size) throw new Error(`Incomplete download of ${path}.`);
  return data;
}

boot.addEventListener('click', async () => {
  run.disabled = boot.disabled = true;
  status.textContent = 'Loading Linux guest...';
  try {
    const [kernel, dtb] = await Promise.all([
      fetchGuest('/guest/Image', 64 * 1024 * 1024 - 16384),
      fetchGuest('/guest/guest.dtb', 16384),
    ]);
    const kernelPtr = vm._malloc(kernel.length);
    if (!kernelPtr) throw new Error('Unable to allocate kernel memory.');
    try {
      const dtbPtr = vm._malloc(dtb.length);
      if (!dtbPtr) throw new Error('Unable to allocate device tree memory.');
      try {
        vm.HEAPU8.set(kernel, kernelPtr);
        vm.HEAPU8.set(dtb, dtbPtr);
        if (!vm._vm_boot(kernelPtr, kernel.length, dtbPtr, dtb.length))
          throw new Error('Invalid kernel image or device tree.');
      } finally {
        vm._free(dtbPtr);
      }
    } finally {
      vm._free(kernelPtr);
    }
    start(true);
  } catch (error) {
    finish(`Could not start Linux: ${error.message}`);
  }
});

function sendInput(bytes) {
  if (!active || !linux) return;
  if (bytes.length > vm._vm_input_available()) {
    status.textContent = 'Console input buffer full; try again.';
    return false;
  }
  for (const byte of bytes) vm._vm_input_write(byte);
  return true;
}

consoleForm.addEventListener('submit', event => {
  event.preventDefault();
  if (sendInput(encoder.encode(`${input.value}\n`))) input.value = '';
});
interrupt.addEventListener('click', () => sendInput(new Uint8Array([3])));

stop.addEventListener('click', () => finish('Stopped.'));

try {
  vm = await createDexter();
  run.disabled = boot.disabled = false;
  status.textContent = 'Ready. Run the built-in demo or select an image.';
} catch (error) {
  status.textContent = `WebAssembly failed to load: ${error.message}`;
}
