import { render, screen, fireEvent } from "@testing-library/react-native";
import { Linking } from "react-native";
import SettingsScreen from "./settings";
import { useAuthStore } from "@/auth/authStore";
import { storeBillingAvailable } from "@/billing/revenuecat";
import { useEligibility, useStoreStatus } from "@/billing/hooks";

const mockPush = jest.fn();
jest.mock("expo-router", () => ({ useRouter: () => ({ push: mockPush }) }));
jest.mock("@/files/WorkspaceHeader", () => ({ WorkspaceHeader: () => null }));
jest.mock("@/profile/hooks", () => ({ useMe: () => ({ data: { plan: { id: "pro", name: "Pro" } } }) }));
jest.mock("@/workspace-dashboard/api", () => ({ useWorkspaceDashboard: () => ({ data: undefined }) }));
jest.mock("expo-constants", () => ({ __esModule: true, default: { expoConfig: { version: "0.0.0" } } }));
jest.mock("expo-application", () => ({ __esModule: true, nativeApplicationVersion: "1.0.1", nativeBuildVersion: "36" }));
jest.mock("@/files/cacheControl", () => ({ getCacheSizeBytes: jest.fn(async () => 0), clearCaches: jest.fn(async () => {}) }));
jest.mock("@/ui/toast", () => ({ toast: jest.fn() }));
jest.mock("@/billing/revenuecat", () => ({ storeBillingAvailable: jest.fn() }));
jest.mock("@/billing/hooks", () => ({ useEligibility: jest.fn(), useStoreStatus: jest.fn(), useBillingSummary: jest.fn(() => ({ data: undefined, isError: false })) }));
jest.mock("@/ui/afterDismiss", () => ({ useAfterDismiss: () => ({ queue: (a: () => void) => a(), onDismiss: () => {} }) }));

const available = storeBillingAvailable as jest.Mock;
const eligibility = useEligibility as jest.Mock;
const storeStatus = useStoreStatus as jest.Mock;

describe("Settings upgrade entry points", () => {
  beforeEach(() => {
    mockPush.mockClear();
    available.mockReturnValue(true);
    eligibility.mockReturnValue({ data: { can_purchase: true } });
    storeStatus.mockReturnValue({ data: null });
    useAuthStore.setState({ status: "signedIn", user: { id: "u", email: "a@b.com", name: "A", created_at: 1 }, pending2fa: null, error: null });
  });

  it("shows Get more space with the plan name and opens the paywall", () => {
    render(<SettingsScreen />);
    expect(screen.getByText("Get more space")).toBeTruthy();
    expect(screen.getByText("Pro")).toBeTruthy();
    fireEvent.press(screen.getByTestId("settings-upgrade"));
    expect(mockPush).toHaveBeenCalledWith("/upgrade");
  });

  it("still shows the row while eligibility is unknown", () => {
    eligibility.mockReturnValue({ data: undefined });
    render(<SettingsScreen />);
    expect(screen.getByTestId("settings-upgrade")).toBeTruthy();
  });

  it("replaces Get more space with Your plan when the plan is billed on the web", () => {
    eligibility.mockReturnValue({ data: { can_purchase: false, reason: "web_subscription" } });
    render(<SettingsScreen />);
    expect(screen.queryByTestId("settings-upgrade")).toBeNull();
    expect(screen.getByText("Your plan")).toBeTruthy();
    expect(screen.getByText("Billed on the web, not through App Store.")).toBeTruthy();
  });

  it("opens the plan sheet from the row, and Contact us opens live chat", () => {
    eligibility.mockReturnValue({ data: { can_purchase: false, reason: "web_subscription" } });
    render(<SettingsScreen />);
    expect(screen.queryByTestId("plan-sheet")).toBeNull();
    fireEvent.press(screen.getByTestId("settings-plan-elsewhere"));
    expect(screen.getByTestId("plan-sheet")).toBeTruthy();
    fireEvent.press(screen.getByTestId("plan-sheet-contact"));
    expect(mockPush).toHaveBeenCalledWith("/support-chat");
  });

  it("shows Your plan above Manage subscription for a plan from the other store", () => {
    eligibility.mockReturnValue({ data: { can_purchase: false, reason: "store_other_platform" } });
    storeStatus.mockReturnValue({ data: { provider: "google", manage_url: "https://play.google.com/store/account/subscriptions" } });
    render(<SettingsScreen />);
    expect(screen.getByText("Billed through Google Play.")).toBeTruthy();
    expect(screen.getByTestId("settings-manage-subscription")).toBeTruthy();
  });

  it("shows the family line for a family member", () => {
    eligibility.mockReturnValue({ data: { can_purchase: false, reason: "family_member" } });
    render(<SettingsScreen />);
    expect(screen.getByText("Included in a family plan.")).toBeTruthy();
  });

  it("hides the row when store billing is unavailable", () => {
    available.mockReturnValue(false);
    render(<SettingsScreen />);
    expect(screen.queryByTestId("settings-upgrade")).toBeNull();
  });

  it("shows Manage subscription for a store subscriber and opens manage_url", () => {
    storeStatus.mockReturnValue({ data: { provider: "apple", manage_url: "https://apps.apple.com/account/subscriptions" } });
    const open = jest.spyOn(Linking, "openURL").mockResolvedValue(true);
    render(<SettingsScreen />);
    fireEvent.press(screen.getByTestId("settings-manage-subscription"));
    expect(open).toHaveBeenCalledWith("https://apps.apple.com/account/subscriptions");
  });

  it("has no Manage subscription row without a store subscription", () => {
    render(<SettingsScreen />);
    expect(screen.queryByTestId("settings-manage-subscription")).toBeNull();
  });
});
