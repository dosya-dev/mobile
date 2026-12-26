import { leaveAddress } from "./room";

const reply = (status: number, body: object = {}) => ({ ok: status < 300, status, json: async () => body }) as Response;
const fetchMock = jest.fn();
beforeEach(() => { fetchMock.mockReset(); global.fetch = fetchMock as unknown as typeof fetch; });

describe("leaveAddress", () => {
  it("joins the room and leaves the sealed address, without a sign of who it is", async () => {
    fetchMock.mockResolvedValueOnce(reply(200, { guestSecret: "s" })).mockResolvedValueOnce(reply(200));
    await leaveAddress("K7MPX4QR2B", "sealed");
    const [joined, left] = fetchMock.mock.calls;
    expect(joined[0]).toMatch(/\/api\/lan-transfer\/join$/);
    expect(JSON.parse(left[1].body)).toEqual({ roomCode: "K7MPX4QR2B", secret: "s", type: "answer", data: { address: "sealed" } });
    for (const [, init] of fetchMock.mock.calls) {
      expect(Object.keys(init.headers)).toEqual(["Content-Type"]);
      expect(init.credentials).toBe("omit");
    }
  });

  it.each([[404, "code_used"], [409, "code_used"], [500, "failed"]])("a %i is %s", async (status, code) => {
    fetchMock.mockResolvedValue(reply(status));
    await expect(leaveAddress("K7MPX4QR2B", "x")).rejects.toMatchObject({ code });
  });

  it("says that the phone is offline", async () => {
    fetchMock.mockRejectedValue(new TypeError("Network request failed"));
    await expect(leaveAddress("K7MPX4QR2B", "x")).rejects.toMatchObject({ code: "offline" });
  });
});
