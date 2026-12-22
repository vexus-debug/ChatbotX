"use client"

import { newestOnDemandInboxes } from "@chatbotx.io/business/contact-profile-rules"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@chatbotx.io/ui/components/ui/tooltip"
import { useQueryClient } from "@tanstack/react-query"
import { RefreshCwIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useState } from "react"
import { toast } from "sonner"
import { refreshContactProfileAction } from "@/features/contacts/actions/refresh-contact-profile.action"
import { useApplyUpdatedContact } from "@/features/contacts/hooks/use-auto-refresh-contact-profile"
import type {
  RefreshContactProfileResult,
  RefreshContactProfileSkippedReason,
} from "@/features/contacts/schema/action"
import { useWorkspaceId } from "@/hooks/routing"
import { orpc } from "@/lib/orpc/query"
import { INBOX_MESSAGES_PER_PAGE } from "../../chat/store/chat-store"
import { useChatStore } from "../../chat/store/chat-store-provider"
import { syncConversationMessagesAction } from "../actions/sync-conversation-messages.action"
import type { ListConversationItemResource } from "../schema/resource"
import { canSyncConversationMessages } from "../utils/contact-inbox"

type SyncConversationButtonProps = {
  conversation: ListConversationItemResource
}

/** What one half of the sync did, in words for the member. */
type SyncOutcome = {
  line: string
  /** A half that could not do its job; the other half's success is still shown. */
  isProblem: boolean
}

type ProfileOutcomeText = {
  messageKey:
    | "actions.syncContactDone"
    | "actions.syncContactUpToDate"
    | "actions.syncContactCoolingDown"
    | "actions.syncContactUnavailable"
    | "actions.syncContactFailed"
  isProblem: boolean
}

/** How each profile refresh result reads: exhaustive over the action's contract. */
const profileOutcomeByStatus = {
  updated: { messageKey: "actions.syncContactDone", isProblem: false },
  unavailable: {
    messageKey: "actions.syncContactUnavailable",
    isProblem: true,
  },
  failed: { messageKey: "actions.syncContactFailed", isProblem: true },
} as const satisfies Record<
  Exclude<RefreshContactProfileResult["status"], "skipped">,
  ProfileOutcomeText
>

const profileOutcomeBySkipReason = {
  profileComplete: {
    messageKey: "actions.syncContactUpToDate",
    isProblem: false,
  },
  coolingDown: {
    messageKey: "actions.syncContactCoolingDown",
    isProblem: false,
  },
  channelNotCapable: {
    messageKey: "actions.syncContactUnavailable",
    isProblem: true,
  },
} as const satisfies Record<
  RefreshContactProfileSkippedReason,
  ProfileOutcomeText
>

/**
 * One click brings the conversation up to date from its channel: reads back the
 * messages a lost webhook dropped (`conversations.syncMessages`, where the
 * channel can) and re-reads the contact's profile (`contacts.refreshProfile`,
 * explicit mode, where the channel can). Each half is offered by a capability
 * table, so the button shows when either exists and says what it does.
 */
