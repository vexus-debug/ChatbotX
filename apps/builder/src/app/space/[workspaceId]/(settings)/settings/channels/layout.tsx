import { getIdFromParams } from "@chatbotx.io/utils"
import { notFound } from "next/navigation"
import type { ReactNode } from "react"
import Link from "next/link"
import { ConnectLinkDialog } from "@/features/connect-links/components/connect-link-dialog"
import { connectLinkProviders } from "@/features/connect-links/lib/link-providers"
import { resolveVisibleChannels } from "@/lib/workspace/resolve-visible-channels"
import { ChannelsAccordionShell } from "./channels-accordion-shell"

type SettingsChannelsLayoutProps = {
  readonly children?: ReactNode
  readonly params: Promise<{ workspaceId: string }>
}

export default async function SettingsChannelsLayout(
  props: SettingsChannelsLayoutProps,
) {
  const workspaceId = getIdFromParams(await props.params, "workspaceId")
  if (!workspaceId) {
    return notFound()
  }

  // Visibility policy + grandfathering live in `resolveVisibleChannels` —
  // shared with each `settings/channels/<channel>/page.tsx` so the rendered
  // rows and the directly-addressable routes can never disagree.
  const visibleChannels = await resolveVisibleChannels(workspaceId)
  if (!visibleChannels) {
    return notFound()
  }

  return (
    <>
      <div className="mb-3 flex items-center justify-end gap-3">
        {visibleChannels.includes("whatsapp") && (
          <Link className="text-sm text-primary underline-offset-4 hover:underline" href={`/space/${workspaceId}/settings/channels/whatsappWeb`}>
            WhatsApp Web QR accounts
          </Link>
        )}
        <ConnectLinkDialog
          providers={connectLinkProviders(visibleChannels)}
          workspaceId={workspaceId}
        />
      </div>
      <ChannelsAccordionShell visibleChannels={visibleChannels}>
        {props.children}
      </ChannelsAccordionShell>
    </>
  )
}
