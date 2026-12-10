import { fireEvent, render, screen } from "@testing-library/react-native";
import { FolderPickerEmpty } from "./FolderPickerEmpty";

describe("FolderPickerEmpty", () => {
  it("spins while the folder loads", () => {
    render(<FolderPickerEmpty query={{ data: undefined, isError: false, refetch: jest.fn() }} />);
    expect(screen.getByTestId("picker-loading")).toBeTruthy();
    expect(screen.queryByText("No sub-folders")).toBeNull();
  });

  it("says there are no sub-folders and that this folder can still be picked", () => {
    render(<FolderPickerEmpty query={{ data: { pages: [] }, isError: false, refetch: jest.fn() }} />);
    expect(screen.getByText("No sub-folders")).toBeTruthy();
    expect(screen.getByText("You can still pick this folder with the button below.")).toBeTruthy();
  });

  it("shows the error state, not 'No sub-folders', and Try again refetches", () => {
    const refetch = jest.fn();
    render(<FolderPickerEmpty query={{ data: undefined, isError: true, refetch }} />);
    expect(screen.getByText("We couldn't load this")).toBeTruthy();
    expect(screen.queryByText("No sub-folders")).toBeNull();
    fireEvent.press(screen.getByTestId("picker-error-retry"));
    expect(refetch).toHaveBeenCalled();
  });
});
