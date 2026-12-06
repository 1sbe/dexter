import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createContext, SourceTextModule, SyntheticModule } from 'node:vm';
import createDexter from '../build/dexter.js';

const wasmBinary = await readFile(new URL('../build/dexter.wasm', import.meta.url));
const elements = new Map();
const timers = [];
let now = 0;
function makeElement() {
  return {
    children: [],
    style: {},
    get textContent() { return this.children.map(child => child.textContent).join(''); },
    set textContent(text) { this.children = [{ textContent: String(text) }]; },
    get scrollHeight() { return this.textContent.length; },
    append(node) { this.children.push(node); },
  };
}
function textWithStyle(node, color) {
  if (node.style?.color === color && node.style.fontWeight === 'bold') return node.textContent;
  return node.children?.map(child => textWithStyle(child, color)).join('') ?? '';
}
for (const name of ['image', 'run', 'boot', 'stop', 'status', 'output', 'console', 'input', 'send', 'interrupt']) {
  elements.set(name, Object.assign(makeElement(), {
    files: [],
    listeners: {},
    addEventListener(event, callback) { this.listeners[event] = callback; },
  }));
}
const context = createContext({
  document: {
    querySelector(selector) { return elements.get(selector.slice(1)); },
    createTextNode(text) { return { textContent: text }; },
    createElement() { return makeElement(); },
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
  let sentAnsiCommand = false;
  let sentCaretAnsiCommand = false;
  let sentBlueAnsiCommand = false;
  let sentPictureAnsiCommand = false;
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
    if (sentCommand && !sentAnsiCommand && output.textContent.includes('\nDEXTER_BROWSER_OK')) {
      input.value = String.raw`printf '\033[1;32mANSI_BROWSER_OK\033[m\n'`;
      form.listeners.submit({ preventDefault() {} });
      sentAnsiCommand = true;
    }
    if (sentAnsiCommand && !sentCaretAnsiCommand && output.textContent.includes('\nANSI_BROWSER_OK')) {
      input.value = String.raw`printf '\136\133\1331;32mCARET_BROWSER_OK\136\133m\n'`;
      form.listeners.submit({ preventDefault() {} });
      sentCaretAnsiCommand = true;
    }
    if (sentCaretAnsiCommand && !sentBlueAnsiCommand && output.textContent.includes('\nCARET_BROWSER_OK')) {
      input.value = String.raw`printf '\033[1;34mBLUE_BROWSER_OK\033[m\n'`;
      form.listeners.submit({ preventDefault() {} });
      sentBlueAnsiCommand = true;
    }
    if (sentBlueAnsiCommand && !sentPictureAnsiCommand && output.textContent.includes('\nBLUE_BROWSER_OK')) {
      input.value = String.raw`printf '\342\220\233[1;34mPICTURE_BROWSER_OK\342\220\233[m\n'`;
      form.listeners.submit({ preventDefault() {} });
      sentPictureAnsiCommand = true;
    }
    if (sentPictureAnsiCommand && output.textContent.includes('\nPICTURE_BROWSER_OK')) break;
  }
  assert.ok(output.textContent.includes('\nDEXTER_BROWSER_OK'), output.textContent);
  assert.ok(sentAnsiCommand);
  assert.ok(sentCaretAnsiCommand);
  assert.ok(sentBlueAnsiCommand);
  assert.ok(sentPictureAnsiCommand);
  assert.ok(output.textContent.includes('\nANSI_BROWSER_OK'));
  assert.ok(output.textContent.includes('\nCARET_BROWSER_OK'));
  assert.ok(output.textContent.includes('\nBLUE_BROWSER_OK'));
  assert.ok(output.textContent.includes('\nPICTURE_BROWSER_OK'));
  assert.ok(!output.textContent.includes('\x1b['));
  assert.ok(!output.textContent.includes('^[[1;32m'));
  assert.ok(!output.textContent.includes('\u241b['));
  assert.ok(textWithStyle(output, '#00aa00').includes('ANSI_BROWSER_OK'));
  assert.ok(textWithStyle(output, '#00aa00').includes('CARET_BROWSER_OK'));
  assert.ok(textWithStyle(output, '#ff00ff').includes('BLUE_BROWSER_OK'));
  assert.ok(textWithStyle(output, '#ff00ff').includes('PICTURE_BROWSER_OK'));
  console.log('Browser app Linux boot and console passed (simulated DOM)');
}
