export type Pair = readonly [number, number];

export interface AnswerKey {
  duplicates: Pair[];
  lookalikes: Pair[];
}

export interface Score {
  found: Pair[];
  missed: Pair[];
  falseAlarms: Pair[];
  /** False alarms on pairs written to look like duplicates. */
  trapped: Pair[];
}

/** Compares merged pairs with the expected ones, whichever ticket was kept as the original. */
export function score(merged: Pair[], key: AnswerKey): Score {
  const duplicates = new Set(key.duplicates.map(name));
  const lookalikes = new Set(key.lookalikes.map(name));
  const mergedNames = new Set(merged.map(name));
  const falseAlarms = merged.filter((pair) => !duplicates.has(name(pair)));
  return {
    found: key.duplicates.filter((pair) => mergedNames.has(name(pair))),
    missed: key.duplicates.filter((pair) => !mergedNames.has(name(pair))),
    falseAlarms,
    trapped: falseAlarms.filter((pair) => lookalikes.has(name(pair))),
  };
}

const name = ([a, b]: Pair) => `${Math.min(a, b)}-${Math.max(a, b)}`;
