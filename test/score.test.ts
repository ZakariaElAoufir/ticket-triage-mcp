import { expect, it } from "vitest";
import { score } from "../src/eval/score.js";

it("scores merged pairs in either direction and spots false alarms", () => {
  const key = {
    duplicates: [
      [1, 2],
      [3, 4],
    ],
    lookalikes: [[5, 6]],
  } as const;
  expect(
    score(
      [
        [2, 1],
        [6, 5],
        [7, 8],
      ],
      { duplicates: [...key.duplicates], lookalikes: [...key.lookalikes] },
    ),
  ).toEqual({
    found: [[1, 2]],
    missed: [[3, 4]],
    falseAlarms: [
      [6, 5],
      [7, 8],
    ],
    trapped: [[6, 5]],
  });
});
