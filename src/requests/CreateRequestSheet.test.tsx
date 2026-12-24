import { fireEvent, render, screen } from "@testing-library/react-native";
import { StyleSheet } from "react-native";
import { SafeAreaInsetsContext } from "react-native-safe-area-context";
import { CreateRequestSheet, type CreateRequestValues } from "./CreateRequestSheet";

/** A three-button Android navigation bar - the case that hid the submit button. */
const NAV_BAR = 48;

const noop = () => {};

function renderSheet(onSubmit: (v: CreateRequestValues) => void = noop) {
  return render(
    <SafeAreaInsetsContext.Provider value={{ top: 24, bottom: NAV_BAR, left: 0, right: 0 }}>
      <CreateRequestSheet visible busy={false} resultUrl={null} onSubmit={onSubmit} onClose={noop} onCopyResult={noop} />
    </SafeAreaInsetsContext.Provider>
  );
}

// The sheet is a Modal, which renders in its own window OUTSIDE the screen's
// SafeAreaView - so it must ask for the bottom inset itself. With a fixed pb-8
// (32dp) the Create button's lower half sat behind the ~48dp three-button bar.
it("keeps the submit button clear of the system navigation bar", () => {
  renderSheet();
  expect(screen.getByTestId("create-submit")).toBeTruthy();
  const style = StyleSheet.flatten(screen.getByTestId("create-sheet-panel").props.style);
  expect(style.paddingBottom).toBeGreaterThan(NAV_BAR);
});

// A page without what was typed reaches fewer people, or takes files from
// more, than the one that was asked for.
describe("what was typed is used or refused", () => {
  const type = (id: string, text: string) => fireEvent.changeText(screen.getByTestId(id), text);
  const press = (id: string) => fireEvent.press(screen.getByTestId(id));
  const draft = () => screen.getByTestId("create-emails").props.value;

  it("invites an address that is still in the field", () => {
    const onSubmit = jest.fn();
    renderSheet(onSubmit);
    type("create-emails", "ada@example.com");
    press("create-email-add");
    type("create-emails", "Grace@Example.com, ada@example.com");
    // The button counts everybody it is about to invite.
    expect(screen.getByText("Create and invite 2")).toBeTruthy();
    press("create-submit");
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit.mock.calls[0][0].emails).toEqual(["ada@example.com", "grace@example.com"]);
  });

  it("keeps a mistyped address in the field, says so, and makes no page until it is right", () => {
    const onSubmit = jest.fn();
    renderSheet(onSubmit);
    type("create-emails", "Ada Lovelace <ada@example.com>, grace@example");
    press("create-email-add");
    expect(screen.getByTestId("create-email-ada@example.com")).toBeTruthy();
    expect(draft()).toBe("grace@example");
    expect(screen.getByTestId("create-emails-error")).toHaveTextContent("Enter a valid email address");

    press("create-submit");
    expect(onSubmit).not.toHaveBeenCalled();
    expect(draft()).toBe("grace@example");

    type("create-emails", "grace@example.com");
    expect(screen.queryByTestId("create-emails-error")).toBeNull();
    press("create-submit");
    expect(onSubmit.mock.calls[0][0].emails).toEqual(["ada@example.com", "grace@example.com"]);
  });

  it("stops at a mistyped address that was never added to the list", () => {
    const onSubmit = jest.fn();
    renderSheet(onSubmit);
    type("create-emails", "ada@example.com grace@example");
    press("create-submit");
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByTestId("create-email-ada@example.com")).toBeTruthy();
    expect(draft()).toBe("grace@example");
    expect(screen.getByTestId("create-emails-error")).toBeTruthy();
  });

  it.each([["eight spaces", " ".repeat(8)], ["one space", " "]])("makes no page with %s as the password", (_what, typed) => {
    const onSubmit = jest.fn();
    renderSheet(onSubmit);
    type("create-password", typed);
    press("create-submit");
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByTestId("create-password-error")).toBeTruthy();

    type("create-password", "correct horse");
    press("create-submit");
    expect(onSubmit.mock.calls[0][0].password).toBe("correct horse");
  });

  it("makes a page nobody is invited to when the field is empty", () => {
    const onSubmit = jest.fn();
    renderSheet(onSubmit);
    type("create-emails", "  ");
    press("create-submit");
    expect(onSubmit.mock.calls[0][0]).toMatchObject({ emails: [], password: "" });
  });
});
