import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { renderWithProviders } from './helpers'
import { KiroSignInCard } from '../pages/developer/KiroSignInCard'
import { api, type KasLoginProfileChoice, type KasLoginStatus } from '../api/client'
import { ApiError } from '../api/apiError'

vi.mock('../api/client', async importOriginal => {
  const mod = await importOriginal<typeof import('../api/client')>()
  return {
    ...mod,
    api: {
      ...mod.api,
      kasLoginStatus: vi.fn(),
      kirocrewConfig: vi.fn().mockResolvedValue({ agent: { acp_backend: 'kas' } }),
      kasLoginSources: vi.fn().mockResolvedValue({
        active: 'kiro_crew',
        kiro_crew: { stored: true },
        kiro_cli: { stored: false, usable: false },
        name_pending: false,
        same_account: null,
        can_use_kiro_cli: false,
      }),
      kasLoginBeginProfileChoice: vi.fn(),
      kasLoginPoll: vi.fn(),
      kasLoginCancel: vi.fn().mockResolvedValue({ ok: true }),
      sessionsUsageRefresh: vi.fn().mockRejectedValue(new Error('no refresh in this test')),
    },
  }
})

const kasLoginStatus = vi.mocked(api.kasLoginStatus)
const beginProfileChoice = vi.mocked(api.kasLoginBeginProfileChoice)
const kasLoginPoll = vi.mocked(api.kasLoginPoll)
const kasLoginCancel = vi.mocked(api.kasLoginCancel)
const sessionsUsageRefresh = vi.mocked(api.sessionsUsageRefresh)

const US = 'arn:aws:codewhisperer:us-east-1:111122223333:profile/USUSUSUSUSUS'
const FRA = 'arn:aws:codewhisperer:eu-central-1:111122223333:profile/FRAFRAFRAFRA'
const CHOICE: KasLoginProfileChoice = {
  login_id: 'choice-1',
  profiles: [
    { arn: US, name: 'Kiro US', region: 'us-east-1' },
    { arn: FRA, name: 'Kiro Frankfurt', region: 'eu-central-1' },
  ],
  selected: US,
  current: US,
}
const COMPANY: KasLoginStatus = {
  authenticated: true,
  provider: 'Enterprise',
  identity: 'identity_center',
  transport: 'device',
  expires_at: '2099-01-01T00:00:00Z',
  expired: false,
  has_refresh_token: true,
  refresh_rejected: false,
  usable: true,
  profile: { region: 'us-east-1', account: '111122223333' },
  can_change_profile: true,
}

/** The card for *status*, once its signed-in buttons show. */
async function card(status: KasLoginStatus) {
  kasLoginStatus.mockResolvedValue(status)
  const view = renderWithProviders(<KiroSignInCard />)
  await screen.findByTestId('kiro-sign-in-logout')
  return view
}

/** The card with the profile dialog open on the two profiles. */
async function choosing(offered: KasLoginProfileChoice = CHOICE) {
  beginProfileChoice.mockResolvedValue(offered)
  const view = await card(COMPANY)
  fireEvent.click(screen.getByTestId('kiro-profile-change'))
  const choice = await screen.findByTestId('kas-profile-choice')
  return { ...view, choice }
}

