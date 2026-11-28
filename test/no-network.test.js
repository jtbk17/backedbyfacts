// AT-X.6: the unit-test layer cannot reach the network, so no real AI is ever called.
import { describe, it, expect } from "vitest";

describe("AT-X.6 no network in unit tests", () => {
  it("a real fetch fails", async () => {
    await expect(fetch("https://api.anthropic.com/v1/messages")).rejects.toThrow(/Network access in a unit test/);
  });
});
