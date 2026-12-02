import { render, screen, fireEvent } from "@testing-library/react-native";
import TwoFactorScreen from "./2fa";
import { useAuthStore } from "@/auth/authStore";

const mockReplace = jest.fn();
jest.mock("expo-router", () => ({ useRouter: () => ({ replace: mockReplace, push: jest.fn() }) }));

// While a challenge is pending the root layout sends every signed-out route
// back to this screen; the link has to drop the challenge before it leaves.
it("Back to log in drops the pending challenge and goes to login", () => {
  useAuthStore.setState({ pending2fa: { method: "totp", challengeToken: "c1" }, error: null } as never);
  render(<TwoFactorScreen />);
  fireEvent.press(screen.getByTestId("back-to-login"));
  expect(useAuthStore.getState().pending2fa).toBeNull();
  expect(mockReplace).toHaveBeenCalledWith("/(auth)/login");
});
