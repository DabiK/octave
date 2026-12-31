import assert from "node:assert/strict";
import test from "node:test";
import { createPluginVault } from "../src/plugins/vault.ts";

const account = "a7".repeat(32);
const key = Buffer.from([0, 10, 255, ...Array<number>(29).fill(42)]);

test("plugin vault: macOS uses isolated project Python and binary pipes", async () => {
  const calls: string[] = [];
  let stored: Buffer | undefined;
  const vault = createPluginVault("darwin", async (file, args, input) => {
    assert.match(file, /[\\/]\.venv[\\/]bin[\\/]python$/);
    assert.deepEqual(args.slice(0, 3), ["-I", "-S", "-B"]);
    assert.match(args[3]!, /[\\/]python[\\/]plugin_vault\.py$/);
    assert.deepEqual(args.slice(5), [account]);
    const op = args[4]!;
    calls.push(op);
    if (op === "read") return stored;
    stored = input;
    return Buffer.alloc(0);
  });
  assert.equal(await vault.save(account, key), true);
  assert.deepEqual(stored, key);
  assert.deepEqual(await vault.read(account), key);
  assert.equal(await vault.remove(account), true);
  assert.equal(await vault.read(account), undefined);
  assert.deepEqual(calls, ["save", "read", "remove", "read"]);
});

test("plugin vault: secret-tool scopes every operation and accepts only a full hex key", async () => {
  const calls: string[][] = [];
  let output = Buffer.alloc(0);
  let stdin: Buffer | undefined;
  const vault = createPluginVault("linux", async (file, args, input) => {
    calls.push([file, ...args]);
    stdin = input;
    return output;
  });
  assert.equal(await vault.save(account, key), true);
  assert.deepEqual(stdin, Buffer.from(key.toString("hex")));
  output = Buffer.from(key.toString("hex") + "\n");
  assert.deepEqual(await vault.read(account), key);
  assert.equal(stdin, undefined);
  output = Buffer.alloc(0);
  assert.equal(await vault.remove(account), true);
  const target = ["service", "org.octave.plugins.v1", "account", account];
  assert.deepEqual(calls, [
    ["/usr/bin/secret-tool", "store", "--label=Octave Plugins", ...target],
    ["/usr/bin/secret-tool", "lookup", ...target],
    ["/usr/bin/secret-tool", "clear", ...target],
  ]);
  for (const bad of ["a".repeat(63), "z".repeat(64), "a".repeat(64) + "!", "a".repeat(32)]) {
    output = Buffer.from(bad);
    assert.equal(await vault.read(account), undefined);
  }
});

test("plugin vault: invalid inputs and unsupported platforms never start a process", async () => {
  let launches = 0;
  const run = async () => { launches++; return Buffer.alloc(0); };
  const vault = createPluginVault("linux", run);
  for (const invalid of ["", account.toUpperCase(), account.slice(1), account + "\n"]) {
    assert.equal(await vault.save(invalid, key), false);
    assert.equal(await vault.read(invalid), undefined);
    assert.equal(await vault.remove(invalid), false);
  }
  assert.equal(await vault.save(account, Buffer.alloc(31)), false);
  assert.equal(await vault.save(account, Buffer.alloc(33)), false);
  const unsupported = createPluginVault("win32", run);
  assert.equal(await unsupported.save(account, key), false);
  assert.equal(await unsupported.read(account), undefined);
  assert.equal(await unsupported.remove(account), false);
  assert.equal(launches, 0);
});

test("plugin vault: missing, failing and malformed backends fail closed", async () => {
  for (const run of [async () => undefined, async () => { throw new Error("private diagnostic"); },
    async () => Buffer.alloc(31), async () => Buffer.alloc(33)]) {
    const vault = createPluginVault("darwin", run);
    assert.equal(await vault.read(account), undefined);
    assert.equal(await vault.save(account, key), false);
    assert.equal(await vault.remove(account), false);
  }
});
