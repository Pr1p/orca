'use strict'

// Self-contained on purpose: matches config/pnpmfile.cjs outside Windows while keeping Windows
// mobile installs local so Android Gradle/CMake builds do not write android/build/ into the
// shared global virtual store or exceed Ninja's 260-char MAX_PATH on 178-214 char store roots.
const GLOBAL_VIRTUAL_STORE_ENV = 'ORCA_PNPM_GLOBAL_VIRTUAL_STORE'
const FORCE_IN_CI_ENV = 'ORCA_PNPM_FORCE_GLOBAL_VIRTUAL_STORE_IN_CI'
// Default on Windows is 60; 36 keeps the 32-char hash while shortening deep Android codegen paths.
const WINDOWS_VIRTUAL_STORE_DIR_MAX_LENGTH = 36

function isCi(env) {
  return (Boolean(env.CI) && env.CI !== 'false' && env.CI !== '0') || env.GITHUB_ACTIONS === 'true'
}

function usesMobileGlobalVirtualStore({ env = process.env, platform = process.platform } = {}) {
  if (isCi(env)) {
    return env[FORCE_IN_CI_ENV] === '1'
  }
  if (platform === 'win32') {
    return env[GLOBAL_VIRTUAL_STORE_ENV] === '1'
  }
  return env[GLOBAL_VIRTUAL_STORE_ENV] !== '0'
}

module.exports = {
  hooks: {
    updateConfig(config) {
      const enableGvs = usesMobileGlobalVirtualStore()
      config.enableGlobalVirtualStore = enableGvs
      if (process.platform === 'win32' && !enableGvs) {
        config.virtualStoreDirMaxLength = WINDOWS_VIRTUAL_STORE_DIR_MAX_LENGTH
      }
      return config
    }
  },
  FORCE_IN_CI_ENV,
  GLOBAL_VIRTUAL_STORE_ENV,
  WINDOWS_VIRTUAL_STORE_DIR_MAX_LENGTH,
  usesMobileGlobalVirtualStore
}
