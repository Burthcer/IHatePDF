// A Rust job with more inputs than stageInput normally keeps must still find every one of them on disk.
import assert from 'node:assert/strict';
import { nativeTool } from '../src/services/nativeTools';
import { stageInput } from '../src/services/nativeWorker';

const files = new Set<string>();
let made = 0;
let missing: string[] = [];
const g = globalThis as unknown as Record<string, unknown>;
g.window = {
  ihpDesktop: {
    output: {
      create: async () => `f${++made}`,
      write: async () => undefined,
      close: async (handle: string) => (files.add(handle), { path: handle, size: 1 }),
      discard: async (path: string) => void files.delete(path),
    },
  },
};
g.__TAURI__ = {
  event: { listen: async () => () => undefined },
  core: {
    invoke: async (_: string, a: { inputs: string[] }) => {
      await new Promise((r) => setTimeout(r)); // let pending discards happen, as they would before Rust reads
      missing = a.inputs.filter((p) => !files.has(p));
      return { path: 'out', size: 1, pages: 1, fileName: null };
    },
  },
};

const tool = nativeTool<ArrayBuffer[]>({ tool: 'merge', inputs: (p) => p, name: () => ({ fileName: 'x.pdf' }) });
const ctx = { progress: () => undefined, signal: new AbortController().signal };
const six = Array.from({ length: 6 }, () => new ArrayBuffer(1));

await tool(six, ctx);
assert.deepEqual(missing, [], 'inputs deleted before the job ran');
await new Promise((r) => setTimeout(r));
assert.equal(files.size, 4, 'temporary files are trimmed back once the job is done');

// While a job holds more than the limit, a file staged on the side (a preview) is not deleted under its user.
let side = '';
const invoke = (g.__TAURI__ as { core: { invoke: unknown } }).core;
const original = invoke.invoke as (c: string, a: { inputs: string[] }) => Promise<unknown>;
invoke.invoke = async (c: string, a: { inputs: string[] }) => {
  side = await stageInput(new ArrayBuffer(1));
  await new Promise((r) => setTimeout(r));
  assert.ok(files.has(side), 'a file staged during a job was deleted at once');
  return original(c, a);
};
await tool(six, ctx);
console.log('staged inputs: OK');
