import { render, screen, fireEvent, waitFor } from "@testing-library/react-native";
import VerifyScreen from "./verify";
import { useAuthStore } from "@/auth/authStore";

const mockReplace = jest.fn();
jest.mock("expo-router", () => ({ useRouter: () => ({ replace: mockReplace, push: jest.fn() }) }));

it("calls verifyEmail with the entered code", async () => {
  const verifyEmail = jest.fn().mockResolvedValue(undefined);
  useAuthStore.setState({ verifyEmail, pendingVerificationEmail: "t@x.com", error: null } as never);
  render(<VerifyScreen />);
  fireEvent.changeText(screen.getByTestId("code"), "123456");
  fireEvent.press(screen.getByTestId("verify"));
  await waitFor(() => expect(verifyEmail).toHaveBeenCalledWith("123456"));
});

// The root layout redirects every signed-out route back here while an email is
// pending, so this link is the only way out short of restarting the app.
it("Back to log in clears the pending verification and goes to login", () => {
  useAuthStore.setState({ pendingVerificationEmail: "typo@x.com", error: "Wrong code" } as never);
  render(<VerifyScreen />);
  fireEvent.press(screen.getByTestId("back-to-login"));
  expect(useAuthStore.getState().pendingVerificationEmail).toBeNull();
  expect(useAuthStore.getState().error).toBeNull();
  expect(mockReplace).toHaveBeenCalledWith("/(auth)/login");
});
