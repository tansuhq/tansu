# @tansuhq/cli

The `tansu` command, for whoever writes a plugin or a theme for [Tansu](https://github.com/tansuhq/tansu).

```sh
npx tansu plugin validate .   # the manifest, migrations, settings, pages and words of a plugin
npx tansu theme check .       # a theme's tokens, contrast, fonts and CSS
```

Tansu runs the same checks when it installs a package. A plugin made by `npm create tansu-plugin` has this as `npm run validate`.

MIT.
