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
let pendingEscape = '';
let ansiStyle = { color: '', backgroundColor: '', fontWeight: '' };

const ansiColors = [
  '#000000', '#aa0000', '#00aa00', '#aa5500',
  '#ff00ff', '#aa00aa', '#00aaaa', '#aaaaaa',
  '#555555', '#ff5555', '#55ff55', '#ffff55',
  '#5555ff', '#ff55ff', '#55ffff', '#ffffff',
];

function appendOutputText(text) {
  if (!text) return;
  if (!ansiStyle.color && !ansiStyle.backgroundColor && !ansiStyle.fontWeight) {
    output.append(document.createTextNode(text));
    return;
  }
  const span = document.createElement('span');
  span.style.color = ansiStyle.color;
  span.style.backgroundColor = ansiStyle.backgroundColor;
  span.style.fontWeight = ansiStyle.fontWeight;
  span.append(document.createTextNode(text));
  output.append(span);
}

function setAnsiColor(property, codes, index) {
  const mode = codes[index + 1];
  if (mode === 5 && index + 2 < codes.length) {
    const colorIndex = codes[index + 2];
    if (colorIndex >= 0 && colorIndex < 16) ansiStyle[property] = ansiColors[colorIndex];
    else if (colorIndex >= 232 && colorIndex <= 255) {
      const shade = 8 + (colorIndex - 232) * 10;
      ansiStyle[property] = `rgb(${shade}, ${shade}, ${shade})`;
    } else if (colorIndex >= 16 && colorIndex <= 231) {
      const value = colorIndex - 16;
      const channel = part => part === 0 ? 0 : 55 + part * 40;
      ansiStyle[property] = `rgb(${channel(Math.floor(value / 36))}, ${channel(Math.floor(value / 6) % 6)}, ${channel(value % 6)})`;
    }
    return 2;
  }
  if (mode === 2 && index + 4 < codes.length) {
    const rgb = codes.slice(index + 2, index + 5);
    if (rgb.every(value => value >= 0 && value <= 255)) {
      ansiStyle[property] = `rgb(${rgb.join(', ')})`;
    }
    return 4;
  }
  return 0;
}

function applyAnsiStyle(parameters) {
  const codes = (parameters || '0').split(';').map(value => value === '' ? 0 : Number(value));
  for (let index = 0; index < codes.length; index++) {
    const code = codes[index];
    if (code === 0) ansiStyle = { color: '', backgroundColor: '', fontWeight: '' };
    else if (code === 1) ansiStyle.fontWeight = 'bold';
    else if (code === 22) ansiStyle.fontWeight = '';
    else if (code >= 30 && code <= 37) ansiStyle.color = ansiColors[code - 30];
    else if (code >= 90 && code <= 97) ansiStyle.color = ansiColors[code - 90 + 8];
    else if (code === 39) ansiStyle.color = '';
    else if (code >= 40 && code <= 47) ansiStyle.backgroundColor = ansiColors[code - 40];
    else if (code >= 100 && code <= 107) ansiStyle.backgroundColor = ansiColors[code - 100 + 8];
    else if (code === 49) ansiStyle.backgroundColor = '';
    else if (code === 38 || code === 48) {
      index += setAnsiColor(code === 38 ? 'color' : 'backgroundColor', codes, index);
    }
  }
}

function appendTerminalOutput(text) {
  text = (pendingEscape + text).replace(/\u241b/g, '\x1b');
  pendingEscape = '';
  let plainStart = 0;
  for (let index = 0; index < text.length; index++) {
    if ((text[index] === '\x1b' || text[index] === '^') && index + 1 === text.length) {
      pendingEscape = text.slice(index);
      break;
    }
    const rawEscape = text[index] === '\x1b' && text[index + 1] === '[';
    const caretEscape = text[index] === '^' && text[index + 1] === '[';
    if (!rawEscape && !caretEscape) continue;
    if (caretEscape && index + 2 === text.length) {
      pendingEscape = text.slice(index);
      break;
    }
    if (caretEscape && text[index + 2] !== '[') continue;
    let end = index + (rawEscape ? 2 : 3);
    while (end < text.length && /[0-9;]/.test(text[end])) end++;
    if (end === text.length && end - index <= 128) {
      pendingEscape = text.slice(index);
      break;
    }
    if (text[end] === 'm') {
      appendOutputText(text.slice(plainStart, index));
      applyAnsiStyle(text.slice(index + (rawEscape ? 2 : 3), end));
      index = end;
      plainStart = end + 1;
    }
  }
  appendOutputText(text.slice(plainStart, pendingEscape ? text.length - pendingEscape.length : text.length));
}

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
    appendTerminalOutput(decoder.decode(new Uint8Array(bytes), { stream: true }));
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
  pendingEscape = '';
  ansiStyle = { color: '', backgroundColor: '', fontWeight: '' };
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
