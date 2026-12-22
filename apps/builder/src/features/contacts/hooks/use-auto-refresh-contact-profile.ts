"use client"

import {
  hasEmptyProfileName,
  isMissingLateProfileDetails,
  newestOnDemandInboxes,
} from "@chatbotx.io/business/contact-profile-rules"
import type { ChannelType } from "@chatbotx.io/database/partials"
import { hasRealAvatar } from "@chatbotx.io/utils/no-avatar-sentinel"
import { useQueryClient } from "@tanstack/react-query"
import { type RefObject, useCallback, useEffect, useRef } from "react"
import type { ListConversationItemResource } from "@/features/conversations/schema/resource"
import { useWorkspaceId } from "@/hooks/routing"
import { orpc } from "@/lib/orpc/query"
import { useChatStore } from "../../chat/store/chat-store-provider"
import { refreshContactProfileAction } from "../actions/refresh-contact-profile.action"
import type { GetContactResponse } from "../schema/query"
import type { ContactResource } from "../schema/resource"
import { useInvalidateContacts } from "./use-contacts"

export type SetContactData = (
  updater: (prev: GetContactResponse | null) => GetContactResponse | null,
) => void

export type UseAutoRefreshContactProfileProps = {
  workspaceId: string
  conversation: ListConversationItemResource | null | undefined
  setContactData: SetContactData
  /**
   * Called right after the panel-local patch, with the contactId that was
   * updated — lets the panel re-fetch the canonical contact from the server
   * so its `contactData` converges even if an earlier `getContact` request
   * (fired when the panel first opened) resolves AFTER this patch and would
   * otherwise overwrite it with stale data. The immediate `setContactData`
   * patch above is kept for instant UI feedback; this is a convergence
   * guarantee, not a replacement for it.
   */
  onProfileUpdated?: (contactId: string) => void
}

type RefreshTarget = {
  contactId: string
  contactInboxId: string
}

/** A contact still incomplete is tried again when shown after this long. */
const RETRY_INTERVAL_MS = 5 * 60 * 1000

/**
 * Whether `conversation` is eligible for an auto-refresh attempt, and if so with
 * which inbox: a nameless contact with its newest capable inbox, or one with no
 * profile details with the newest inbox that shares them, which needs the
 * contact to have written there. Pure — does not consult `lastAttemptAt`; the
 * effect still gates on that itself.
 */
const selectRefreshTarget = (
  conversation: ListConversationItemResource | null | undefined,
): RefreshTarget | null => {
  if (!(conversation?.contact && conversation.contactId)) {
    return null
  }
  const { contact } = conversation
  const contactInboxes = newestOnDemandInboxes(conversation.contactInboxes)
  const contactInbox = hasEmptyProfileName(contact)
    ? contactInboxes[0]
    : contactInboxes.find(
        ({ channel, lastIncomingMessageAt }) =>
          lastIncomingMessageAt &&
          isMissingLateProfileDetails(channel as ChannelType, contact),
      )
  if (!contactInbox) {
    return null
  }
  return { contactId: conversation.contactId, contactInboxId: contactInbox.id }
}

type ApplyUpdatedContactDeps = {
  updateContact: (contactId: string, data: Partial<ContactResource>) => void
  fillContactInboxLanguage: (contactInboxId: string, language: string) => void
  /** The open contact panel's cache; omitted when it is not showing this contact. */
  setContactData?: SetContactData
  onProfileUpdated?: (contactId: string) => void
}

/**
 * Shows a contact the server just returned (a saved edit, a profile refresh):
 * the chat store patch (header and conversation list) runs for any contactId —
 * the store is keyed by id, independent of what the panel currently shows; the
 * panel-local patch and convergence callback only run when the caller passes
 * them, i.e. while the panel is STILL showing this contact.
 */
export const applyUpdatedContact = (
  {
    contactId,
    contact,
    contactInboxId,
    language,
  }: {
    contactId: string
    contact: ContactResource
    contactInboxId?: string
    language?: string
  },
  {
    updateContact,
    fillContactInboxLanguage,
    setContactData,
    onProfileUpdated,
  }: ApplyUpdatedContactDeps,
) => {
  // The screen shows an avatar the server resolved when it loaded the contact
  // (a proxied channel picture); the returned row carries the raw column, which
  // is empty or a "no avatar" marker for that contact. Only a real new one
  // replaces what is shown.
  const { avatar, ...contactWithoutAvatar } = contact
  const shown = hasRealAvatar(avatar) ? contact : contactWithoutAvatar
  updateContact(contactId, shown)
  if (language && contactInboxId) {
    fillContactInboxLanguage(contactInboxId, language)
  }
  if (setContactData) {
    setContactData((prev) => prev && { ...prev, ...shown })
    onProfileUpdated?.(contactId)
  }
}

/**
 * `applyUpdatedContact` for a caller that is not the contact panel (the contact
 * field editor, the header's sync button): every surface of the contact `contactId`
 * is patched by id, so a result that lands after the member switched
 * conversation updates the right contact and no other. The panel's cached
 * contact is patched only when it is cached (never created), then refetched,
 * and the contacts list is invalidated (TanStack Query data is not touched by
 * the store patch).
 */
