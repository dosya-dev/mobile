/**
 * A song's cover: the thumbnail when there is one, the note glyph when the
 * server refuses it (audio with no embedded art gets a 415 from /thumb) or
 * when the song's tags already say there is no art, so no tile is ever an
 * empty grey square.
 */
import { act, render, screen } from "@testing-library/react-native";
import { ListCover, artworkHint } from "./ListCover";

describe("ListCover", () => {
  it("shows the thumbnail while it loads", () => {
    render(<ListCover fileIds={["f1"]} size={44} />);
    expect(screen.getByTestId("music-cover-image")).toBeTruthy();
    expect(screen.queryByTestId("music-cover-fallback")).toBeNull();
  });

  it("falls back to the note when the image fails to load", () => {
    render(<ListCover fileIds={["f1"]} size={44} />);
    act(() => { screen.getByTestId("music-cover-image").props.onError({ error: "415" }); });
    expect(screen.queryByTestId("music-cover-image")).toBeNull();
    expect(screen.getByTestId("music-cover-fallback")).toBeTruthy();
  });

  it("does not request the thumbnail when the song is known to have no artwork", () => {
    render(<ListCover fileIds={["f1"]} size={44} hasArtwork={false} />);
    expect(screen.queryByTestId("music-cover-image")).toBeNull();
    expect(screen.getByTestId("music-cover-empty")).toBeTruthy();
  });

  it("still tries when the artwork is unknown or present", () => {
    render(<ListCover fileIds={["f1"]} size={44} hasArtwork />);
    expect(screen.getByTestId("music-cover-image")).toBeTruthy();
  });

  it("in a mosaic only the refused tile turns into a note", () => {
    render(<ListCover fileIds={["a", "b", "c", "d"]} size={160} />);
    const imgs = screen.getAllByTestId("music-cover-image");
    expect(imgs).toHaveLength(4);
    act(() => { imgs[1].props.onError({ error: "415" }); });
    expect(screen.getAllByTestId("music-cover-image")).toHaveLength(3);
    expect(screen.getAllByTestId("music-cover-fallback")).toHaveLength(1);
  });
});

describe("artworkHint", () => {
  it("is false only when the tags were read and held no picture", () => {
    expect(artworkHint({ has_artwork: 0, status: "done" })).toBe(false);
    expect(artworkHint({ has_artwork: 0, status: "none" })).toBe(false);
    expect(artworkHint({ has_artwork: 1, status: "done" })).toBe(true);
    // A failed read also stores 0; that is not "no art".
    expect(artworkHint({ has_artwork: 0, status: "error" })).toBeUndefined();
    expect(artworkHint({})).toBeUndefined();
    expect(artworkHint(null)).toBeUndefined();
  });
});
