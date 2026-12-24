import { Linking } from "react-native";
import { act, render, screen, fireEvent, waitFor } from "@testing-library/react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import WorkspaceSettingsScreen from "./workspace-settings";
import {
  getWorkspaceDetail, getRoles, getTeam, updateWorkspaceName, updateWorkspaceSettings, type WorkspaceDetail,
} from "@/workspace/api";
import { useWorkspaceStore } from "@/files/workspaceStore";
import { ApiError } from "@/api";
import { toast } from "@/ui/toast";

const mockRouter = { push: jest.fn(), replace: jest.fn() };
jest.mock("expo-router", () => ({ Stack: { Screen: () => null }, useRouter: () => mockRouter }));
jest.mock("@/files/WorkspaceHeader", () => ({ WorkspaceHeader: () => null }));
jest.mock("@/ui/toast", () => ({ toast: jest.fn() }));
// Covered by src/ai-search/AiSearchSection.test.tsx; it fetches on its own.
jest.mock("@/ai-search/AiSearchSection", () => ({ AiSearchSection: () => null }));
jest.mock("@/workspace/api", () => ({
  getWorkspaceDetail: jest.fn(),
  getRoles: jest.fn(),
  getTeam: jest.fn(),
  updateWorkspaceName: jest.fn(),
  updateWorkspaceSettings: jest.fn(),
  transferOwnership: jest.fn(),
  leaveWorkspace: jest.fn(),
}));

/** The caller's permission map, swapped per test. */
const mockMe = { current: {} as Record<string, boolean> };
jest.mock("@/workspace/usePermissions", () => ({
  usePermissions: () => ({
    roleId: "role_c1",
    permissions: mockMe.current,
    can: (p: string) => mockMe.current[p] ?? false,
  }),
}));

const mockDetail = getWorkspaceDetail as jest.MockedFunction<typeof getWorkspaceDetail>;
const mockRoles = getRoles as jest.MockedFunction<typeof getRoles>;
const mockTeam = getTeam as jest.MockedFunction<typeof getTeam>;

/** Every rule off, as the server sends them: the columns are 0 and 1. */
const RULES_OFF = {
  require_2fa: 0, disable_password_login: 0, disable_share_links: 0, force_share_password: 0,
  download_tracking: 0, notify_on_upload: 0, record_upload_origin: 0,
};
const DETAIL: WorkspaceDetail = {
  workspace: {
    id: "w1", name: "Acme", slug: "acme", icon_initials: "AC", icon_color: "#22c55e", icon_image_url: null,
    owner_id: "u9", default_region: "eu", created_at: 1700000000, storage_used_bytes: 10,
  },
  settings: { ...RULES_OFF, max_file_size_gb: 5, max_total_storage_gb: 100, require_2fa: 1, session_timeout_minutes: 30, share_max_expiry_days: null, download_rate_limit: null },
  role_id: "role_c1",
  is_owner: false,
  plan: "team",
  storage: { used: 10, total: 100, free: 90 },
};

function renderScreen() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { gcTime: 0 } } });
  return render(<QueryClientProvider client={qc}><WorkspaceSettingsScreen /></QueryClientProvider>);
}

