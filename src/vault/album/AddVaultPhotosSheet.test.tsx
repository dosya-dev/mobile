import { fireEvent, render, screen } from "@testing-library/react-native";
import { AddVaultPhotosSheet } from "./AddVaultPhotosSheet";
import type { PhotoIndexEntry } from "./format.generated";

const entry = (fileId: string): PhotoIndexEntry =>
  ({ fileId, folderId: "root", ref: "0123456789abcdef", taken_at: Date.parse("2026-07-12T10:00:00Z") / 1000, w: 4, h: 3, kind: "image", thumb: null }) as PhotoIndexEntry;

function renderSheet(over: Partial<Parameters<typeof AddVaultPhotosSheet>[0]> = {}) {
  return render(
    <AddVaultPhotosSheet visible spaceId="ws-1" entries={[]} exclude={new Set()} busy={false} onClose={jest.fn()} onAdd={jest.fn()} {...over} />,
  );
}

describe("AddVaultPhotosSheet empty and error states", () => {
  it("a Space without photos says so", () => {
    renderSheet();
    expect(screen.getByTestId("vault-add-photos-empty")).toBeTruthy();
    expect(screen.getByText("No photos in this Space yet")).toBeTruthy();
  });

  it("every photo already in the album gets its own line, not \"no photos\"", () => {
    renderSheet({ entries: [entry("a")], exclude: new Set(["a"]) });
    expect(screen.getByTestId("vault-add-photos-all-in")).toBeTruthy();
    expect(screen.queryByTestId("vault-add-photos-empty")).toBeNull();
  });

  it("a failed index read shows the error state, and Try again calls onRetry", () => {
    const onRetry = jest.fn();
    renderSheet({ error: true, onRetry });
    expect(screen.getByTestId("vault-add-photos-error")).toBeTruthy();
    expect(screen.queryByTestId("vault-add-photos-empty")).toBeNull();
    fireEvent.press(screen.getByTestId("vault-add-photos-error-retry"));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});
