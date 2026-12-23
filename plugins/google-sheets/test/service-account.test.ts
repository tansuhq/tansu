import { createHarness } from "@tansuhq/sdk/testing";
import { beforeAll, describe, expect, it } from "vitest";
import { SheetError } from "../src/client.ts";
import plugin from "../src/index.ts";
import { type Account, readAccount, tokenSource } from "../src/service-account.ts";

// The key pair is made for each run: no key, not even an invented one, is kept in the repository.
const ALGORITHM = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
const EMAIL = "reader@invented-project.iam.gserviceaccount.com";
let publicKey: CryptoKey;
let account: Account;
beforeAll(async () => {
  const pair = await crypto.subtle.generateKey(
    { ...ALGORITHM, modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) },
    true,
    ["sign", "verify"],
  );
  publicKey = pair.publicKey;
  const der = Buffer.from(await crypto.subtle.exportKey("pkcs8", pair.privateKey)).toString("base64");
  const label = "PRIVATE KEY";
  account = {
    email: EMAIL,
    privateKey: `-----BEGIN ${label}-----\n${der.replace(/.{64}/g, "$&\n")}\n-----END ${label}-----\n`,
  };
});

const granted = (token = "token", seconds = 3600) => Response.json({ access_token: token, expires_in: seconds });
async function start(answers: (Response | Error)[], given: () => Account | null = () => account) {
  const asked: Request[] = [];
  const transport = async (input: unknown) => {
    asked.push((input as Request).clone());
    const answer = answers[asked.length - 1];
    if (!answer) throw new Error("one request too many");
    if (answer instanceof Error) throw answer;
    return answer;
  };
  const dir = new URL("..", import.meta.url).pathname;
  const harness = await createHarness({ dir, plugin, fetch: transport as typeof fetch });
  const token = tokenSource({ fetch: harness.api.http.fetch, clock: harness.api.clock, account: given });
  return { harness, asked, token };
}
const caught = (work: Promise<unknown>) =>
  work.then(
    () => null,
    (error: SheetError) => error,
  );

describe("the key file", () => {
  it("is Google's JSON for a service account, and nothing else", () => {
    const file = { type: "service_account", client_email: EMAIL, private_key: "x", token_uri: "https://example.org" };
    expect(readAccount(JSON.stringify(file))).toEqual({ email: EMAIL, privateKey: "x" });
    for (const other of [
      undefined,
      "",
      "null",
      "{",
      JSON.stringify({ ...file, type: "authorized_user" }),
      JSON.stringify({ ...file, client_email: "nobody" }),
      JSON.stringify({ ...file, private_key: 1 }),
    ])
      expect(readAccount(other)).toBeNull();
  });
});