export function SyncConversationButton({
  conversation,
}: SyncConversationButtonProps) {
  const t = useTranslations()
  const workspaceId = useWorkspaceId()
  const queryClient = useQueryClient()
  const reloadMessages = useChatStore((state) => state.reloadMessages)
  const applyUpdatedContact = useApplyUpdatedContact()
  // Per conversation, so a member who switches away sees no spinner on the
  // next one, and a second sync can start there while the first still runs.
  const [syncingIds, setSyncingIds] = useState<ReadonlySet<string>>(new Set())

  const canSyncMessages = canSyncConversationMessages(conversation)
  // The newest connected inbox whose channel can look a profile up: the rule
  // the server and the auto refresh share.
  const [profileContactInbox] = newestOnDemandInboxes(
    conversation.contactInboxes,
  )
  if (!(canSyncMessages || profileContactInbox)) {
    return null
  }

  const syncMessages = async (conversationId: string): Promise<SyncOutcome> => {
    try {
      const result = await syncConversationMessagesAction(workspaceId, {
        conversationId,
      })
      if (!result?.data) {
        return {
          line: result?.serverError ?? t("actions.syncMessagesFailed"),
          isProblem: true,
        }
      }
      const count = result.data.importedMessages
      return {
        line:
          count === 0
            ? t("actions.syncMessagesUpToDate")
            : t("actions.syncMessagesDone", { count }),
        isProblem: false,
      }
    } catch {
      return { line: t("actions.syncMessagesFailed"), isProblem: true }
    } finally {
      // Pages written before a failure are stored too, so the thread and the
      // contact panel are refreshed whatever the outcome. A phone number or
      // email found in the messages may now be saved.
      await queryClient
        .invalidateQueries({
          queryKey: orpc.contactsAPIs.getContactAuthenticatedAPI.key(),
        })
        .then(() =>
          reloadMessages(workspaceId, conversationId, INBOX_MESSAGES_PER_PAGE),
        )
        .catch(() => undefined)
    }
  }

  const refreshProfile = async (
    contactId: string,
    contactInboxId: string,
  ): Promise<SyncOutcome> => {
    try {
      // The inbox offered is the inbox read, so a disconnected one is never tried.
      const result = await refreshContactProfileAction(workspaceId, contactId, {
        mode: "explicit",
        contactInboxId,
      })
      const outcome = result?.data
      if (!outcome) {
        return {
          line: result?.serverError ?? t("actions.syncContactFailed"),
          isProblem: true,
        }
      }
      if (outcome.status === "updated") {
        // By contact id, never "the open contact": the member may have
        // switched conversation while this ran.
        applyUpdatedContact({
          contactId,
          contact: outcome.contact,
          contactInboxId,
          language: outcome.language,
        })
      }
      const { messageKey, isProblem } =
        outcome.status === "skipped"
          ? profileOutcomeBySkipReason[outcome.reason]
          : profileOutcomeByStatus[outcome.status]
      return { line: t(messageKey), isProblem }
    } catch {
      return { line: t("actions.syncContactFailed"), isProblem: true }
    }
  }

  const setSyncing = (conversationId: string, isSyncing: boolean) =>
    setSyncingIds((previous) => {
      const next = new Set(previous)
      if (isSyncing) {
        next.add(conversationId)
      } else {
        next.delete(conversationId)
      }
      return next
    })

  const sync = async () => {
    const { id: conversationId, contactId } = conversation
    setSyncing(conversationId, true)
    const outcomes = (
      await Promise.all([
        canSyncMessages ? syncMessages(conversationId) : null,
        profileContactInbox
          ? refreshProfile(contactId, profileContactInbox.id)
          : null,
      ])
    ).filter((outcome) => outcome !== null)
    setSyncing(conversationId, false)

    // One toast: a problem first, then what the other half managed.
    const [first, second] = outcomes.toSorted(
      (a, b) => Number(b.isProblem) - Number(a.isProblem),
    )
    if (!first) {
      return
    }
    const options = { description: second?.line }
    if (!first.isProblem) {
      toast.success(first.line, options)
    } else if (outcomes.every((outcome) => outcome.isProblem)) {
      toast.error(first.line, options)
    } else {
      toast.warning(first.line, options)
    }
  }

  let label = t("actions.syncMessages")
  if (profileContactInbox) {
    label = canSyncMessages
      ? t("actions.syncMessagesAndContact")
      : t("actions.syncContact")
  }
  const isSyncing = syncingIds.has(conversation.id)

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            aria-label={label}
            className="shrink-0"
            disabled={isSyncing}
            onClick={sync}
            size="icon"
            type="button"
            variant="ghost"
          >
            <RefreshCwIcon
              aria-hidden
              className={isSyncing ? "animate-spin" : undefined}
            />
          </Button>
        }
      />
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}
