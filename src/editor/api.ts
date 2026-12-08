import { apiRequest } from "@/api/client";
import { documentServerOrigin, editorConfigProblem } from "./guard";

export { documentServerOrigin, editorConfigProblem, isSriValue } from "./guard";

/**
 * The signed ONLYOFFICE config for one file.
 *
 * React Native fetches this because /api/files/:id/editor-config is
 * authenticated; the WebView that renders the editor never sees a user
 * credential. It does not need one: the config carries an opaque session token,
 * and the document server downloads the file itself through
 * /api/onlyoffice/download?t=<token>.
 */
export interface EditorConfig {
  documentServerUrl: string;
  /**
   * Subresource Integrity value ("sha384-...", or two space-separated during a
   * Document Server upgrade) of the server's api.js, from the api Worker's
   * ONLYOFFICE_API_JS_SRI. Missing, empty or malformed means the editor stays
   * shut (fail closed), exactly as on web and desktop.
   */
  documentServerApiIntegrity?: string;
  config: {
    document: { title: string; url: string; fileType: string; key: string };
    documentType: string;
    editorConfig: { mode: "edit" | "view"; callbackUrl?: string };
    token?: string;
  };
}

export async function getEditorConfig(fileId: string): Promise<EditorConfig> {
  const res = await apiRequest<{ ok: true } & EditorConfig>(`/api/files/${fileId}/editor-config`);
  return {
    documentServerUrl: res.documentServerUrl,
    documentServerApiIntegrity: res.documentServerApiIntegrity,
    config: res.config,
  };
}

/** JSON for a <script> body: `<` is escaped so no value can close the element. */
function scriptJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

/**
 * The page that hosts the editor.
 *
 * Built here rather than inlined at build time like the map and the reader,
 * because ONLYOFFICE's api.js has to come from the document server at runtime -
 * it is the server's own matching client and cannot be vendored.
 *
 * The config is injected as JSON rather than interpolated into code: a document
 * title containing a quote would otherwise end the script early, and titles are
 * user input.
 */
export function editorHtml(input: EditorConfig): string {
  // Fail closed: a server off the allowlist or a missing pin never gets a
  // script tag. The page still posts an error, so the user sees "the editor
  // could not be opened" rather than a blank pane.
  const problem = editorConfigProblem(input);
  const origin = documentServerOrigin(input.documentServerUrl);
  const integrity = (input.documentServerApiIntegrity ?? "").trim();
  // Every value reaches the page through this one JSON payload; nothing is
  // interpolated into script source or markup on its own.
  const payload = scriptJson({
    cfg: input.config,
    src: problem ? null : `${origin}/web-apps/apps/api/documents/api.js`,
    integrity: problem ? null : integrity,
    problem,
  });
  return `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no" />
    <style>
      html, body, #oo { margin: 0; padding: 0; height: 100%; width: 100%; overflow: hidden; }
    </style>
  </head>
  <body>
    <div id="oo"></div>
    <script>
      var post = function (m) { window.ReactNativeWebView && window.ReactNativeWebView.postMessage(JSON.stringify(m)); };
      var input = ${payload};
      var cfg = input.cfg;
      cfg.events = {
        onAppReady: function () { post({ type: "ready" }); },
        onError: function (e) { post({ type: "error", message: (e && e.data) || "editor error" }); },
        onDocumentStateChange: function (e) { post({ type: "dirty", value: !!(e && e.data) }); },
      };
      if (input.problem) {
        post({ type: "error", code: input.problem === "integrity" ? "integrity" : "server", message: "The editor could not be opened" });
      } else {
      var s = document.createElement("script");
      // Pinned: the WebView runs api.js only if its bytes match the hash the API
      // supplied. crossOrigin makes the integrity check possible at all.
      s.integrity = input.integrity;
      s.crossOrigin = "anonymous";
      s.src = input.src;
      s.onload = function () {
        try { new window.DocsAPI.DocEditor("oo", cfg); }
        catch (err) { post({ type: "error", message: String(err && err.message || err) }); }
      };
      // A document server that cannot be reached must say so - without this the
      // page sits on a blank white box forever.
      s.onerror = function () { post({ type: "error", code: "unreachable", message: "Document server unreachable" }); };
      document.head.appendChild(s);
      }
    </script>
  </body>
</html>`;
}
