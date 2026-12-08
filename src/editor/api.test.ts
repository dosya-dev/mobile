import { getEditorConfig, editorHtml, editorConfigProblem, documentServerOrigin, isSriValue, type EditorConfig } from "./api";

let calls: { url: string; method: string }[] = [];

function mockFetch(body: unknown, status = 200) {
  (globalThis as any).fetch = jest.fn(async (url: string, init: any) => {
    calls.push({ url, method: init?.method ?? "GET" });
    return { status, ok: status < 400, headers: new Headers(), json: async () => body };
  });
}

const SRI = "sha384-iEuHEpWJi20EXVTaJ44YEKcvOBRRBiehs9X0/34N9IorDiAawKDinMjEzqBfQMdq";

const CONFIG: EditorConfig = {
  documentServerUrl: "https://docs.dosya.dev",
  documentServerApiIntegrity: SRI,
  config: {
    document: { title: "Budget.docx", url: "https://api/x", fileType: "docx", key: "k1" },
    documentType: "word",
    editorConfig: { mode: "edit", callbackUrl: "https://api/cb" },
    token: "signed.jwt",
  },
};

beforeEach(() => { calls = []; });

describe("getEditorConfig", () => {
  it("asks the API for one file's config", async () => {
    mockFetch({ ok: true, ...CONFIG });
    const res = await getEditorConfig("f1");
    expect(calls[0].url).toContain("/api/files/f1/editor-config");
    expect(res.documentServerUrl).toBe("https://docs.dosya.dev");
    expect(res.config.document.title).toBe("Budget.docx");
  });

  it("keeps the api.js integrity value the API supplies (Strix #37)", async () => {
    mockFetch({ ok: true, ...CONFIG });
    const res = await getEditorConfig("f1");
    expect(res.documentServerApiIntegrity).toBe(SRI);
  });
});

describe("editorHtml", () => {
  it("loads api.js from the document server the API named", () => {
    const html = editorHtml(CONFIG);
    expect(html).toContain('"src":"https://docs.dosya.dev/web-apps/apps/api/documents/api.js"');
  });

  it("carries the signed token into the page", () => {
    // Without the token the document server rejects the config outright, and the
    // failure surfaces as a blank editor rather than an auth error.
    expect(editorHtml(CONFIG)).toContain("signed.jwt");
  });

  it("escapes a title that would otherwise end the script early", () => {
    // Titles are user input: a file called `</script>` must not be able to close
    // the tag and run whatever follows.
    const evil = {
      ...CONFIG,
      config: { ...CONFIG.config, document: { ...CONFIG.config.document, title: '</script><img src=x onerror=alert(1)>' } },
    };
    const html = editorHtml(evil);
    expect(html).not.toContain("</script><img");
    expect(html).toContain("\\u003c/script");
  });

  it("reports an unreachable document server rather than sitting on a blank box", () => {
    expect(editorHtml(CONFIG)).toContain("Document server unreachable");
  });

  it("wires the events the host listens for", () => {
    const html = editorHtml(CONFIG);
    expect(html).toContain("onAppReady");
    expect(html).toContain("onError");
    expect(html).toContain("onDocumentStateChange");
  });

  it("preserves the mode the API decided", () => {
    const viewOnly = {
      ...CONFIG,
      config: { ...CONFIG.config, editorConfig: { mode: "view" as const } },
    };
    expect(editorHtml(viewOnly)).toContain('"mode":"view"');
  });
});

describe("editorHtml - api.js integrity pin (Strix #37)", () => {
  it("pins api.js with the integrity hash the API returns", () => {
    const html = editorHtml(CONFIG);
    expect(html).toContain(`"integrity":"${SRI}"`);
    expect(html).toContain("s.integrity = input.integrity");
    expect(html).toContain('s.crossOrigin = "anonymous"');
  });

  it.each([undefined, "", "   ", "md5-abc", "sha384-not base64!"])("never loads api.js unpinned (integrity %p)", (bad) => {
    const html = editorHtml({ ...CONFIG, documentServerApiIntegrity: bad });
    expect(editorConfigProblem({ ...CONFIG, documentServerApiIntegrity: bad })).toBe("integrity");
    expect(html).not.toContain("documents/api.js");
    expect(html).toContain('"problem":"integrity"');
  });

  it("accepts two hashes during a Document Server upgrade", () => {
    expect(isSriValue(`${SRI} sha512-abc+/=`)).toBe(true);
  });
});

describe("editorHtml - documentServerUrl is never trusted as markup (Strix #49)", () => {
  it("never lets documentServerUrl terminate the surrounding script element", () => {
    const html = editorHtml({ ...CONFIG, documentServerUrl: '</script><img src=x onerror="alert(document.domain)"><script>' });
    expect(html).not.toContain("</script><img");
    expect(html.match(/<script>/g) ?? []).toHaveLength(1);
  });

  it("keeps the whole page inside one executable script for any input", () => {
    for (const evil of ["</script><script>window.PWNED=1</script>", "https://docs.dosya.dev/</script><script>x()</script>"]) {
      const html = editorHtml({
        ...CONFIG,
        documentServerUrl: evil,
        config: { ...CONFIG.config, document: { ...CONFIG.config.document, title: evil } },
      });
      expect(html.match(/<\/script/gi) ?? []).toHaveLength(1);
    }
  });

  it.each([
    "http://docs.dosya.dev",
    "https://evil.example",
    "https://docs.dosya.dev.evil.example",
    "https://user@docs.dosya.dev",
    "https://docs.dosya.dev/path",
    "javascript:alert(1)",
  ])("refuses a document server off the https allowlist: %s", (url) => {
    expect(documentServerOrigin(url)).toBeNull();
    const html = editorHtml({ ...CONFIG, documentServerUrl: url });
    expect(html).toContain('"problem":"server"');
    expect(html).not.toContain("documents/api.js");
  });

  it("normalises the allowed origin", () => {
    expect(documentServerOrigin("https://DOCS.dosya.dev/")).toBe("https://docs.dosya.dev");
  });
});
