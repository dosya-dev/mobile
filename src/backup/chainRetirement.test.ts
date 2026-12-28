import {
  CHAIN_RETIRE_ON_EXTENSION, chainRetirementSwitch, decideChainRetirement, __setChainRetirementSwitch, type ChainRetirementInput,
} from "./chainRetirement";

const carrying: ChainRetirementInput = {
  retireOnExtension: true, extensionEnabled: true, extensionCompletedLast7d: 80, chainCompletedLast7d: 20,
  pendingUnderHostLimit: 12, pendingOverHostLimit: 0, iosMajorMinor: "26.1",
};

describe("decideChainRetirement", () => {
  it("retires the chain when every gate is open", () => {
    expect(decideChainRetirement(carrying)).toEqual({ retire: true, reason: "extension_carries" });
  });

  it.each<[string, Partial<ChainRetirementInput>]>([
    ["switch_off", { retireOnExtension: false }],
    ["ios_too_old", { iosMajorMinor: "26.0" }],
    ["ios_too_old", { iosMajorMinor: "26" }],
    ["ios_too_old", { iosMajorMinor: "18.7.2" }],
    ["ios_too_old", { iosMajorMinor: "" }],
    ["extension_off", { extensionEnabled: false }],
    ["rows_only_the_app_can_send", { pendingOverHostLimit: 1 }],
    ["too_few_completed", { extensionCompletedLast7d: 49, chainCompletedLast7d: 0 }],
    ["share_too_low", { extensionCompletedLast7d: 79, chainCompletedLast7d: 21 }],
  ])("keeps it: %s %j", (reason, patch) => {
    expect(decideChainRetirement({ ...carrying, ...patch })).toEqual({ retire: false, reason });
  });

  it.each<[string, Partial<ChainRetirementInput>]>([
    ["exactly fifty, nothing by the chain", { extensionCompletedLast7d: 50, chainCompletedLast7d: 0 }],
    ["a later minor version", { iosMajorMinor: "26.4.1" }],
    ["a later major version", { iosMajorMinor: "27.0" }],
    ["nothing pending", { pendingUnderHostLimit: 0 }],
  ])("retires it: %s", (_name, patch) => {
    expect(decideChainRetirement({ ...carrying, ...patch }).retire).toBe(true);
  });

  it("is off as shipped", () => {
    expect(CHAIN_RETIRE_ON_EXTENSION).toBe(false);
    expect(chainRetirementSwitch()).toBe(false);
    __setChainRetirementSwitch(true);
    expect(chainRetirementSwitch()).toBe(true);
    __setChainRetirementSwitch(null);
    expect(chainRetirementSwitch()).toBe(false);
  });
});
