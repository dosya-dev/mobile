import { render, screen, act, waitFor } from "@testing-library/react-native";
import { RingFiles } from "./RingFiles";
import type { RingFile } from "./ringFileSource";

const pool: RingFile[] = Array.from({ length: 10 }, (_, i) => ({ key: `f${i}`, kind: "photo" as const, uri: `ph://f${i}` }));
type Node = { props: { recyclingKey?: unknown; source?: { uri?: string } } };
const shown = (): string[] =>
  screen.UNSAFE_root
    .findAll((n: Node) => typeof n.props.recyclingKey === "string" && !!n.props.source?.uri, { deep: false })
    .map((n: Node) => n.props.recyclingKey as string);

afterEach(() => {
  jest.useRealTimers();
});

describe("RingFiles - a stream of files, not the same few on a loop", () => {
  it("uploading sends one new file after another into the ring", () => {
    jest.useFakeTimers();
    render(<RingFiles mode="uploading" files={pool} box={300} radius={132} ring={95} />);
    expect(shown()).toEqual(["f0"]);
    act(() => {
      jest.advanceTimersByTime(700 * 8);
    });
    const now = shown();
    // Finished trips leave, and later files from the pool have come in.
    expect(now.length).toBeLessThanOrEqual(5);
    expect(now).not.toContain("f0");
    expect(now).toContain("f8");
  });

  it("checking replaces each ticked file with the next one from the library", async () => {
    render(<RingFiles mode="checking" files={pool} box={300} radius={132} ring={95} />);
    expect(shown().sort()).toEqual(["f0", "f1", "f2", "f3", "f4", "f5"]);
    await waitFor(() => expect(shown().some((k) => ["f6", "f7", "f8", "f9"].includes(k))).toBe(true));
    // Still six places on the orbit.
    expect(shown()).toHaveLength(6);
  });

  it("a small library fills only as many places as it has files", () => {
    render(<RingFiles mode="checking" files={pool.slice(0, 2)} box={300} radius={132} ring={95} />);
    expect(shown()).toHaveLength(2);
  });
});
