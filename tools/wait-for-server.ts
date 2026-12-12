// Waits until a Minecraft server accepts status pings.
//   node tools/wait-for-server.ts [host] [port] [version] [timeoutSeconds]
import minecraftProtocol from 'minecraft-protocol'

const host = process.argv[2] ?? 'localhost'
const port = Number(process.argv[3] ?? 25565)
const version = process.argv[4] ?? process.env.MC_VERSION ?? '1.20.4'
const timeoutMs = Number(process.argv[5] ?? 180) * 1000
const started = Date.now()

for (;;) {
  try {
    await minecraftProtocol.ping({ host, port, version })
    console.log(`server ${host}:${port} (${version}) is ready`)
    process.exit(0)
  } catch (error) {
    if (Date.now() - started > timeoutMs) {
      console.error('server did not become ready:', error instanceof Error ? error.message : error)
      process.exit(1)
    }
    await new Promise((resolve) => setTimeout(resolve, 2000))
  }
}
