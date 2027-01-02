import { test } from "node:test";
import assert from "node:assert/strict";

// Moving a guest's saved data into their account on sign-up (js/guest.js).
const { quizDaysToCarry, guestSummaryText, carriedText } = await import("../js/guest.js");

test("only today's guest quiz answers move across, with the clip stage worked out from the points", () => {
  const store = {
    days: {
      "2027-01-02": { answers: [{ question: 0, picked: "a", points: 3 }, { question: 1, picked: "b", points: 1 }, { question: 5, picked: "c", points: 0 }] },
      "2027-01-02:hard": { answers: [{ question: 2, picked: "Song", points: 2 }] },
      // A past day (played live or from the archive) stays practice.
      "2027-01-01": { answers: [{ question: 0, picked: "x", points: 3 }] },
      "2027-01-03": { answers: [] },
    },
  };
  assert.deepEqual(quizDaysToCarry(store, "2027-01-02"), [
    {
      key: "2027-01-02",
      date: "2027-01-02",
      mode: "normal",
      answers: [
        { question: 0, pick: "a", stage: 0 },
        { question: 1, pick: "b", stage: 2 },
        { question: 5, pick: "c", stage: 0 },
      ],
    },
    { key: "2027-01-02:hard", date: "2027-01-02", mode: "hard", answers: [{ question: 2, pick: "Song", stage: 1 }] },
  ]);
  assert.deepEqual(quizDaysToCarry({}, "2027-01-02"), []);
});

test("the sign-in panel says what will be saved, and the notice what was", () => {
  assert.equal(guestSummaryText({ albums: 0, owned: 0, wanted: 0, played: false, quizPoints: 0 }), "");
  assert.equal(guestSummaryText({ albums: 1, owned: 0, wanted: 0, played: false }), "your 1 album in My List");
  assert.equal(
    guestSummaryText({ albums: 12, owned: 3, wanted: 0, played: true, quizPoints: 9 }),
    "your 12 albums in My List, 3 owned and today's quiz score (9)"
  );
  assert.equal(carriedText({ albums: 0, owned: 2, wanted: 1, played: true, quizPoints: 1 }), "Saved to your account: 2 owned, 1 on your wish list and today's quiz (1 point).");
});
