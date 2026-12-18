// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * The end-to-end smoke test against a running Fanout. Always checks the public surface: the dashboard,
 * the sign-in wall and the MCP server's OAuth discovery. With a session cookie it also signs in,
 * authorises an MCP client the way Claude would and lists the tools, then revokes it. With a Bluesky
 * test account it posts once and waits for it to publish.
 *
 * Kept free of Node-only APIs and given `fetch` and `wait`, so a test can run it against the Worker.
 */

/**
 * @typedef {{
 *   baseUrl: string,
 *   fetch: (url: string, init?: RequestInit) => Promise<Response>,
 *   session?: string,
 *   bluesky?: { identifier: string, appPassword: string },
 *   wait?: (ms: number) => Promise<void>,
 *   log?: (line: string) => void,
 * }} SmokeOptions
 */

class SmokeFailure extends Error {}

/** @param {unknown} condition @param {string} message @returns {asserts condition} */
function check(condition, message) {
  if (!condition) throw new SmokeFailure(message);
}

/** @param {Uint8Array | ArrayBuffer} bytes */
function toBase64Url(bytes) {
  return btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** A JSON-RPC answer from /mcp, sent as JSON or as one server-sent event. @param {Response} response */
async function readRpc(response) {
  const text = await response.text();
  if (!(response.headers.get("content-type") ?? "").includes("text/event-stream")) return JSON.parse(text);
  const data = text
    .split("\n")
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trim())
    .at(-1);
  return JSON.parse(data ?? "null");
}

