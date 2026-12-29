import { describe, expect, it } from "vitest";
import tickets from "../data/tickets.json" with { type: "json" };
import answerKey from "../eval/answer-key.json" with { type: "json" };

describe("sample data", () => {
  const ids = tickets.map((ticket) => ticket.id);
  const pairedIds = [...answerKey.duplicates, ...answerKey.lookalikes].flat();

  it("has 100 uniquely numbered tickets", () => {
    expect(new Set(ids).size).toBe(100);
  });

  it("hides 15 duplicate pairs and 8 lookalike pairs", () => {
    expect(answerKey.duplicates).toHaveLength(15);
    expect(answerKey.lookalikes).toHaveLength(8);
  });

  it("uses existing tickets, each in at most one pair", () => {
    expect(new Set(pairedIds).size).toBe(pairedIds.length);
    expect(ids).toEqual(expect.arrayContaining(pairedIds));
  });

  it("has an expected category for every ticket", () => {
    expect(Object.keys(answerKey.categories).map(Number)).toEqual(ids);
  });
});
