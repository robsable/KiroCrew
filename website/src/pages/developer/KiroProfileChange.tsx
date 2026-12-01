import { useEffect, useRef } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ArrowLeftRight, Loader2 } from 'lucide-react'

import { api } from '../../api/client'
import { apiErrorCode } from '../../api/apiError'
import ErrorNotice from '../../components/ErrorNotice'
import { SIGN_IN_TEXT_BUTTON } from '../../components/KasLoginGate'
import KasProfileChoice from '../../components/KasProfileChoice'
import { Btn } from '../../components/ui'
import { Dialog, DialogBody, DialogContent, DialogHeader, DialogTitle } from '../../components/ui/dialog'
import { KAS_LOGIN_STATUS_KEY, useSignInCacheReset } from '../../hooks/useKasLogin'
import { closeRelayCrews } from '../../hooks/useRelayViewerCrews'
import { i18nT } from '../../i18n/t'
import { reportForError } from '../../utils/errorReport'

/** Tell the gateway to forget the choice it holds, if it holds one. */
function drop(held: { current: string | null }) {
  const loginId = held.current
  held.current = null
  if (loginId) void api.kasLoginCancel(loginId).catch(() => {})
}

/**
 * Settings > Kiro account: change the Kiro profile of the stored company
 * sign-in without signing in again. The button asks the gateway to list the
 * sign-in's profiles; the dialog then shows the sign-in's own profile step
 * (`KasProfileChoice`), and the pick is stored by the same poll a sign-in uses.
 * Closing the dialog, or leaving the page, drops the choice the gateway holds.
 */
export function KiroProfileChange({ disabled }: { disabled: boolean }) {
  const queryClient = useQueryClient()
  const resetSignInCaches = useSignInCacheReset()
  // The choice the gateway is holding for this card, until it is stored or dropped.
  const held = useRef<string | null>(null)
  const gone = useRef(false)
  useEffect(() => {
    gone.current = false
    return () => {
      gone.current = true
      drop(held)
    }
  }, [])
  const begin = useMutation({
    mutationFn: api.kasLoginBeginProfileChoice,
    onSuccess: choice => {
      held.current = choice.login_id
      // Listed after the card went away: nobody is left to pick.
      if (gone.current) drop(held)
    },
  })
  const pick = useMutation({
    mutationFn: ({ loginId, arn }: { loginId: string; arn: string }) => api.kasLoginPoll(loginId, arn),
    onSuccess: result => {
      if (result.status !== 'authorized') return
      held.current = null
      // Open relay Crew windows ran on the old profile.
      void closeRelayCrews()
      void queryClient.invalidateQueries({ queryKey: KAS_LOGIN_STATUS_KEY })
      void queryClient.invalidateQueries({ queryKey: ['kas-bundle'] })
      resetSignInCaches()
      begin.reset()
    },
  })
  const close = () => {
    drop(held)
    begin.reset()
    pick.reset()
  }
  const choice = begin.data
  // A pick the gateway answered without storing it: the choice timed out, or
  // the sign-in changed while it was open.
  const notStored = pick.data && pick.data.status !== 'authorized'
  const failure = begin.error ?? pick.error
  let body = null
  if (apiErrorCode(begin.error) === 'no_other_profile') {
    body = (
      <p className="m-0 text-[13px] leading-relaxed text-muted" data-testid="kiro-profile-change-one">
        {i18nT('pages.developer.kiroSignInCard.change_profile_one')}
      </p>
    )
  } else if (failure || notStored) {
    body = (
      // askAgent on: the dialog holds no draft, and the hand-off closes it.
      <ErrorNotice
        askAgent
        onHandoff={close}
        message={failure ? failure.message : i18nT('pages.developer.kiroSignInCard.change_profile_not_changed')}
        report={failure ? reportForError(failure) : undefined}
        testId="kiro-profile-change-error"
      />
    )
  } else if (choice) {
    body = (
      <KasProfileChoice
        profiles={choice.profiles}
        selected={choice.selected}
        current={choice.current}
        busy={pick.isPending}
        notice=""
        askAgent={false}
        cancelLabel={i18nT('components.confirmDialog.cancel')}
        onContinue={arn => pick.mutate({ loginId: choice.login_id, arn })}
        onCancel={close}
      />
    )
  }
  return (
    <>
      <Btn
        type="button"
        disabled={disabled || begin.isPending}
        onClick={() => begin.mutate()}
        className={`mt-1 ${SIGN_IN_TEXT_BUTTON}`}
        data-testid="kiro-profile-change"
      >
        {begin.isPending ? (
          <Loader2 className="lucide-inline animate-spin" aria-hidden="true" />
        ) : (
          <ArrowLeftRight className="lucide-inline" aria-hidden="true" />
        )}
        {i18nT('pages.developer.kiroSignInCard.change_profile')}
      </Btn>
      <Dialog open={body !== null} onOpenChange={open => { if (!open) close() }}>
        <DialogContent maxWidth={440} data-testid="kiro-profile-change-dialog">
          <DialogHeader>
            <DialogTitle>{i18nT('pages.developer.kiroSignInCard.change_profile')}</DialogTitle>
          </DialogHeader>
          <DialogBody>{body}</DialogBody>
        </DialogContent>
      </Dialog>
    </>
  )
}
