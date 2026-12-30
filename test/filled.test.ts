import { test } from "node:test";
import assert from "node:assert/strict";
import { filled, type Picture } from "../src/png.ts";

/** A plain page with boxes drawn on it: [x, y, width, height, grey]. */
function drawn(width: number, height: number, boxes: number[][]): Picture {
  const data = Buffer.alloc(width * height * 4, 240);
  for (const [x, y, w, h, grey] of boxes) for (let r = y; r < y + h; r++) data.fill(grey, (r * width + x) * 4, (r * width + x + w) * 4);
  return { width, height, data };
}

test("a wide picture's empty sides are known, a header across it isn't content, and a phone's is left whole", () => {
  assert.deepEqual(filled(drawn(1000, 60, [[300, 20, 400, 30, 10]])), [300, 700]);
  assert.deepEqual(filled(drawn(1000, 60, [[0, 0, 1000, 10, 90], [300, 20, 100, 30, 10], [650, 55, 10, 2, 10]])), [300, 660]);
  assert.deepEqual(filled(drawn(1000, 60, [[0, 20, 5, 5, 10]])), [0, 1000], "only something at the very edge: nothing is cut");
  assert.deepEqual(filled(drawn(1000, 60, [])), [0, 1000]);
  assert.equal(filled(drawn(390, 60, [[100, 20, 50, 30, 10]])), null);
});
