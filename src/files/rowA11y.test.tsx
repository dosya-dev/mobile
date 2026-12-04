import { fireEvent, render, screen } from "@testing-library/react-native";
import { Gesture } from "react-native-gesture-handler";
import { FileRow } from "./FileRow";
import { FolderRow } from "./FolderRow";
import { FileCard } from "./FileCard";
import { FolderCard } from "./FolderCard";
import type { FileItem, FolderItem } from "./types";

// Screen-reader access to a file or folder row: a row is one Pressable, so the
// more button, the swipe buttons and the status marks inside it are not
// separately reachable. Each must exist as a custom action or in the label.

const HIDDEN = { includeHiddenElements: true } as const;

const file = {
  id: "f1", name: "report.pdf", size_bytes: 5 * 1024 * 1024, mime_type: "application/pdf",
  extension: "pdf", created_at: 1700000000, updated_at: 1700000000, current_version: 1,
  lock_mode: "none", share_count: 0, comment_count: 0,
} as FileItem;

const folder: FolderItem = {
  id: "d1", name: "Vacation", created_at: 1700000000, lock_mode: "none",
  file_count: 3, is_synced: 0, is_hidden: 0, hidden_mode: "none",
};

const act = (el: ReturnType<typeof screen.getByTestId>, actionName: string) =>
  fireEvent(el, "accessibilityAction", { nativeEvent: { actionName } });

const names = (el: ReturnType<typeof screen.getByTestId>) =>
  (el.props.accessibilityActions as { name: string }[]).map((a) => a.name);

describe("FileRow for screen readers", () => {
  const row = () => screen.getByRole("button", { name: /report\.pdf/ });

  it("speaks name, kind, size, date and status marks in one label", () => {
    render(<FileRow file={{ ...file, lock_mode: "full_lock", is_hidden: 1, share_count: 2 } as FileItem} onPress={() => {}} />);
    const label = row().props.accessibilityLabel as string;
    expect(label).toMatch(/^report\.pdf, PDF, 5\.0 MB, /);
    expect(label).toMatch(/Locked/);
    expect(label).toMatch(/Hidden/);
    expect(label).toMatch(/Shared/);
  });

  it("offers More actions, Select and Delete as actions that run the row's callbacks", () => {
    const onMore = jest.fn();
    const onSelect = jest.fn();
    const onDelete = jest.fn();
    const onPress = jest.fn();
    render(<FileRow file={file} onPress={onPress} onMore={onMore} onSelect={onSelect} onDelete={onDelete} />);
    expect(names(row())).toEqual(["activate", "more", "select", "delete"]);
    act(row(), "more");
    act(row(), "select");
    act(row(), "delete");
    act(row(), "activate");
    expect(onMore).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onDelete).toHaveBeenCalledTimes(1);
    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it("lists only the actions the row can perform", () => {
    render(<FileRow file={file} onPress={() => {}} />);
    expect(names(row())).toEqual(["activate"]);
  });

  it("in selection mode the select action toggles and reads Deselect once ticked", () => {
    const onToggleSelect = jest.fn();
    render(<FileRow file={file} onPress={() => {}} onMore={() => {}} selectable selected onToggleSelect={onToggleSelect} />);
    const actions = row().props.accessibilityActions as { name: string; label?: string }[];
    expect(actions).toEqual([{ name: "activate" }, { name: "select", label: "Deselect" }]);
    act(row(), "select");
    expect(onToggleSelect).toHaveBeenCalledTimes(1);
  });

  it("keeps the nested more button labelled, out of the reader's way, and a 44pt target", () => {
    render(<FileRow file={file} onPress={() => {}} onMore={() => {}} />);
    const more = screen.getByTestId("more-f1", HIDDEN);
    expect(more.props.accessibilityLabel).toBe("More actions");
    expect(more.props.importantForAccessibility).toBe("no-hide-descendants");
    expect(more.props.hitSlop).toBe(12);
  });
});

describe("FolderRow for screen readers", () => {
  it("says it is a folder with its item count, and offers More actions", () => {
    const onMore = jest.fn();
    render(<FolderRow folder={{ ...folder, lock_mode: "full_lock" }} onPress={() => {}} onMore={onMore} />);
    const row = screen.getByRole("button", { name: /Vacation/ });
    expect(row.props.accessibilityLabel).toBe("Vacation, Folder, 3 items, Locked");
    act(row, "more");
    expect(onMore).toHaveBeenCalledTimes(1);
  });
});

describe("grid tiles for screen readers", () => {
  const drag = { gesture: Gesture.Pan().withTestId("tile-drag"), key: "k" };

  // With a drag handle the hold belongs to the gesture and long press does
  // nothing, so the action is the only way a screen reader reaches More.
  it("FileCard runs More actions even with a drag handle", () => {
    const onMore = jest.fn();
    render(<FileCard file={file} onPress={() => {}} onMore={onMore} drag={drag} />);
    const tile = screen.getByTestId("card-f1");
    expect(tile.props.accessibilityRole).toBe("button");
    expect(tile.props.accessibilityLabel).toMatch(/^report\.pdf, PDF/);
    act(tile, "more");
    expect(onMore).toHaveBeenCalledTimes(1);
  });

  it("FolderCard runs More actions even with a drag handle", () => {
    const onMore = jest.fn();
    const onDelete = jest.fn();
    render(<FolderCard folder={folder} onPress={() => {}} onMore={onMore} onDelete={onDelete} drag={drag} />);
    const tile = screen.getByTestId("folder-card-d1");
    expect(names(tile)).toEqual(["activate", "more", "delete"]);
    act(tile, "more");
    act(tile, "delete");
    expect(onMore).toHaveBeenCalledTimes(1);
    expect(onDelete).toHaveBeenCalledTimes(1);
  });
});