/** Runs every check the options allow; throws on the first failure. @param {SmokeOptions} options */
export async function runSmoke(options) {
  const base = options.baseUrl.replace(/\/+$/, "");
  const log = options.log ?? (() => {});
  const wait = options.wait ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  /** @param {string} path @param {RequestInit & { cookie?: string }} [init] */
  const call = (path, init = {}) => {
    const headers = new Headers(init.headers);
    const cookies = [options.session ? `${options.session}` : null, init.cookie ?? null].filter(Boolean).join("; ");
    if (cookies) headers.set("cookie", cookies);
    if (init.method && init.method !== "GET") headers.set("origin", base);
    return options.fetch(`${base}${path}`, { ...init, headers, redirect: "manual" });
  };
  /** @param {string} path @param {string} method @param {unknown} body */
  const send = (path, method, body) => call(path, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });

  // ---------- public ----------
  const home = await options.fetch(`${base}/`, { redirect: "manual" });
  check(home.status === 200 && (home.headers.get("content-type") ?? "").includes("text/html"), `The dashboard didn't load (${home.status}).`);
  const wall = await options.fetch(`${base}/api/bootstrap`, { redirect: "manual" });
  check(wall.status === 401, `The API answered without sign-in (${wall.status}).`);
  log("ok  dashboard and sign-in wall");

  const challenge = await options.fetch(`${base}/mcp`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  check(challenge.status === 401 && (challenge.headers.get("www-authenticate") ?? "").includes("resource_metadata"), `/mcp didn't ask for a token (${challenge.status}).`);
  const resource = /** @type {{ resource: string }} */ (await (await options.fetch(`${base}/.well-known/oauth-protected-resource/mcp`)).json());
  check(resource.resource === `${base}/mcp`, `The MCP resource is ${resource.resource}, not ${base}/mcp.`);
  const server = /** @type {{ issuer: string, authorization_endpoint: string, token_endpoint: string, registration_endpoint: string }} */ (
    await (await options.fetch(`${base}/.well-known/oauth-authorization-server`)).json()
  );
  check(server.issuer === base, `The OAuth issuer is ${server.issuer}, not ${base}.`);
  log("ok  MCP OAuth discovery");

  if (!options.session) {
    log("--  skipped sign-in, MCP and posting: set FANOUT_SESSION to run them");
    return;
  }

  // ---------- signed in ----------
  const bootstrap = await call("/api/bootstrap");
  check(bootstrap.status === 200, `FANOUT_SESSION didn't sign in (${bootstrap.status}). Copy the cookie again from the browser.`);
  const { user } = /** @type {{ user: { email: string } }} */ (await bootstrap.json());
  log(`ok  signed in as ${user.email}`);

  // ---------- MCP, as a client would ----------
  const redirectUri = "http://127.0.0.1:47823/callback";
  const registered = await options.fetch(server.registration_endpoint, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ client_name: "Fanout smoke test", redirect_uris: [redirectUri], token_endpoint_auth_method: "none" }),
  });
  check(registered.status === 201, `Registering an MCP client failed (${registered.status}).`);
  const { client_id: clientId } = /** @type {{ client_id: string }} */ (await registered.json());
  const verifier = toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
  const challengeHash = toBase64Url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  const query = new URLSearchParams({ response_type: "code", client_id: clientId, redirect_uri: redirectUri, code_challenge: challengeHash, code_challenge_method: "S256", state: "smoke", resource: `${base}/mcp` });
  const authorize = await call(`/authorize?${query}`);
  check(authorize.status === 302, `/authorize didn't hand over to the approval page (${authorize.status}).`);
  const handle = new URL(authorize.headers.get("location") ?? "", base).searchParams.get("handle");
  const consentCookie = authorize.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  const consent = await call("/api/mcp-consent", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ handle, decision: "approve" }), cookie: consentCookie });
  check(consent.status === 200, `Approving the MCP client failed (${consent.status}).`);
  const code = new URL(/** @type {{ redirectTo: string }} */ (await consent.json()).redirectTo).searchParams.get("code");
  const token = await options.fetch(server.token_endpoint, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "authorization_code", code: code ?? "", redirect_uri: redirectUri, client_id: clientId, code_verifier: verifier, resource: `${base}/mcp` }).toString(),
  });
  check(token.status === 200, `Exchanging the code failed (${token.status}).`);
  const { access_token: accessToken } = /** @type {{ access_token: string }} */ (await token.json());
  /** @param {number} id @param {string} method @param {unknown} params */
  const rpc = async (id, method, params) =>
    readRpc(
      await options.fetch(`${base}/mcp`, {
        method: "POST",
        headers: { authorization: `Bearer ${accessToken}`, "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" },
        body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
      }),
    );
  await rpc(1, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "fanout-smoke", version: "1" } });
  const tools = await rpc(2, "tools/list", {});
  const names = (tools?.result?.tools ?? []).map((/** @type {{ name: string }} */ t) => t.name);
  check(names.includes("create_post") && names.includes("list_accounts"), `The MCP server listed ${names.length} tools, without create_post.`);
  const clients = /** @type {{ id: string, oauthClientId: string }[]} */ (await (await call("/api/mcp-clients")).json());
  const ours = clients.find((c) => c.oauthClientId === clientId);
  check(ours, "Settings doesn't list the approved MCP client.");
  check((await call(`/api/mcp-clients/${ours.id}`, { method: "DELETE" })).status === 204, "Revoking the MCP client failed.");
  const afterRevoke = await rpc(3, "tools/list", {}).catch(() => null);
  check(!afterRevoke?.result, "A revoked MCP client still works.");
  log(`ok  MCP: authorised, ${names.length} tools, revoked`);

  if (!options.bluesky) {
    log("--  skipped posting: set BLUESKY_HANDLE and BLUESKY_APP_PASSWORD (a test account) to run it");
    return;
  }

  // ---------- one real post ----------
  const before = /** @type {{ id: string }[]} */ (await (await call("/api/accounts")).json()).map((a) => a.id);
  const connected = await send("/api/providers/bluesky/connect", "POST", { values: { identifier: options.bluesky.identifier, appPassword: options.bluesky.appPassword } });
  if (connected.status !== 200) throw new SmokeFailure(`Connecting Bluesky failed (${connected.status}): ${await connected.text()}`);
  const account = /** @type {{ accounts: { id: string }[] }} */ (await connected.json()).accounts[0];
  check(account, "Connecting Bluesky returned no account.");
  const created = await send("/api/posts", "POST", { text: `Fanout smoke test ${new Date().toISOString()}`, accountIds: [account.id], schedule: { kind: "now" } });
  if (created.status !== 200) throw new SmokeFailure(`Creating the post failed (${created.status}): ${await created.text()}`);
  const postId = /** @type {{ post: { id: string } }} */ (await created.json()).post.id;
  /** @typedef {{ post: { status: string }, deliveries: { status: string, url: string | null, error?: { message: string } | null }[] }} PostDetail */
  /** @type {PostDetail | null} */
  let detail = null;
  for (let attempt = 0; attempt < 30; attempt += 1) {
    await wait(2000);
    detail = /** @type {PostDetail} */ (await (await call(`/api/posts/${postId}`)).json());
    if (detail && ["published", "failed", "partial"].includes(detail.post.status)) break;
  }
  const delivery = detail?.deliveries[0];
  check(detail?.post.status === "published", `The post didn't publish: ${detail?.post.status ?? "no answer"}${delivery?.error ? ` (${delivery.error.message})` : ""}.`);
  log(`ok  posted to Bluesky: ${delivery?.url ?? "(no link)"}`);
  if (!before.includes(account.id)) await call(`/api/accounts/${account.id}`, { method: "DELETE" });
}
