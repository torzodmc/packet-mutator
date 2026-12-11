declare module 'minecraft-data' {
  export interface VersionInfo {
    minecraftVersion: string
    version: number
    dataVersion: number
    usesNetty: boolean
    majorVersion: string
    releaseType?: string
  }

  export interface MinecraftDataModule {
    (version: string | number): unknown
    supportedVersions: {
      pc: string[]
      bedrock: string[]
    }
    versions: {
      pc: VersionInfo[]
      bedrock: VersionInfo[]
    }
  }

  const minecraftData: MinecraftDataModule
  export default minecraftData
}
