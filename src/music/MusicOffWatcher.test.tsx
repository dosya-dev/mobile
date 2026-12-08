import { render } from "@testing-library/react-native";
import { MusicOffWatcher } from "./MusicOffWatcher";
import { clearMusicQueue } from "@/player/controller";

let mockState: "loading" | "on" | "off" = "on";
jest.mock("./useMusicEnabled", () => ({ useMusicState: () => mockState }));
jest.mock("@/player/controller", () => ({ clearMusicQueue: jest.fn(async () => {}) }));

beforeEach(() => { jest.clearAllMocks(); mockState = "on"; });

describe("MusicOffWatcher", () => {
  it("clears the Music queue when Music goes from on to off", () => {
    const r = render(<MusicOffWatcher />);
    expect(clearMusicQueue).not.toHaveBeenCalled();
    mockState = "loading";
    r.rerender(<MusicOffWatcher />);
    expect(clearMusicQueue).not.toHaveBeenCalled();
    mockState = "off";
    r.rerender(<MusicOffWatcher />);
    expect(clearMusicQueue).toHaveBeenCalledTimes(1);
    r.rerender(<MusicOffWatcher />);
    expect(clearMusicQueue).toHaveBeenCalledTimes(1);
  });

  it("does nothing when Music was never on", () => {
    mockState = "loading";
    const r = render(<MusicOffWatcher />);
    mockState = "off";
    r.rerender(<MusicOffWatcher />);
    expect(clearMusicQueue).not.toHaveBeenCalled();
  });
});
