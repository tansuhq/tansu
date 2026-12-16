import type { SingleClient } from "../define.ts";
import type { Greeting } from "../greeting.ts";
import { type ConformanceSuite, expectRejection, expectThat } from "./suite.ts";

type Client = SingleClient<Greeting>;

// greeting@1 has no storage, so every fixture is null.
export const greetingConformance: ConformanceSuite<null, Client> = {
  contractId: "greeting@1",
  cases: [
    {
      name: "greets by name",
      fixture: null,
      async run(client) {
        const { text } = await client.hello({ name: "Ada" });
        expectThat(text.includes("Ada"), "the text contains the name");
      },
    },
    {
      name: "keeps a non-ASCII name exactly as given",
      fixture: null,
      async run(client) {
        const { text } = await client.hello({ name: "Zoë Ångström" });
        expectThat(text.includes("Zoë Ångström"), "the text contains the name, unnormalised");
      },
    },
    {
      name: "answers the same input with the same text",
      fixture: null,
      async run(client) {
        const [first, second] = await Promise.all([client.hello({ name: "Ada" }), client.hello({ name: "Ada" })]);
        expectThat(first.text === second.text, "two calls with one input give one text");
      },
    },
    {
      name: "rejects an empty name",
      fixture: null,
      run: (client) => expectRejection(() => client.hello({ name: "" }), "invalid_input", "an empty name is invalid"),
    },
    {
      name: "rejects a name over 100 characters",
      fixture: null,
      run: (client) =>
        expectRejection(
          () => client.hello({ name: "x".repeat(101) }),
          "invalid_input",
          "a 101-character name is invalid",
        ),
    },
  ],
};
