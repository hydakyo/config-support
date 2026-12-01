import assert from "node:assert/strict";
import { test } from "node:test";
import { readPastedTable } from "../src/pasteTable.ts";

test("pasted Excel ranges keep interior cells and line numbers when extra trailing cells are blank", () => {
  assert.deepEqual(readPastedTable("\uFEFFType\tID\tName\t\t\r\n\t\t\r\nport\t\tUsers\t"), { rows: [
    { line: 1, cells: ["Type", "ID", "Name"] },
    { line: 3, cells: ["port", "", "Users"] },
  ] });
});
