import { readFileSync } from "node:fs";
import * as z from "zod/v4";
import { openDatabase } from "../database.js";
import { type Pair, score } from "./score.js";

const pairs = z.array(z.tuple([z.int(), z.int()]));
const key = z
  .object({ duplicates: pairs, lookalikes: pairs })
  .parse(JSON.parse(readFileSync(new URL("../../eval/answer-key.json", import.meta.url), "utf8")));

const db = openDatabase();
const merged = pairs.parse(
  db
    .prepare("SELECT id, duplicate_of FROM tickets WHERE duplicate_of IS NOT NULL ORDER BY id")
    .all()
    .map((row) => [row.id, row.duplicate_of]),
);
db.close();

const result = score(merged, key);
const list = (items: Pair[]) => items.map((pair) => pair.join(" & ")).join(", ") || "none";
console.log(`Duplicates found: ${result.found.length} of ${key.duplicates.length}`);
console.log(`  Missed: ${list(result.missed)}`);
console.log(`False alarms: ${result.falseAlarms.length} of ${merged.length} merged pairs`);
console.log(`  Pairs: ${list(result.falseAlarms)}`);
console.log(`Lookalikes wrongly merged: ${result.trapped.length} of ${key.lookalikes.length}`);
