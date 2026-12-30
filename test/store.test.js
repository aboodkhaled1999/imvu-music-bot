const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { JSONStore } = require("../src/store");

test("a failed write does not block later writes", async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "imvu-store-test-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const store = new JSONStore(path.join(directory, "state.json"));
  const write = store._write.bind(store);
  let fail = true;
  store._write = (key, value) => {
    if (fail) {
      fail = false;
      throw new Error("simulated disk failure");
    }
    return write(key, value);
  };

  await assert.rejects(store.write("first", 1), /simulated disk failure/);
  await store.write("second", 2);
  assert.equal(store.read("second"), 2);
});

test("serialized writes preserve independent keys", async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "imvu-store-test-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const store = new JSONStore(path.join(directory, "state.json"));

  await Promise.all([
    store.write("first", 1),
    store.write("second", 2),
    store.write("third", 3),
  ]);
  assert.deepEqual(JSON.parse(fs.readFileSync(store.filePath, "utf8")), {
    first: 1,
    second: 2,
    third: 3,
  });
});
