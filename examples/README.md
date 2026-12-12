# Examples

Build first, then run any example with Node 22.6+ (type stripping is built in):

```sh
npm run build
node examples/basic-click.ts
node examples/drag-double-click.ts
node examples/journal-replay.ts
node examples/proxy-rules.ts
```

`mineflayer-bot.ts` additionally needs a running Minecraft server:

```sh
node examples/mineflayer-bot.ts localhost 25565
```

Examples import from `../dist/index.js` so they exercise the built package exactly as a consumer
would. In your own project, import from `'packet-mutator'` instead.
