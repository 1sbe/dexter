import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createContext, SourceTextModule, SyntheticModule } from 'node:vm';
import createDexter from '../build/dexter.js';

const wasmBinary = await readFile(new URL('../build/dexter.wasm', import.meta.url));
const elements = new Map();
const timers = [];
let now = 0;
for (const name of ['image', 'run', 'boot', 'stop', 'status', 'output', 'console', 'input', 'send', 'interrupt']) {
  elements.set(name, {
    files: [],
    textContent: '',
    get scrollHeight() { return this.textContent.length; },
    listeners: {},
    addEventListener(event, callback) { this.listeners[event] = callback; },
    append(node) { this.textContent += node; },
  });
}
const context = createContext({
  document: {
    querySelector(selector) { return elements.get(selector.slice(1)); },
    createTextNode(text) { return text; },
  },
  TextDecoder,
  TextEncoder,
  Uint8Array,
  performance: { now: () => now },
  setTimeout: callback => timers.push(callback),
  fetch: async path => {
    const data = await readFile(new URL(`../build${path}`, import.meta.url));
    return {
      ok: true,
      headers: { get: name => name === 'content-length' ? String(data.length) : null },
      arrayBuffer: async () => data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength),
    };
  },
});
const source = await readFile(new URL('../web/app.js', import.meta.url), 'utf8');
const app = new SourceTextModule(source, { context });
const loader = new SyntheticModule(['default'], function () {
  this.setExport('default', () => createDexter({ wasmBinary }));
}, { context });
await app.link(specifier => {
  assert.equal(specifier, '/dexter.js');
  return loader;
});
await app.evaluate();

const image = elements.get('image');
const run = elements.get('run');
const status = elements.get('status');
const output = elements.get('output');
assert.equal(run.disabled, false);
await run.listeners.click();
assert.equal(output.textContent, 'A');
assert.equal(output.scrollTop, output.scrollHeight);
assert.equal(status.textContent, 'Program halted.');

const program = new Uint8Array([
  0xb7, 0x00, 0x00, 0x10, 0x13, 0x01, 0x20, 0x04,
  0x23, 0x80, 0x20, 0x00, 0x73, 0x00, 0x10, 0x00,
]);
image.files = [{ size: program.length, arrayBuffer: async () => program.buffer }];
image.listeners.change();
assert.equal(run.textContent, 'Run image');
output.scrollTop = 0;
await run.listeners.click();
assert.equal(output.textContent, 'B');
assert.equal(output.scrollTop, output.scrollHeight);
assert.equal(status.textContent, 'Program halted.');

image.files = [{ size: 16 * 1024 * 1024 + 1 }];
await run.listeners.click();
assert.match(status.textContent, /between 1 byte and 16 MiB/);
assert.equal(run.disabled, false);
console.log('Browser app tests passed');

if (process.argv.includes('--linux')) {
  const boot = elements.get('boot');
  const input = elements.get('input');
  const form = elements.get('console');
  await boot.listeners.click();
  assert.equal(input.disabled, false);
  let loggedIn = false;
  let sentCommand = false;
  for (let count = 0; count < 20000; count++) {
    assert.ok(timers.length, `Guest stopped: ${status.textContent}\n${output.textContent}`);
    now++;
    timers.shift()();
    assert.ok(!output.textContent.includes('Kernel panic'), output.textContent);
    if (!loggedIn && output.textContent.includes('login: ')) {
      input.value = 'root';
      form.listeners.submit({ preventDefault() {} });
      assert.equal(input.value, '');
      loggedIn = true;
    }
    if (!sentCommand && output.textContent.includes('# ')) {
      input.value = 'echo DEXTER_BROWSER_OK';
      form.listeners.submit({ preventDefault() {} });
      sentCommand = true;
    }
    if (sentCommand && output.textContent.includes('\nDEXTER_BROWSER_OK')) break;
  }
  assert.ok(output.textContent.includes('\nDEXTER_BROWSER_OK'), output.textContent);
  console.log('Browser app Linux boot and console passed (simulated DOM)');
}
