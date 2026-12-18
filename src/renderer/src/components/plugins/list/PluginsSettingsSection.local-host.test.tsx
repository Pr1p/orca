// @vitest-environment happy-dom

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { ActiveSettingsSectionProvider } from '../../settings/section-layout/SettingsSection'
import { TooltipProvider } from '../../ui/tooltip'
import { PluginsSettingsSection } from './PluginsSettingsSection'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const stubPluginsApi = (): void => {
  vi.stubGlobal('api', {
    updater: { getVersion: async () => '9.9.9' },
    plugins: {
      list: async () => [],
      refresh: async () => [],
      onChanged: () => () => {},
      listMarketplaces: async () => [],
      listMarketplacePlugins: async () => [],
      getLogs: async () => [],
      getInstallCounts: async () => ({}),
      onInstallCountsChanged: () => () => {},
      getInstalledManifest: async () => null,
      getRollbackVersion: async () => null
    }
  })
}

const settings = {
  ...getDefaultSettings('/home/test'),
  pluginSystemEnabled: true,
  experimentalAppRail: true
}

it('says plugins are local-only when Settings is scoped to a remote host', () => {
  stubPluginsApi()
  render(
    <TooltipProvider>
      <ActiveSettingsSectionProvider value="plugins">
        <PluginsSettingsSection
          mounted
          settings={settings}
          updateSettings={async () => {}}
          remoteHostName="Berlin"
        />
      </ActiveSettingsSectionProvider>
    </TooltipProvider>
  )
  expect(screen.getByText(/Local plugins\. Berlin keeps its own\./i)).toBeDefined()
})

it('keeps the normal description on this computer', () => {
  stubPluginsApi()
  render(
    <TooltipProvider>
      <ActiveSettingsSectionProvider value="plugins">
        <PluginsSettingsSection mounted settings={settings} updateSettings={async () => {}} />
      </ActiveSettingsSectionProvider>
    </TooltipProvider>
  )
  expect(screen.queryByText(/Local plugins\. /i)).toBeNull()
  expect(screen.getByText(/Themes, languages, commands, and more/i)).toBeDefined()
})
