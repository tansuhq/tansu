import { createHarness } from "@tansuhq/sdk/testing";
import { describe, expect, it } from "vitest";
import plugin from "../src/index.ts";

const dir = new URL("..", import.meta.url).pathname;
const providers = { "greeting@1": { hello: ({ name }: { name: string }) => ({ text: `Hi ${name}` }) } };

describe("greeting-consumer", () => {
  it("answers GET /message with the provider's greeting for the name asked", async () => {
    const harness = await createHarness({ dir, plugin, providers });
    const response = await harness.request("/message?name=Ada", { user: { id: 3, role: "viewer" } });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ text: "Hi Ada" });
    harness.close();
  });

  it("shouts once the shout setting is on, without a restart", async () => {
    const harness = await createHarness({ dir, plugin, providers });
    await harness.dispatch("config.changed", { config: { shout: true } });
    expect(await (await harness.request("/message?name=Ada")).json()).toEqual({ text: "HI ADA" });
    harness.close();
  });

  it("greets the world when no name is given", async () => {
    const harness = await createHarness({ dir, plugin, providers });
    expect(await (await harness.request("/message")).json()).toEqual({ text: "Hi world" });
    harness.close();
  });

  it("turns a name the contract refuses into a 400", async () => {
    const harness = await createHarness({ dir, plugin, providers });
    const response = await harness.request(`/message?name=${"x".repeat(101)}`);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: { code: "invalid_input", message: "the name must be 1 to 100 characters" },
    });
    harness.close();
  });

  it("lets a provider failure through as a server error", async () => {
    const broken = { "greeting@1": { hello: () => ({ text: "" }) } };
    const harness = await createHarness({ dir, plugin, providers: broken });
    expect((await harness.request("/message?name=Ada")).status).toBe(500);
    harness.close();
  });

  it("needs a signed-in user", async () => {
    const harness = await createHarness({ dir, plugin, providers });
    expect((await harness.request("/message", { user: null })).status).toBe(401);
    harness.close();
  });
});

describe("greeting-consumer's ui data", () => {
  it("counts the greetings served, against the count before the latest one", async () => {
    const harness = await createHarness({ dir, plugin, providers });
    expect(await (await harness.request("/kpi/served")).json()).toEqual({ value: 0, previous: 0 });
    await harness.request("/message");
    await harness.request("/message?name=Ada");
    await harness.request(`/message?name=${"x".repeat(101)}`);
    expect(await (await harness.request("/kpi/served")).json()).toEqual({ value: 2, previous: 1 });
    expect(await (await harness.request("/kpi/served")).json()).toEqual({ value: 2, previous: 1 });
    harness.close();
  });

  it("measures a greeting, and says the weather is unavailable", async () => {
    const harness = await createHarness({ dir, plugin, providers });
    expect(await (await harness.request("/kpi/length?name=Ada")).json()).toEqual({ value: 6 });
    expect(await (await harness.request("/kpi/length")).json()).toEqual({ value: 8 });
    expect(await (await harness.request("/kpi/weather")).json()).toEqual({
      unavailable: "greeting-consumer:kpi.noWeather",
    });
    harness.close();
  });
});
