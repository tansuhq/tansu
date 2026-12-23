# @tansuhq/sdk

What a [Tansu](https://github.com/tansuhq/tansu) plugin is written with. Tansu is a self-hosted personal finance dashboard in which everything financial is a plugin.

```ts
import { definePlugin } from "@tansuhq/sdk";
```

- `@tansuhq/sdk`: `definePlugin`, the manifest's schema, tables with the plugin's prefix, routes and roles, settings, scheduled jobs, export and import.
- `@tansuhq/sdk/testing`: a harness that runs a plugin on an in-memory SQLite, with a fixed clock and invented providers.
- `@tansuhq/sdk/tabular`: reading numbers, dates and months out of a file or a sheet.

Start with `npm create tansu-plugin my-plugin`, then read the [guide](https://github.com/tansuhq/tansu/blob/main/docs/plugin-guide.md) and the [reference](https://github.com/tansuhq/tansu/blob/main/docs/plugin-api.md).

MIT. [CONTRIBUTING](https://github.com/tansuhq/tansu/blob/main/CONTRIBUTING.md#licences) says which licences a plugin of yours can carry today.
