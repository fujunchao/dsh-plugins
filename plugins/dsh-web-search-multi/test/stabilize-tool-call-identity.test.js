import test from "node:test";
import assert from "node:assert/strict";
import { stabilizeToolCallIdentity } from "../lib/index.js";

async function collect(chunks) {
  const out = [];
  for await (const chunk of stabilizeToolCallIdentity((async function* () {
    yield* chunks;
  })())) out.push(chunk);
  return out;
}

test("stabilizeToolCallIdentity keeps the last non-empty tool-call identity across empty frames", async () => {
  const out = await collect([
    { type: "tool-call-delta", index: 0, id: "call_1", name: "web_search", argumentsDelta: "{\"queries\":" },
    { type: "tool-call-delta", index: 0, id: "", name: "", argumentsDelta: "[\"x\"]}" },
    { type: "block-end", index: 0, block: { type: "tool-call", id: "", name: "", arguments: "{}" } },
    { type: "text-delta", index: 1, text: "hi" },
  ]);

  assert.equal(out.length, 4);
  assert.equal(out[1].id, "call_1");
  assert.equal(out[1].name, "web_search");
  assert.equal(out[1].argumentsDelta, "[\"x\"]}");
  assert.equal(out[2].block.id, "call_1");
  assert.equal(out[2].block.name, "web_search");
  assert.deepEqual(out[3], { type: "text-delta", index: 1, text: "hi" });
});

test("stabilizeToolCallIdentity isolates interleaved tool-call indexes", async () => {
  const out = await collect([
    { type: "tool-call-delta", index: 0, id: "a", name: "alpha", argumentsDelta: "" },
    { type: "tool-call-delta", index: 1, id: "b", name: "beta", argumentsDelta: "" },
    { type: "tool-call-delta", index: 0, id: "", name: "", argumentsDelta: "" },
    { type: "tool-call-delta", index: 1, id: null, name: null, argumentsDelta: "" },
  ]);

  assert.equal(out[2].id, "a");
  assert.equal(out[2].name, "alpha");
  assert.equal(out[3].id, "b");
  assert.equal(out[3].name, "beta");
});

test("stabilizeToolCallIdentity drops an empty name before any identity exists", async () => {
  const out = await collect([
    { type: "tool-call-delta", index: 0, id: "call_2", name: "", argumentsDelta: "{}" },
  ]);

  assert.equal(out[0].id, "call_2");
  assert.equal("name" in out[0], false);
});
