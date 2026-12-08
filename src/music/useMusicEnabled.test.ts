import { musicEnabledFor } from "./useMusicEnabled";

jest.mock("@/files/hooks", () => ({ useWorkspaces: () => ({ data: [] }) }));

describe("musicEnabledFor", () => {
  const perms = { access_music: true };
  it("is on when switched on and permitted", () => expect(musicEnabledFor({ music_enabled: 1 }, perms)).toBe(true));
  it("is off in an E2EE workspace", () => expect(musicEnabledFor({ music_enabled: 1, e2ee_mode: 1 }, perms)).toBe(false));
  it("fails closed without permissions", () => {
    expect(musicEnabledFor({ music_enabled: 1 }, undefined)).toBe(false);
    expect(musicEnabledFor({ music_enabled: 1 }, { access_music: false })).toBe(false);
  });
  it("is off when the switch is off or the workspace unknown", () => {
    expect(musicEnabledFor({ music_enabled: 0 }, perms)).toBe(false);
    expect(musicEnabledFor(undefined, perms)).toBe(false);
  });
});