export function useApplyUpdatedContact() {
  const workspaceId = useWorkspaceId()
  const queryClient = useQueryClient()
  const invalidateContacts = useInvalidateContacts()
  const updateContact = useChatStore((state) => state.updateContact)
  const fillContactInboxLanguage = useChatStore(
    (state) => state.fillContactInboxLanguage,
  )

  return useCallback(
    (updated: Parameters<typeof applyUpdatedContact>[0]): void => {
      const queryKey = orpc.contactsAPIs.getContactAuthenticatedAPI.queryKey({
        input: { workspaceId, contactId: updated.contactId },
      })
      applyUpdatedContact(updated, {
        updateContact,
        fillContactInboxLanguage,
        setContactData: (updater) =>
          queryClient.setQueryData(
            queryKey,
            (previous) => updater(previous ?? null) ?? undefined,
          ),
      })
      queryClient.invalidateQueries({ queryKey })
      invalidateContacts()
    },
    [
      workspaceId,
      queryClient,
      invalidateContacts,
      updateContact,
      fillContactInboxLanguage,
    ],
  )
}

type ApplyRefreshResultDeps = ApplyUpdatedContactDeps & {
  isMountedRef: RefObject<boolean>
  activeContactIdRef: RefObject<string | null>
}

/**
 * Applies a settled `refreshContactProfileAction` result. `isMounted` and
 * `activeContactId` are read from the refs at call time, never captured, so
 * they reflect state as of when the promise actually settles.
 */
const applyRefreshResult = (
  { contactId, contactInboxId }: RefreshTarget,
  result: Awaited<ReturnType<typeof refreshContactProfileAction>>,
  {
    isMountedRef,
    activeContactIdRef,
    setContactData,
    onProfileUpdated,
    ...storeDeps
  }: ApplyRefreshResultDeps,
) => {
  if (!isMountedRef.current) {
    return
  }
  if (result?.data?.status !== "updated") {
    return
  }
  const { contact, language } = result.data
  const isPanelShowingContact = activeContactIdRef.current === contactId
  applyUpdatedContact(
    { contactId, contact, contactInboxId, language },
    {
      ...storeDeps,
      ...(isPanelShowingContact && { setContactData, onProfileUpdated }),
    },
  )
}

/**
 * Fires `refreshContactProfileAction` at most once per `contactId` every
 * `RETRY_INTERVAL_MS` per mount for an eligible contact (`selectRefreshTarget`).
 * Silent — no toast, no retry on another inbox.
 *
 * The action is called directly rather than through `useAction`, so each
 * attempt gets its own promise/closure and applies its result independent of
 * any other attempt's order — `useAction` is scoped to one bound action and
 * would let a later attempt silently drop an earlier one's result.
 * `isMountedRef` guards against applying a result after unmount;
 * `activeContactIdRef` guards the panel-local patch against a stale contact
 * resolving after the panel has switched to another one.
 */
export function useAutoRefreshContactProfile(
  props: UseAutoRefreshContactProfileProps,
): void {
  const { workspaceId, conversation, setContactData, onProfileUpdated } = props
  const lastAttemptAt = useRef<Map<string, number>>(new Map())
  const updateContact = useChatStore((state) => state.updateContact)
  const fillContactInboxLanguage = useChatStore(
    (state) => state.fillContactInboxLanguage,
  )
  const isMountedRef = useRef(true)
  const activeContactIdRef = useRef<string | null>(null)

  // Re-arm on setup, not just clean up on teardown: React (with
  // reactStrictMode, apps/builder/next.config.ts) double-invokes effects in
  // dev — setup, cleanup, setup — on initial mount. A cleanup-only effect
  // would set this to `false` on the first cleanup and never set it back to
  // `true`, silently disabling every `.then()` below for the component's
  // entire lifetime in `next dev` (production is single-invoke and
  // unaffected, but this must not ship either way).
  useEffect(() => {
    isMountedRef.current = true
    return () => {
      isMountedRef.current = false
    }
  }, [])

  // Keep the nameless-contact refresh: it hydrates profile fields beyond the
  // avatar. This hook attempts it once per contact per interval. A simultaneous
  // avatar proxy request is jobId-deduped, no-ops once the avatar is set, and
  // writes through setAvatarIfEmpty. Profile refresh is an unconditional last
  // writer, so the bounded overlap can orphan at most one avatars/<id> object.
  useEffect(() => {
    // Track which contact the panel is currently showing regardless of
    // eligibility — a later-resolving attempt for a PREVIOUS contact must
    // never patch `setContactData` once the panel has moved on.
    activeContactIdRef.current = conversation?.contactId ?? null

    const target = selectRefreshTarget(conversation)
    if (!target) {
      return
    }
    const { contactId, contactInboxId } = target
    const attemptedAt = lastAttemptAt.current.get(contactId)
    if (
      attemptedAt !== undefined &&
      Date.now() - attemptedAt < RETRY_INTERVAL_MS
    ) {
      return
    }
    lastAttemptAt.current.set(contactId, Date.now())

    refreshContactProfileAction(workspaceId, contactId, { contactInboxId })
      .then((result) =>
        applyRefreshResult(target, result, {
          isMountedRef,
          activeContactIdRef,
          updateContact,
          fillContactInboxLanguage,
          setContactData,
          onProfileUpdated,
        }),
      )
      .catch(() => undefined) // transport failure (network/RSC) — silent, no state update, no retry
  }, [
    conversation,
    workspaceId,
    updateContact,
    fillContactInboxLanguage,
    setContactData,
    onProfileUpdated,
  ])
}
