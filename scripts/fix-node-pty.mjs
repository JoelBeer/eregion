// node-pty's prebuilt spawn-helper is published without its executable bit, so every terminal fails with
// "posix_spawnp failed" on macOS. Put the bit back after each install.
import { chmodSync, existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const roots = [join('node_modules', 'node-pty', 'prebuilds'), join('node_modules', 'node-pty', 'build', 'Release')]
for (const root of roots) {
  if (!existsSync(root)) continue
  const folders = root.endsWith('prebuilds') ? readdirSync(root).map((name) => join(root, name)) : [root]
  for (const folder of folders) {
    const helper = join(folder, 'spawn-helper')
    if (existsSync(helper)) chmodSync(helper, 0o755)
  }
}
