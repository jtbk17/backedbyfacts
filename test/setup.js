// Shared unit-test setup (AT-X.6): no test may reach the network. Any real
// fetch fails the test loudly. Tests that need fetch stub it themselves with
// vi.stubGlobal("fetch", ...); vi.unstubAllGlobals() restores this guard.
globalThis.fetch = async (input) => {
  const url = typeof input === "string" ? input : input && input.url;
  throw new Error(`Network access in a unit test: ${url}`);
};
