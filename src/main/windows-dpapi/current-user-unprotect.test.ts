import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import {
  resetWindowsSecurityLoadForTests,
  setWindowsSecurityForTests
} from '../../shared/secure-storage/windows-security-addon'
import { createFakeWindowsSecurity } from '../../shared/secure-storage/windows-security-addon.test-fixture'
import { createLatestBlobDpapiUnprotect } from './current-user-unprotect'

const BLOB_A = Buffer.from('blob-a').toString('base64')
const BLOB_B = Buffer.from('blob-b').toString('base64')

describe('createLatestBlobDpapiUnprotect', () => {
  let dpapiUnprotectData: Mock<(blob: Uint8Array) => Uint8Array | null>

  beforeEach(() => {
    resetWindowsSecurityLoadForTests()
    dpapiUnprotectData = vi.fn<(blob: Uint8Array) => Uint8Array | null>(() => null)
    const fake = createFakeWindowsSecurity()
    fake.dpapiUnprotectData = dpapiUnprotectData
    setWindowsSecurityForTests(fake)
  })

  it('retries after a null refusal instead of caching it for the process lifetime', async () => {
    dpapiUnprotectData.mockReturnValueOnce(null).mockReturnValueOnce(Buffer.from('secret'))
    const unprotect = createLatestBlobDpapiUnprotect()

    expect(await unprotect(BLOB_A)).toBeNull()
    // The same unchanged blob must run DPAPI again once it is available, not replay the refusal.
    expect(await unprotect(BLOB_A)).toEqual(Buffer.from('secret'))
    expect(dpapiUnprotectData).toHaveBeenCalledTimes(2)
  })

  it('keeps a successful result for the latest blob and shares one in-flight call', async () => {
    dpapiUnprotectData.mockReturnValueOnce(Buffer.from('secret'))
    const unprotect = createLatestBlobDpapiUnprotect()

    const first = unprotect(BLOB_A)
    const second = unprotect(BLOB_A)
    expect(await first).toEqual(Buffer.from('secret'))
    expect(await second).toEqual(Buffer.from('secret'))
    expect(await unprotect(BLOB_A)).toEqual(Buffer.from('secret'))
    expect(dpapiUnprotectData).toHaveBeenCalledTimes(1)

    dpapiUnprotectData.mockReturnValueOnce(Buffer.from('rotated'))
    expect(await unprotect(BLOB_B)).toEqual(Buffer.from('rotated'))
    expect(dpapiUnprotectData).toHaveBeenCalledTimes(2)
  })

  it('drops a rejection so a later call retries', async () => {
    dpapiUnprotectData
      .mockImplementationOnce(() => {
        throw new Error('transient')
      })
      .mockReturnValueOnce(Buffer.from('secret'))
    const unprotect = createLatestBlobDpapiUnprotect()

    await expect(unprotect(BLOB_A)).rejects.toThrow('transient')
    expect(await unprotect(BLOB_A)).toEqual(Buffer.from('secret'))
  })

  it('does not let an older refused blob clear the newer cached result', async () => {
    dpapiUnprotectData.mockReturnValueOnce(null).mockReturnValueOnce(Buffer.from('b'))
    const unprotect = createLatestBlobDpapiUnprotect()

    // Start blob A, then switch to blob B before A's refusal settles.
    const older = unprotect(BLOB_A)
    const newer = unprotect(BLOB_B)
    expect(await older).toBeNull()
    expect(await newer).toEqual(Buffer.from('b'))

    expect(await unprotect(BLOB_B)).toEqual(Buffer.from('b'))
    expect(dpapiUnprotectData).toHaveBeenCalledTimes(2)
  })
})
