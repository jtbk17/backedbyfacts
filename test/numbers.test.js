// Phase 2a, R3: number normalisation (AT-2.4, AT-2.5 at the number level).
import { describe, it, expect } from "vitest";
import { extractNumbers, sourceNumbers, unsourcedNumbers, numberSpans, hasNumber } from "../public/shared/numbers.js";

const same = (a, b) => expect(extractNumbers(a)).toEqual(extractNumbers(b));

describe("R3 number formats", () => {
  it("AT-2.5: 1,000 = 1k = one thousand = 1 thousand; 1,000 ≠ 1,500", () => {
    for (const t of ["1k users", "one thousand users", "1 thousand users", "1000 users", "One Thousand users"]) same("1,000 users", t);
    expect(extractNumbers("1,000")).not.toEqual(extractNumbers("1,500"));
    expect(extractNumbers("1.5k")).toEqual(["1500"]);
    expect(extractNumbers("1.5k")).not.toEqual(extractNumbers("2k"));
  });

  it("number words: units, teens, tens, hyphenated, hundreds with 'and', scales", () => {
    expect(extractNumbers("twenty clients")).toEqual(["20"]);
    expect(extractNumbers("twenty-five clients")).toEqual(["25"]);
    expect(extractNumbers("twenty five clients")).toEqual(["25"]);
    expect(extractNumbers("thirteen stores")).toEqual(["13"]);
    expect(extractNumbers("one hundred and fifty staff")).toEqual(["150"]);
    expect(extractNumbers("two hundred staff")).toEqual(["200"]);
    expect(extractNumbers("3 hundred staff")).toEqual(["300"]);
    expect(extractNumbers("two million dollars")).toEqual(["2000000"]);
    same("$2 million", "two million dollars");
    expect(extractNumbers("twelve thousand three hundred and four")).toEqual(["12304"]);
    expect(extractNumbers("five teams")).toEqual(["5"]);
  });

  it("separate numbers stay separate: 'two and three', 'five, six'", () => {
    expect(extractNumbers("two and three teams")).toEqual(["2", "3"]);
    expect(extractNumbers("twenty and five")).toEqual(["20", "5"]);
    expect(extractNumbers("five six")).toEqual(["5", "6"]);
    expect(extractNumbers("twenty thirty")).toEqual(["20", "30"]);
  });

  it("per cent, percent, % and approximation words don't change the value", () => {
    for (const t of ["about 20 per cent", "around 20 percent", "~20%", "approximately 20%", "nearly 20 per cent", "over 20%", "more than 20%", "20%+", "twenty per cent"]) {
      expect(extractNumbers(t)).toEqual(["20"]);
    }
  });

  it("R3.3 no rounding: 25% ≠ 20%", () => {
    expect(unsourcedNumbers("grew traffic 25%", ["grew traffic ~20%"])).toEqual(["25"]);
    expect(unsourcedNumbers("grew traffic by about 20 per cent", ["grew traffic ~20%"])).toEqual([]);
  });

  it("R3.4 'one' alone is not a number in a line, but counts as evidence in a source", () => {
    expect(extractNumbers("one of the first hires")).toEqual([]);
    expect(extractNumbers("a one-off project")).toEqual([]);
    expect(hasNumber("one of the team")).toBe(false);
    expect(extractNumbers("one thousand users")).toEqual(["1000"]);
    expect(sourceNumbers("trained one new hire")).toEqual(["1"]);
    expect(unsourcedNumbers("trained 1 new hire", ["trained one new hire"])).toEqual([]);
  });

  it("not numbers: plural scales without a number, words containing number words", () => {
    expect(extractNumbers("thousands of users")).toEqual([]);
    expect(extractNumbers("hundreds of tickets")).toEqual([]);
    expect(extractNumbers("someone often attended, tension, tenure, fortnight, eightfold")).toEqual([]);
    expect(extractNumbers("the first and second quarter")).toEqual([]);
  });

  it("existing behaviour kept: separators, decimals, scale letters, glued letters", () => {
    expect(extractNumbers("1,200 and 3.50 and 40%")).toEqual(["1200", "3.5", "40"]);
    expect(extractNumbers("$3M budget, 10km run, B2B, Q3")).toEqual(["3000000", "10", "2", "3"]);
  });

  it("spans cover number words for highlighting", () => {
    const text = "Served twenty-five clients";
    const [span] = numberSpans(text);
    expect(text.slice(span.start, span.end)).toBe("twenty-five");
    expect(span.value).toBe("25");
  });
});