describe('KiroProfileChange', () => {
  beforeEach(() => {
    kasLoginStatus.mockReset()
    beginProfileChoice.mockReset()
    kasLoginPoll.mockReset()
    kasLoginCancel.mockClear()
    sessionsUsageRefresh.mockClear()
  })

  it.each([
    ['a social sign-in', { ...COMPANY, provider: 'Google', identity: 'social', profile: null, can_change_profile: false }],
    ['a company sign-in whose profile is pinned', { ...COMPANY, can_change_profile: false }],
    ['a gateway that does not offer it', { ...COMPANY, can_change_profile: undefined }],
    ['a sign-in that expired', { ...COMPANY, refresh_rejected: true }],
  ])('offers no profile change for %s', async (_name, status) => {
    await card(status)
    expect(screen.queryByTestId('kiro-profile-change')).toBeNull()
  })

  it('changes a US sign-in to the Frankfurt profile with no new sign-in', async () => {
    kasLoginPoll.mockResolvedValue({ status: 'authorized' })
    const { choice } = await choosing()
    // Each profile by name and Region, as on the sign-in step.
    expect(within(choice).getByText('Kiro US')).toBeInTheDocument()
    expect(within(choice).getByText('us-east-1')).toBeInTheDocument()
    expect(within(choice).getByText('eu-central-1')).toBeInTheDocument()
    // The profile in use is selected, and picking it again changes nothing.
    expect(within(choice).getByRole('radio', { name: 'Kiro US' })).toBeChecked()
    expect(within(choice).getByRole('button', { name: 'Continue' })).toBeDisabled()

    const statusReads = kasLoginStatus.mock.calls.length
    fireEvent.click(within(choice).getByRole('radio', { name: 'Kiro Frankfurt' }))
    fireEvent.click(within(choice).getByRole('button', { name: 'Continue' }))

    await waitFor(() => expect(screen.queryByTestId('kiro-profile-change-dialog')).toBeNull())
    expect(kasLoginPoll).toHaveBeenCalledWith('choice-1', FRA)
    // The card and the credits re-read: both name the new profile's Region.
    await waitFor(() => expect(kasLoginStatus.mock.calls.length).toBeGreaterThan(statusReads))
    await waitFor(() => expect(sessionsUsageRefresh).toHaveBeenCalled())
    expect(kasLoginCancel).not.toHaveBeenCalled()
  })

  it('lets the preselected profile be picked when the one in use is not listed', async () => {
    kasLoginPoll.mockResolvedValue({ status: 'authorized' })
    const { choice } = await choosing({ ...CHOICE, current: '' })
    expect(within(choice).getByRole('radio', { name: 'Kiro US' })).toBeChecked()
    fireEvent.click(within(choice).getByRole('button', { name: 'Continue' }))
    await waitFor(() => expect(kasLoginPoll).toHaveBeenCalledWith('choice-1', US))
  })

  it('sits on its own line, apart from Switch account and Sign out', async () => {
    await card(COMPANY)
    const row = screen.getByTestId('kiro-sign-in-logout').parentElement
    expect(within(row as HTMLElement).getAllByRole('button')).toHaveLength(2)
    expect(within(row as HTMLElement).queryByTestId('kiro-profile-change')).toBeNull()
    expect(screen.getByTestId('kiro-profile-change')).toHaveTextContent('Change Kiro profile')
  })

  it('drops the choice on Cancel and stores nothing', async () => {
    const { choice } = await choosing()
    fireEvent.click(within(choice).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByTestId('kiro-profile-change-dialog')).toBeNull())
    expect(kasLoginCancel).toHaveBeenCalledWith('choice-1')
    expect(kasLoginPoll).not.toHaveBeenCalled()
  })

  it('drops the choice when the card goes away', async () => {
    const { unmount } = await choosing()
    unmount()
    expect(kasLoginCancel).toHaveBeenCalledWith('choice-1')
  })

  it('says a sign-in with one profile has nothing to change', async () => {
    beginProfileChoice.mockRejectedValue(
      new ApiError(409, 'This sign-in has no other Kiro profile to change to.', '{"code":"no_other_profile"}'),
    )
    await card(COMPANY)
    fireEvent.click(screen.getByTestId('kiro-profile-change'))
    expect(await screen.findByTestId('kiro-profile-change-one')).toHaveTextContent(
      'This sign-in has one Kiro profile, so there is nothing to change.',
    )
    expect(screen.queryByTestId('kiro-profile-change-error')).toBeNull()
  })

  it('shows why the profiles could not be listed', async () => {
    beginProfileChoice.mockRejectedValue(
      new ApiError(409, 'This sign-in has expired. Sign in again.', '{"code":"sign_in_expired"}'),
    )
    await card(COMPANY)
    fireEvent.click(screen.getByTestId('kiro-profile-change'))
    expect(await screen.findByTestId('kiro-profile-change-error')).toHaveTextContent(
      'This sign-in has expired. Sign in again.',
    )
  })

  it('says the profile was not changed when the gateway stored nothing', async () => {
    kasLoginPoll.mockResolvedValue({ status: 'error', code: 'sign_in_changed' })
    const { choice } = await choosing()
    fireEvent.click(within(choice).getByRole('radio', { name: 'Kiro Frankfurt' }))
    fireEvent.click(within(choice).getByRole('button', { name: 'Continue' }))
    expect(await screen.findByTestId('kiro-profile-change-error')).toHaveTextContent('The profile was not changed.')
    expect(sessionsUsageRefresh).not.toHaveBeenCalled()
  })
})