describe("WorkspaceSettingsScreen permission gating", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    useWorkspaceStore.setState({ activeId: "w1" });
    mockDetail.mockResolvedValue(DETAIL);
    mockRoles.mockResolvedValue({ roles: [{ id: "role_c1", name: "Ops", is_custom: true, permissions: { upload_files: true } }], all_permissions: [] });
  });

  it("shows the name read-only without change_workspace_name", async () => {
    mockMe.current = {};
    renderScreen();
    await waitFor(() => expect(screen.getByTestId("ws-name-readonly")).toBeTruthy());
    expect(screen.queryByTestId("ws-name")).toBeNull();
    expect(screen.queryByTestId("ws-name-save")).toBeNull();
  });

  it("keeps the name editable with change_workspace_name", async () => {
    mockMe.current = { change_workspace_name: true };
    renderScreen();
    await waitFor(() => expect(screen.getByTestId("ws-name")).toBeTruthy());
    expect(screen.queryByTestId("ws-name-readonly")).toBeNull();
  });

  it("gates each hard limit on its own change_* permission", async () => {
    mockMe.current = { change_total_storage_cap: true };
    renderScreen();
    await waitFor(() => expect(screen.getByTestId("limit-max_total_storage_gb")).toBeTruthy());
    // Editable field present for the granted one, read-only row for the rest.
    expect(screen.queryByTestId("limit-max_file_size_gb")).toBeNull();
    expect(screen.getByTestId("limit-readonly-max_file_size_gb")).toBeTruthy();
    expect(screen.getByText("5 GB")).toBeTruthy();
  });

  it("makes the security section read-only without manage_settings", async () => {
    mockMe.current = {};
    renderScreen();
    await waitFor(() => expect(screen.getByTestId("sec-require_2fa")).toBeTruthy());
    expect(screen.getByTestId("sec-require_2fa").props.disabled).toBe(true);
    expect(screen.queryByTestId("sec-session_timeout_minutes")).toBeNull();
    expect(screen.getByTestId("sec-readonly-session_timeout_minutes")).toBeTruthy();
  });

  it("points at the web app for editing roles", async () => {
    mockMe.current = {};
    const open = jest.spyOn(Linking, "openURL").mockResolvedValue(true);
    renderScreen();
    await waitFor(() => expect(screen.getByTestId("roles-open-web")).toBeTruthy());
    fireEvent.press(screen.getByTestId("roles-open-web"));
    expect(open).toHaveBeenCalledWith("https://app.dosya.dev/settings#roles");
  });

  it("has no Personas entry: Personas settings are each member's own, reached from Personas itself", async () => {
    mockMe.current = {};
    renderScreen();
    await waitFor(() => expect(screen.getByTestId("ws-name-readonly")).toBeTruthy());
    expect(screen.queryByTestId("personas-settings-entry")).toBeNull();
    expect(screen.queryByText("Personas settings")).toBeNull();
  });
});

describe("WorkspaceSettingsScreen empty and error states", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockMe.current = {};
    useWorkspaceStore.setState({ activeId: "w1" });
    mockDetail.mockResolvedValue(DETAIL);
    mockRoles.mockResolvedValue({ roles: [{ id: "role_c1", name: "Ops", is_custom: true, permissions: { upload_files: true } }], all_permissions: [] });
  });

  it("a failed settings load is an error with Try again, and Try again refetches", async () => {
    mockDetail.mockReset();
    mockDetail.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(DETAIL);
    renderScreen();
    await waitFor(() => expect(screen.getByTestId("ws-settings-error")).toBeTruthy());
    fireEvent.press(screen.getByTestId("ws-settings-error-retry"));
    await waitFor(() => expect(screen.getByTestId("ws-name-readonly")).toBeTruthy());
    expect(mockDetail).toHaveBeenCalledTimes(2);
  });

  it("a failed roles read says so with Try again, not 'No roles'", async () => {
    mockRoles.mockReset();
    mockRoles.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce({ roles: [{ id: "role_c1", name: "Ops", is_custom: true, permissions: { upload_files: true } }], all_permissions: [] });
    renderScreen();
    await waitFor(() => expect(screen.getByTestId("roles-error")).toBeTruthy());
    expect(screen.queryByTestId("roles-empty")).toBeNull();
    fireEvent.press(screen.getByTestId("roles-retry"));
    expect(await screen.findByText("Ops")).toBeTruthy();
  });

  it("the transfer sheet with nobody to hand it to points at inviting someone", async () => {
    mockDetail.mockResolvedValue({ ...DETAIL, is_owner: true, role_id: "role_owner" });
    mockTeam.mockResolvedValue({ members: [{ membership_id: "m1", user_id: "u9", role_id: "role_owner", name: "Me", email: "me@x.com", avatar_url: null, joined_at: 1, is_you: true }] } as never);
    renderScreen();
    fireEvent.press(await screen.findByText("Transfer ownership"));
    await waitFor(() => expect(screen.getByTestId("transfer-empty")).toBeTruthy());
    expect(screen.getByTestId("transfer-empty-title")).toHaveTextContent("There's no one to hand it to");
    fireEvent.press(screen.getByTestId("transfer-invite"));
    expect(mockRouter.push).toHaveBeenCalledWith("/teams");
    await waitFor(() => expect(screen.queryByTestId("transfer-sheet")).toBeNull());
  });

  it("a failed member read in the transfer sheet is an error with Try again", async () => {
    mockDetail.mockResolvedValue({ ...DETAIL, is_owner: true, role_id: "role_owner" });
    mockTeam.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce({ members: [] } as never);
    renderScreen();
    fireEvent.press(await screen.findByText("Transfer ownership"));
    await waitFor(() => expect(screen.getByTestId("transfer-error")).toBeTruthy());
    fireEvent.press(screen.getByTestId("transfer-error-retry"));
    await waitFor(() => expect(screen.getByTestId("transfer-empty")).toBeTruthy());
  });
});