describe("signing in", () => {
  it("sends Google an assertion the public key verifies, for reading only", async () => {
    const { asked, token, harness } = await start([granted()]);
    expect(await token("read")).toBe("token");
    expect([asked[0]?.method, asked[0]?.url]).toEqual(["POST", "https://oauth2.googleapis.com/token"]);
    const form = new URLSearchParams(await asked[0]?.text());
    expect(form.get("grant_type")).toBe("urn:ietf:params:oauth:grant-type:jwt-bearer");
    const [header, claims, signature] = (form.get("assertion") as string).split(".") as [string, string, string];
    const decode = (part: string) => JSON.parse(Buffer.from(part, "base64url").toString());
    expect(decode(header)).toEqual({ alg: "RS256", typ: "JWT" });
    const iat = harness.api.clock.now().getTime() / 1000;
    expect(decode(claims)).toEqual({
      iss: EMAIL,
      scope: "https://www.googleapis.com/auth/spreadsheets.readonly",
      aud: "https://oauth2.googleapis.com/token",
      iat,
      exp: iat + 3600,
    });
    const signed = new TextEncoder().encode(`${header}.${claims}`);
    expect(await crypto.subtle.verify(ALGORITHM, publicKey, Buffer.from(signature, "base64url"), signed)).toBe(true);
  });

  it("uses a token until five minutes before its end, and asks once for two requests", async () => {
    const { asked, token, harness } = await start([granted("a"), granted("b")]);
    expect(await Promise.all([token("read"), token("read")])).toEqual(["a", "a"]);
    harness.clock.advance(54 * 60_000);
    expect(await token("read")).toBe("a");
    harness.clock.advance(60_000);
    expect(await token("read")).toBe("b");
    expect(asked).toHaveLength(2);
  });

  it("asks for a token of its own to write, and again when the key changes", async () => {
    let current = account;
    const { asked, token } = await start([granted("r"), granted("w"), granted("other")], () => current);
    expect([await token("read"), await token("write")]).toEqual(["r", "w"]);
    const claims = new URLSearchParams(await asked[1]?.text()).get("assertion")?.split(".")[1] as string;
    expect(JSON.parse(Buffer.from(claims, "base64url").toString()).scope).toMatch(/auth\/spreadsheets$/);
    current = { ...account, email: "other@invented-project.iam.gserviceaccount.com" };
    expect(await token("read")).toBe("other");
  });

  it("says that the key is wrong, or that Google is down, and tries again the next time", async () => {
    const quoting = Response.json({ error: "invalid_grant", error_description: `for ${EMAIL}` }, { status: 400 });
    const { token, harness } = await start([
      quoting,
      new Response("", { status: 503 }),
      new TypeError("network"),
      Response.json({ access_token: "x" }),
      granted("fine"),
    ]);
    const problems: (string | undefined)[] = [];
    for (let i = 0; i < 4; i++) problems.push((await caught(token("read")))?.problem);
    expect(problems).toEqual(["credentials", "unavailable", "unavailable", "bad_answer"]);
    expect(await token("read")).toBe("fine");
    expect(JSON.stringify(harness.logs)).not.toContain(EMAIL);
  });

  it("makes no request without a key, or with one that cannot sign, and never quotes it", async () => {
    const bad = { email: EMAIL, privateKey: "-----BEGIN PRIVATE KEY-----\nnot a key\n-----END PRIVATE KEY-----" };
    for (const given of [null, bad, { email: EMAIL, privateKey: "AAAA" }]) {
      const { asked, token } = await start([], () => given);
      const error = await caught(token("read"));
      expect(error).toBeInstanceOf(SheetError);
      expect(error?.problem).toBe("credentials");
      expect(`${error?.stack}${JSON.stringify(error)}`).not.toContain("not a key");
      expect(error?.cause).toBeUndefined();
      expect(asked).toHaveLength(0);
    }
  });
});

describe("the plugin with a key in its settings", () => {
  it("reads with the token that reads, and asks for the one that writes only for a copy", async () => {
    const scopes: string[] = [];
    const used: string[] = [];
    const transport = async (request: Request) => {
      if (request.url.startsWith("https://oauth2.googleapis.com/")) {
        const claims = new URLSearchParams(await request.text()).get("assertion")?.split(".")[1] as string;
        const { scope } = JSON.parse(Buffer.from(claims, "base64url").toString()) as { scope: string };
        scopes.push(scope.split("/").at(-1) as string);
        return granted(scopes.at(-1));
      }
      used.push(request.headers.get("authorization") as string);
      return Response.json({ properties: { title: "Household" }, sheets: [], spreadsheetId: "x" });
    };
    const key = JSON.stringify({ type: "service_account", client_email: EMAIL, private_key: account.privateKey });
    const harness = await createHarness({
      dir: new URL("..", import.meta.url).pathname,
      plugin,
      config: { serviceAccountKey: key },
      fetch: transport as unknown as typeof fetch,
    });
    const setup = await (await harness.request("/setup")).text();
    expect(JSON.parse(setup)).toMatchObject({ account: EMAIL });
    expect(setup).not.toContain("PRIVATE");
    const body = JSON.stringify({ url: "1InventedSpreadsheetIdentifier_-0" });
    const headers = { "content-type": "application/json" };
    expect((await harness.request("/open", { method: "POST", headers, body })).status).toBe(200);
    expect([scopes, used]).toEqual([["spreadsheets.readonly"], ["Bearer spreadsheets.readonly"]]);
    expect((await harness.request("/mirrors", { method: "POST", headers, body })).status).toBe(200);
    expect(scopes).toEqual(["spreadsheets.readonly", "spreadsheets"]);
    expect(new Set(used.slice(1))).toEqual(new Set(["Bearer spreadsheets"]));
    expect(JSON.stringify(harness.logs)).not.toMatch(/invented-project|PRIVATE/);
  });
});
