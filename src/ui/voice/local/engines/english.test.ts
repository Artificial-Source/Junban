import { describe, expect, it } from "vitest";
import { dictionaryLookup, speakEnglish } from "./english.ts";
import dictionary from "./cmudict-en-us.txt?raw";
const lookup = (word: string) => dictionaryLookup(dictionary, word);
const say = (text: string) => speakEnglish(text, lookup);

describe("American English task speech", () => {
  it("uses dictionary pronunciations, including stress and names", () => {
    expect(say("Task")).toBe("tˈæsk");
    expect(say("Charlotte")).toBe(lookup("charlotte"));
    expect(say("API")).toBe("eɪ piː aɪ");
  });
  it("expands dates, times, abbreviations and quantities without dropping digits", () => {
    expect(say("Dr. Patel at 9:05 PM on 2026-12-03.")).toBe(
      say("doctor Patel at nine oh five PM on december third twenty twenty six."),
    );
    expect(say("Review 2,125 tasks; 12.05% done.")).toBe(
      say(
        "Review two thousand one hundred twenty five tasks; twelve point zero five percent done.",
      ),
    );
  });
  it("retains the currency as well as the amount", () => {
    expect(say("$12.50")).toBe(say("twelve dollars and fifty cents"));
    expect(say("£1.01")).toBe(say("one pound and one penny"));
  });
  it("pronounces unseen words without a network fallback", () => {
    expect(lookup("shavleigh")).toBeUndefined();
    expect(say("shavleigh")).toBe("ʃævlɛaɪ");
  });
});
