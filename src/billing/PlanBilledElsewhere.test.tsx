import { fireEvent, render, screen } from "@testing-library/react-native";
import { t } from "@/lib/i18n";
import { PlanBilledElsewhereRow, PlanDetailSheet, planDetailRows } from "./PlanBilledElsewhere";
import { useBillingSummary } from "./hooks";
import type { BillingSummary } from "./api";

jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
// The real hook waits for the Modal slide-out, which never fires under test.
jest.mock("@/ui/afterDismiss", () => ({ useAfterDismiss: () => ({ queue: (a: () => void) => a(), onDismiss: () => {} }) }));
jest.mock("./hooks", () => ({ useBillingSummary: jest.fn() }));

const summary = useBillingSummary as jest.Mock;

// 2027-01-14 12:00 UTC: the middle of the day, so no time zone moves the date.
const JAN_14_2027 = 1799928000;

const web: BillingSummary = {
  store: null,
  plan: { id: "pro", name: "Pro", storage_label: "1 TB" },
  interval: "year",
  usage: { used_label: "382 GB", limit_label: "1 TB" },
  subscription: { has_subscription: true, current_period_end: JAN_14_2027, cancel_at_period_end: false },
};

const values = (rows: { label: string; value: string }[]) => rows.map((r) => `${r.label}: ${r.value}`);

describe("planDetailRows", () => {
  it("lists billing, period, renewal and usage for a renewing web plan", () => {
    expect(values(planDetailRows("web_subscription", web, t))).toEqual([
      "Billed: On the web",
      "Billing period: Yearly",
      "Renews: Jan 14, 2027",
      "Storage used: 382 GB of 1 TB",
    ]);
  });

  it("says Ends for a web plan cancelled at period end", () => {
    const rows = planDetailRows("web_subscription", { ...web, interval: "month", subscription: { ...web.subscription!, cancel_at_period_end: true } }, t);
    expect(values(rows)).toContain("Ends: Jan 14, 2027");
    expect(values(rows)).toContain("Billing period: Monthly");
  });

  it("skips period and date for a web plan with no subscription (comped)", () => {
    const rows = planDetailRows("web_subscription", { ...web, subscription: { has_subscription: false, current_period_end: null, cancel_at_period_end: false } }, t);
    expect(values(rows)).toEqual(["Billed: On the web", "Storage used: 382 GB of 1 TB"]);
  });

  it("shows only Family plan and usage for a family member", () => {
    expect(values(planDetailRows("family_member", web, t))).toEqual(["Billed: Family plan", "Storage used: 382 GB of 1 TB"]);
  });

  it("reads the other store's product, renewal and provider", () => {
    const rows = planDetailRows("store_other_platform", {
      ...web,
      store: {
        provider: "google", plan_id: "pro", product_id: "dosya_1tb_monthly:monthly", expires_at: JAN_14_2027,
        grace_until: null, will_renew: false, period_type: "normal", environment: "production", conflict: false, manage_url: "x",
      },
    }, t);
    expect(values(rows)).toEqual([
      "Billed: Google Play",
      "Billing period: Monthly",
      "Ends: Jan 14, 2027",
      "Storage used: 382 GB of 1 TB",
    ]);
  });
});

describe("PlanBilledElsewhereRow", () => {
  it("states where a web plan is billed, with no link or address", () => {
    const onPress = jest.fn();
    render(<PlanBilledElsewhereRow reason="web_subscription" planName="Pro" onPress={onPress} />);
    expect(screen.getByText("Your plan")).toBeTruthy();
    expect(screen.getByText("Billed on the web, not through App Store.")).toBeTruthy();
    expect(screen.getByText("Pro")).toBeTruthy();
    fireEvent.press(screen.getByTestId("settings-plan-elsewhere"));
    expect(onPress).toHaveBeenCalled();
  });

  it("names the other store for a plan bought there", () => {
    render(<PlanBilledElsewhereRow reason="store_other_platform" onPress={() => {}} />);
    expect(screen.getByText("Billed through Google Play.")).toBeTruthy();
  });

  it("says family plan for a member", () => {
    render(<PlanBilledElsewhereRow reason="family_member" onPress={() => {}} />);
    expect(screen.getByText("Included in a family plan.")).toBeTruthy();
  });
});

describe("PlanDetailSheet", () => {
  beforeEach(() => jest.clearAllMocks());

  it("fetches the summary only while open", () => {
    summary.mockReturnValue({ data: undefined, isError: false });
    render(<PlanDetailSheet reason={null} onClose={() => {}} onContact={() => {}} />);
    expect(summary).toHaveBeenLastCalledWith(false);
  });

  it("shows the plan, its details and the explanation, and Done closes", () => {
    summary.mockReturnValue({ data: web, isError: false });
    const onClose = jest.fn();
    render(<PlanDetailSheet reason="web_subscription" planName="Pro" onClose={onClose} onContact={() => {}} />);
    expect(summary).toHaveBeenLastCalledWith(true);
    expect(screen.getByText("1 TB")).toBeTruthy();
    expect(screen.getByText("Jan 14, 2027")).toBeTruthy();
    expect(screen.getByText("This plan is billed on the web, not through App Store, so it can't be changed in the app.")).toBeTruthy();
    fireEvent.press(screen.getByTestId("plan-sheet-done"));
    expect(onClose).toHaveBeenCalled();
  });

  it("shows a spinner while loading and a message on error", () => {
    summary.mockReturnValue({ data: undefined, isError: false });
    const { rerender } = render(<PlanDetailSheet reason="web_subscription" onClose={() => {}} onContact={() => {}} />);
    expect(screen.getByTestId("plan-sheet-loading")).toBeTruthy();
    summary.mockReturnValue({ data: undefined, isError: true });
    rerender(<PlanDetailSheet reason="web_subscription" onClose={() => {}} onContact={() => {}} />);
    expect(screen.getByText("Something went wrong. Try again.")).toBeTruthy();
  });

  it("Contact us closes the sheet, then opens support", () => {
    summary.mockReturnValue({ data: web, isError: false });
    const onClose = jest.fn();
    const onContact = jest.fn();
    render(<PlanDetailSheet reason="web_subscription" onClose={onClose} onContact={onContact} />);
    fireEvent.press(screen.getByTestId("plan-sheet-contact"));
    expect(onClose).toHaveBeenCalled();
    expect(onContact).toHaveBeenCalled();
  });

  it("never shows a web address", () => {
    summary.mockReturnValue({ data: web, isError: false });
    render(<PlanDetailSheet reason="web_subscription" onClose={() => {}} onContact={() => {}} />);
    expect(screen.queryByText(/dosya\.dev|https?:|www\./i)).toBeNull();
  });
});