// The switcher is the title of this screen, so it stays open while the
// workspace changes. What it holds of the first one must not reach the second.
describe("WorkspaceSettingsScreen after switching the workspace", () => {
  const SECOND: WorkspaceDetail = {
    ...DETAIL,
    workspace: { ...DETAIL.workspace, id: "w2", name: "Beta", slug: "beta" },
    settings: { ...RULES_OFF, max_file_size_gb: 7, max_total_storage_gb: 300, session_timeout_minutes: 60 },
  };
  const switchTo = (id: string) => act(async () => { useWorkspaceStore.setState({ activeId: id }); });
  const field = (id: string) => screen.getByTestId(id).props.value as string;

  beforeEach(async () => {
    jest.clearAllMocks();
    mockMe.current = { change_workspace_name: true, change_max_file_size: true, change_total_storage_cap: true, manage_settings: true };
    useWorkspaceStore.setState({ activeId: "w1" });
    mockDetail.mockImplementation(async (id) => (id === "w2" ? SECOND : DETAIL));
    mockRoles.mockResolvedValue({ roles: [], all_permissions: [] });
    // Both were opened before, so the second one shows without a loading screen.
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { gcTime: 0 } } });
    qc.setQueryData(["workspace-detail", "w1"], DETAIL);
    qc.setQueryData(["workspace-detail", "w2"], SECOND);
    render(<QueryClientProvider client={qc}><WorkspaceSettingsScreen /></QueryClientProvider>);
    await waitFor(() => expect(field("ws-name")).toBe("Acme"));
  });

  it("shows the name of the second one, and Save has nothing to write", async () => {
    await switchTo("w2");
    await waitFor(() => expect(field("ws-name")).toBe("Beta"));
    fireEvent.press(screen.getByTestId("ws-name-save"));
    expect(updateWorkspaceName).not.toHaveBeenCalled();
  });

  it("drops what was typed for the first one", async () => {
    fireEvent.changeText(screen.getByTestId("ws-name"), "Acme Ltd");
    fireEvent.changeText(screen.getByTestId("limit-max_total_storage_gb"), "50");
    fireEvent.changeText(screen.getByTestId("sec-session_timeout_minutes"), "5");
    expect(screen.getByTestId("limit-save-max_total_storage_gb")).toBeTruthy();
    await switchTo("w2");
    await waitFor(() => expect(field("limit-max_total_storage_gb")).toBe("300"));
    expect(field("ws-name")).toBe("Beta");
    expect(field("sec-session_timeout_minutes")).toBe("60");
    expect(screen.queryByTestId("limit-save-max_total_storage_gb")).toBeNull();
    expect(screen.queryByTestId("sec-save-session_timeout_minutes")).toBeNull();
    expect(updateWorkspaceSettings).not.toHaveBeenCalled();
  });

  it("does not show a switch of the first one as the second's", async () => {
    mockDetail.mockImplementation(async (id) => (id === "w2" ? SECOND : { ...DETAIL, settings: { ...DETAIL.settings, disable_share_links: 1 } }));
    await act(async () => { fireEvent(screen.getByTestId("sec-disable_share_links"), "valueChange", true); });
    expect(updateWorkspaceSettings).toHaveBeenCalledWith("w1", { disable_share_links: true });
    expect(screen.getByTestId("sec-disable_share_links").props.value).toBe(true);
    await switchTo("w2");
    await waitFor(() => expect(field("ws-name")).toBe("Beta"));
    expect(screen.getByTestId("sec-disable_share_links").props.value).toBe(false);
  });
});

