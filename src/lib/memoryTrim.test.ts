import { AppState } from "react-native";
import { Image as ExpoImage } from "expo-image";
import { watchMemoryTrim } from "./memoryTrim";

jest.mock("expo-image", () => ({ Image: { clearMemoryCache: jest.fn(async () => true) } }));

describe("watchMemoryTrim", () => {
  let handler: (s: string) => void = () => {};
  const remove = jest.fn();
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(AppState, "addEventListener").mockImplementation(((_e: string, h: (s: string) => void) => { handler = h; return { remove }; }) as never);
  });

  it("drops decoded pictures when the app goes to the background, and only then", () => {
    watchMemoryTrim();
    handler("inactive");
    handler("active");
    expect(ExpoImage.clearMemoryCache).not.toHaveBeenCalled();
    handler("background");
    expect(ExpoImage.clearMemoryCache).toHaveBeenCalledTimes(1);
  });

  it("never throws when the trim fails, and unsubscribes on cleanup", () => {
    (ExpoImage.clearMemoryCache as jest.Mock).mockRejectedValueOnce(new Error("no"));
    const stop = watchMemoryTrim();
    expect(() => handler("background")).not.toThrow();
    stop();
    expect(remove).toHaveBeenCalled();
  });
});
