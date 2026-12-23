# @tansuhq/ui

The look of [Tansu](https://github.com/tansuhq/tansu), for its shell and for the pages plugins ship.

- `@tansuhq/ui`: icons, formats, the kit's version.
- `@tansuhq/ui/spec`: the schemas of declarative pages, charts, tables and forms.
- `@tansuhq/ui/chart`: `Chart`, which the shell shares with custom pages.
- `@tansuhq/ui/page` and `@tansuhq/ui/mapping`: what a custom page needs for its words, its requests and a column mapping.
- `@tansuhq/ui/tokens.css`: the design tokens as Tailwind utilities.

A custom page leaves `react`, `@tansuhq/ui` and `@tansuhq/ui/chart` as bare imports: the shell provides them. The template of `npm create tansu-plugin` is set up that way. More in the [guide](https://github.com/tansuhq/tansu/blob/main/docs/plugin-guide.md) and in [theming](https://github.com/tansuhq/tansu/blob/main/docs/theming.md).

MIT.
