'use strict'

// Delegate CI and root policy to config/pnpmfile.cjs while keeping Windows mobile installs local
// and compact so Android Gradle/CMake builds do not mutate the shared store or exceed Ninja's
// 260-char MAX_PATH on deep pnpm virtual-store paths.
const rootPnpmfile = require('../config/pnpmfile.cjs')

const WINDOWS_VIRTUAL_STORE_DIR_MAX_LENGTH = 36

function usesMobileGlobalVirtualStore({ env = process.env, platform = process.platform } = {}) {
  const rootDefault = rootPnpmfile.usesGlobalVirtualStore({ env })
  if (platform === 'win32') {
    const withoutForce = { ...env, [rootPnpmfile.FORCE_IN_CI_ENV]: undefined }
    const ciForced = !rootPnpmfile.usesGlobalVirtualStore({ env: withoutForce })
    return rootDefault && (ciForced || env[rootPnpmfile.GLOBAL_VIRTUAL_STORE_ENV] === '1')
  }
  return rootDefault
}

module.exports = {
  hooks: {
    updateConfig(config) {
      const updated = rootPnpmfile.hooks.updateConfig(config)
      const enableGvs = usesMobileGlobalVirtualStore()
      updated.enableGlobalVirtualStore = enableGvs
      if (process.platform === 'win32' && !enableGvs) {
        updated.virtualStoreDirMaxLength = WINDOWS_VIRTUAL_STORE_DIR_MAX_LENGTH
      }
      return updated
    }
  },
  WINDOWS_VIRTUAL_STORE_DIR_MAX_LENGTH,
  usesMobileGlobalVirtualStore
}
