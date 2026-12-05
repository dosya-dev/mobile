import { StyleSheet } from "react-native";
import { renderInLocale } from "../../test-utils/i18n-sweep";
import { render, screen, fireEvent } from "@testing-library/react-native";
import { TextField } from "./TextField";

it("toggles password visibility when the eye is pressed", () => {
  render(<TextField label="Password" testID="pw" value="secret" onChangeText={() => {}} secureTextEntry />);
  expect(screen.getByTestId("pw").props.secureTextEntry).toBe(true);
  fireEvent.press(screen.getByTestId("pw-eye"));
  expect(screen.getByTestId("pw").props.secureTextEntry).toBe(false);
});

it("renders no eye toggle for a plain field", () => {
  render(<TextField label="Email" testID="email" value="" onChangeText={() => {}} />);
  expect(screen.queryByTestId("email-eye")).toBeNull();
});

describe("TextField alignment in a right-to-left layout (iOS)", () => {
  // Like Text: an unset alignment is "natural", which iOS resolves from the app
  // bundle's localization, so Arabic placeholders sat on the left of the field.
  // A TextInput's alignment is physical on iOS (not swapped in RTL): "right".
  const align = () => (StyleSheet.flatten(screen.getByTestId("f").props.style) as { textAlign?: string }).textAlign;
  afterAll(async () => { await renderInLocale(<></>, "en"); });

  it.each(["ar", "he", "fa"] as const)("starts the text at the start edge in %s", async (locale) => {
    await renderInLocale(<TextField testID="f" value="" onChangeText={() => {}} />, locale);
    expect(align()).toBe("right");
  });

  it("keeps a code field centred", async () => {
    await renderInLocale(<TextField testID="f" mono value="" onChangeText={() => {}} />, "ar");
    expect(align()).toBe("center");
  });

  it("puts the code field's tracking compensation on the physical left in ar too", async () => {
    // The digits run left to right in every language, so letterSpacing's trailing
    // gap is always on the right; the compensating padding is physical.
    await renderInLocale(<TextField testID="f" mono value="" onChangeText={() => {}} />, "ar");
    const st = StyleSheet.flatten(screen.getByTestId("f").props.style) as { paddingLeft?: number; paddingStart?: number };
    expect(st.paddingLeft).toBe(8);
    expect(st.paddingStart).toBeUndefined();
  });

  it("adds nothing in en", async () => {
    await renderInLocale(<TextField testID="f" value="" onChangeText={() => {}} />, "en");
    expect(align()).toBeUndefined();
  });
});

describe("autofill hints (WCAG 1.3.5)", () => {
  const field = () => screen.getByTestId("f").props;

  it("defaults an email field to email autofill", () => {
    render(<TextField testID="f" value="" onChangeText={() => {}} keyboardType="email-address" />);
    expect(field().textContentType).toBe("emailAddress");
    expect(field().autoComplete).toBe("email");
  });

  it("defaults a secret field to the current password", () => {
    render(<TextField testID="f" value="" onChangeText={() => {}} secureTextEntry />);
    expect(field().textContentType).toBe("password");
    expect(field().autoComplete).toBe("current-password");
  });

  it("defaults a centred digit code to a one-time code", () => {
    render(<TextField testID="f" value="" onChangeText={() => {}} mono keyboardType="number-pad" />);
    expect(field().textContentType).toBe("oneTimeCode");
    expect(field().autoComplete).toBe("one-time-code");
  });

  it("gives a plain field no hint, and lets the caller override the defaults", () => {
    render(<TextField testID="f" value="" onChangeText={() => {}} />);
    expect(field().textContentType).toBeUndefined();
    expect(field().autoComplete).toBeUndefined();
    render(<TextField testID="f2" value="" onChangeText={() => {}} secureTextEntry textContentType="newPassword" autoComplete="new-password" />);
    expect(screen.getByTestId("f2").props.textContentType).toBe("newPassword");
    expect(screen.getByTestId("f2").props.autoComplete).toBe("new-password");
  });
});

describe("hint and error", () => {
  it("speaks the hint after the name", () => {
    render(<TextField testID="f" label="Code" hint="Six digits from the email" value="" onChangeText={() => {}} />);
    expect(screen.getByTestId("f").props.accessibilityHint).toBe("Six digits from the email");
  });

  it("names a label-less field from accessibilityLabel", () => {
    render(<TextField testID="f" accessibilityLabel="Email" placeholder="you@company.com" value="" onChangeText={() => {}} />);
    expect(screen.getByTestId("f").props.accessibilityLabel).toBe("Email");
  });

  it("shows the error as an alert, puts it in the field's hint and announces it on iOS", () => {
    const { AccessibilityInfo } = jest.requireActual("react-native");
    const spy = jest.spyOn(AccessibilityInfo, "announceForAccessibility").mockImplementation(() => {});
    render(<TextField testID="f" label="Email" hint="Work address" error="Enter a valid email" value="x" onChangeText={() => {}} />);
    const err = screen.getByTestId("f-error");
    expect(err.props.accessibilityRole).toBe("alert");
    expect(err.props.accessibilityLiveRegion).toBe("assertive");
    expect(screen.getByTestId("f").props.accessibilityHint).toBe("Enter a valid email Work address");
    expect(spy).toHaveBeenCalledWith("Enter a valid email");
    spy.mockRestore();
  });

  it("draws nothing extra without an error", () => {
    render(<TextField testID="f" label="Email" value="" onChangeText={() => {}} />);
    expect(screen.queryByTestId("f-error")).toBeNull();
  });
});

describe("TextField focus edge", () => {
  // The resting edge is input-border (3:1); focus has to be a visible change, so
  // the edge turns primary and doubles to 2px, taking the extra pixel out of the
  // padding so the text does not move.
  const style = () =>
    StyleSheet.flatten(screen.getByTestId("f").props.style) as {
      borderWidth?: number;
      borderColor?: string;
      paddingVertical?: number;
    };

  it("draws a 2px primary edge while focused and drops it on blur", () => {
    render(<TextField testID="f" value="" onChangeText={() => {}} />);
    expect(style().borderWidth).toBeUndefined();
    fireEvent(screen.getByTestId("f"), "focus");
    expect(style().borderWidth).toBe(2);
    expect(style().borderColor).toMatch(/^#[0-9a-f]{6}$/i);
    expect(style().paddingVertical).toBe(11);
    fireEvent(screen.getByTestId("f"), "blur");
    expect(style().borderWidth).toBeUndefined();
  });
});