describe("WorkspaceSettingsScreen security rules", () => {
  /** workspace_settings of w1. A test may lose an answer or refuse a write. */
  let row: Record<string, unknown>;
  let write: (patch: Record<string, unknown>) => Promise<void>;
  const store = (patch: Record<string, unknown>) => {
    for (const [k, v] of Object.entries(patch)) row[k] = v ? 1 : 0;
  };
  const rule = (key: string) => screen.getByTestId(`sec-${key}`).props;
  const flip = (key: string, on: boolean) => act(async () => { fireEvent(screen.getByTestId(`sec-${key}`), "valueChange", on); });
  const open = async () => {
    renderScreen();
    await screen.findByTestId("sec-disable_share_links");
  };

  beforeEach(() => {
    jest.clearAllMocks();
    mockMe.current = { manage_settings: true };
    useWorkspaceStore.setState({ activeId: "w1" });
    row = { ...DETAIL.settings };
    write = async (patch) => store(patch);
    mockDetail.mockReset();
    mockDetail.mockImplementation(async () => ({ ...DETAIL, settings: { ...row } }));
    (updateWorkspaceSettings as jest.Mock).mockImplementation((_id: string, patch: Record<string, unknown>) => write(patch));
    mockRoles.mockResolvedValue({ roles: [], all_permissions: [] });
  });
  afterEach(() => { (updateWorkspaceSettings as jest.Mock).mockReset(); });

  it("shows a rule the server stores as 1 as on, and one stored as 0 as off", async () => {
    row.force_share_password = 1;
    await open();
    expect(rule("require_2fa").value).toBe(true);
    expect(rule("force_share_password").value).toBe(true);
    expect(rule("disable_share_links").value).toBe(false);
    await flip("require_2fa", false);
    expect(updateWorkspaceSettings).toHaveBeenCalledWith("w1", { require_2fa: false });
    expect(rule("require_2fa").value).toBe(false);
  });

  it("leaves out what the server keeps from this role, instead of showing it as off", async () => {
    // What GET /api/workspaces/:id sends to a role without access_settings.
    mockMe.current = {};
    row = {
      workspace_id: "w1", max_file_size_gb: 5, max_total_storage_gb: 100, max_storage_per_member_gb: null, max_concurrent_uploads: 20,
      notify_on_upload: 1, auto_share_link: 0, share_max_expiry_days: 30, disable_share_links: 0, force_share_password: 1,
    };
    await open();
    expect(rule("force_share_password").value).toBe(true);
    expect(rule("notify_on_upload").value).toBe(true);
    for (const id of ["sec-require_2fa", "sec-disable_password_login", "sec-download_tracking", "sec-record_upload_origin", "sec-readonly-session_timeout_minutes", "sec-readonly-download_rate_limit"]) {
      expect(screen.queryByTestId(id)).toBeNull();
    }
    expect(screen.getByTestId("sec-readonly-share_max_expiry_days")).toBeTruthy();
  });

  it("claims nothing about rules for a workspace without stored settings", async () => {
    mockDetail.mockImplementation(async () => ({ ...DETAIL, settings: null }));
    renderScreen();
    await screen.findByTestId("ws-name-readonly");
    expect(screen.queryByTestId("sec-require_2fa")).toBeNull();
  });

  it("shows what the server has again after a tap that was saved", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { gcTime: 0 } } });
    render(<QueryClientProvider client={qc}><WorkspaceSettingsScreen /></QueryClientProvider>);
    await screen.findByTestId("sec-disable_share_links");
    await flip("disable_share_links", true);
    expect(rule("disable_share_links").value).toBe(true);
    // Another admin takes it back.
    row.disable_share_links = 0;
    await act(async () => { await qc.invalidateQueries({ queryKey: ["workspace-detail", "w1"] }); });
    await waitFor(() => expect(rule("disable_share_links").value).toBe(false));
  });

  it("goes back when the server refuses", async () => {
    write = async () => { throw new ApiError("Turn it on for yourself first", 400); };
    await open();
    await flip("disable_share_links", true);
    expect(rule("disable_share_links").value).toBe(false);
    expect(toast).toHaveBeenCalledWith("Turn it on for yourself first", "error");
    expect(mockDetail).toHaveBeenCalledTimes(1);
  });

  it.each([["the connection broke", 0], ["the server failed after the write", 500], ["the answer was not readable", 200]])(
    "shows what the server has when %s", async (_what, status) => {
      write = async (patch) => { store(patch); throw new ApiError("Lost", status); };
      await open();
      await flip("require_2fa", false);
      await waitFor(() => expect(rule("require_2fa").value).toBe(false));
      expect(toast).toHaveBeenCalledWith("Lost", "error");
    });

  it("never shows a rule as on while it is not known, and asks for a retry when the server stays silent", async () => {
    write = async () => { throw new ApiError("Lost", 0); };
    await open();
    let answer!: () => void;
    mockDetail.mockImplementation(() => new Promise((_, no) => { answer = () => no(new Error("offline")); }));
    await flip("disable_share_links", true);
    expect(screen.queryByTestId("sec-disable_share_links")).toBeNull();
    expect(screen.getByTestId("sec-checking-disable_share_links")).toBeTruthy();
    // The other rules stay as they are.
    expect(rule("require_2fa").value).toBe(true);
    await act(async () => { answer(); });
    await waitFor(() => expect(screen.getByTestId("ws-settings-error")).toBeTruthy());
    mockDetail.mockImplementation(async () => ({ ...DETAIL, settings: { ...row } }));
    fireEvent.press(screen.getByTestId("ws-settings-error-retry"));
    await waitFor(() => expect(rule("disable_share_links").value).toBe(false));
  });

  it("goes on asking when another rule is saved meanwhile", async () => {
    write = async (patch) => { store(patch); if ("require_2fa" in patch) throw new ApiError("Lost", 0); };
    await open();
    const answers: (() => void)[] = [];
    mockDetail.mockImplementation(() => new Promise((yes) => { answers.push(() => yes({ ...DETAIL, settings: { ...row } })); }));
    await flip("require_2fa", false);
    await flip("disable_share_links", true);
    expect(answers).toHaveLength(2);
    await act(async () => { answers[0](); });
    expect(screen.getByTestId("sec-checking-require_2fa")).toBeTruthy();
    await act(async () => { answers[1](); });
    await waitFor(() => expect(rule("require_2fa").value).toBe(false));
    expect(rule("disable_share_links").value).toBe(true);
  });

  it("takes no second tap while the first one is being saved", async () => {
    let done!: () => void;
    write = (patch) => new Promise((yes) => { done = () => { store(patch); yes(); }; });
    await open();
    await flip("disable_share_links", true);
    expect(rule("disable_share_links").disabled).toBe(true);
    expect(rule("require_2fa").disabled).toBe(false);
    await act(async () => { done(); });
    await waitFor(() => expect(rule("disable_share_links").disabled).toBe(false));
    expect(rule("disable_share_links").value).toBe(true);
  });
});
