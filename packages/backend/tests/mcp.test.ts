import { expect, test, vi } from "vitest";
import mcpTest from "@convex-dev/mcp/test";
import { chatFixture, api, internal } from "./helpers";

async function fixture(scope = "memory:read memory:write") {
  vi.stubEnv("CONVEX_SITE_URL", "https://test.convex.site");
  vi.stubEnv("SYNAPSE_CORTEX_API_SECRET", "service-only");
  const { t, userId, owner, stranger } = await chatFixture();
  mcpTest.register(t);
  const redirect_uri = "https://example.com/callback";
  const client = await t.fetch("/mcp/oauth/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      client_name: "Test",
      redirect_uris: [redirect_uri],
      token_endpoint_auth_method: "none",
    }),
  });
  expect(client.status).toBe(201);
  const { client_id } = await client.json();
  const code_verifier = "a".repeat(48);
  const sha = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(code_verifier),
  );
  const code_challenge = btoa(String.fromCharCode(...new Uint8Array(sha)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  const auth = await t.fetch(
    "/mcp/oauth/authorize?" +
      new URLSearchParams({
        client_id,
        redirect_uri,
        scope,
        code_challenge,
        code_challenge_method: "S256",
        response_type: "code",
        state: "abc",
      }),
  );
  expect(auth.status).toBe(302);
  const requestId = new URL(auth.headers.get("location")!).searchParams.get(
    "request",
  )!;
  expect(
    (await owner.query(api.mcp.getAuthRequest, { requestId }))?.scopes.map(
      (s) => s.name,
    ),
  ).toEqual(scope.split(" "));
  await expect(
    t.action(api.mcp.authorize, { requestId, approve: true }),
  ).rejects.toThrow();
  const { redirectUrl } = await owner.action(api.mcp.authorize, {
    requestId,
    approve: true,
  });
  const params = new URL(redirectUrl!).searchParams;
  expect(params.get("state")).toBe("abc");
  const token = await t.fetch("/mcp/oauth/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      client_id,
      redirect_uri,
      code: params.get("code")!,
      code_verifier,
    }).toString(),
  });
  expect(token.status).toBe(200);
  const { access_token } = await token.json();
  const rpc = (method: string, params: object = {}) =>
    t.fetch("/mcp", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + access_token,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
  const call = async (name: string, args: object = {}) => {
    const response = await rpc("tools/call", { name, arguments: args });
    expect(response.status).toBe(200);
    const result = (await response.json()).result;
    expect(result.isError, result.content[0].text).not.toBe(true);
    return JSON.parse(result.content[0].text);
  };
  return { t, userId, owner, stranger, rpc, call };
}

test("PKCE consent, read-only discovery, actor isolation and revocation", async () => {
  const { t, owner, stranger, rpc, userId, call } =
    await fixture("memory:read");
  expect((await t.fetch("/mcp", { method: "POST" })).status).toBe(401);
  const tools = (await (await rpc("tools/list")).json()).result.tools;
  expect(tools.map((tool: { name: string }) => tool.name)).toEqual([
    "get_memory",
    "search_memory",
  ]);
  expect(
    (
      await rpc("tools/call", {
        name: "remember",
        arguments: { content: "This must not save" },
      })
    ).status,
  ).toBe(403);
  const bad = await rpc("tools/call", {
    name: "get_memory",
    arguments: { userId: "another" },
  });
  expect((await bad.json()).result.isError).toBe(true);
  await t.mutation(internal.userKnowledgeCache.upsert, {
    userId,
    cachedUserKnowledge: "revoked",
  });
  const hydrate = vi.fn(async () =>
    Response.json({ success: true, userKnowledgeCompilation: "Only owner" }),
  );
  vi.stubGlobal("fetch", hydrate);
  expect((await call("get_memory")).memory).toBe("Only owner");
  expect(hydrate).toHaveBeenCalledWith(
    expect.stringContaining("/hydrate"),
    expect.objectContaining({
      body: JSON.stringify({ userId, version: "v2" }),
    }),
  );
  const search = vi.fn(async () => Response.json({ context: "evidence" }));
  vi.stubGlobal("fetch", search);
  expect(await call("search_memory", { query: "my hobby" })).toEqual({
    context: "evidence",
  });
  expect(search).toHaveBeenCalledWith(
    expect.stringContaining("/v1/memory/search"),
    expect.objectContaining({
      body: JSON.stringify({ userId, query: "my hobby" }),
    }),
  );
  const [{ id }] = await owner.query(api.mcp.listConnections, {});
  await stranger.mutation(api.users.ensureUser, {});
  expect(await stranger.mutation(api.mcp.revokeConnection, { id })).toBe(false);
  expect(await owner.mutation(api.mcp.revokeConnection, { id })).toBe(true);
  expect((await rpc("tools/list")).status).toBe(401);
});

test("remember schedules once, polls and refreshes compilation for the authorized owner", async () => {
  const { t, userId, call } = await fixture();
  const cortex = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ status: "processing" }))
    .mockResolvedValueOnce(
      Response.json({
        status: "completed",
        userKnowledgeCompilation: "My new memory",
        graphStats: { entity_count: 2, relationship_count: 1, total_chars: 14 },
      }),
    );
  vi.stubGlobal("fetch", cortex);
  const content = "I enjoy hiking";
  const op = await call("remember", { content });
  expect(op.status).toBe("pending");
  expect(await call("remember", { content })).toEqual(op);
  await expect(
    t.query(internal.mcpMemory.status, {
      userId,
      connectionId: "different",
      operationId: op.operationId,
    }),
  ).rejects.toThrow("Operation not found");
  await vi.advanceTimersByTimeAsync(0);
  await t.finishInProgressScheduledFunctions();
  expect(JSON.parse(cortex.mock.calls[0][1].body)).toMatchObject({
    userId,
    messages: [{ role: "user", content }],
  });
  await vi.advanceTimersByTimeAsync(5000);
  await t.finishInProgressScheduledFunctions();
  expect(
    await call("get_operation_status", { operationId: op.operationId }),
  ).toMatchObject({ status: "completed" });
  expect(
    (await t.query(internal.userKnowledgeCache.getByUserId, { userId }))
      ?.cachedUserKnowledge,
  ).toBe("My new memory");
  expect(cortex).toHaveBeenCalledTimes(2);
});
