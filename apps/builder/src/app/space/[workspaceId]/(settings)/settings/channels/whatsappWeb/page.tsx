import { getIdFromParams } from "@chatbotx.io/utils"
import { notFound } from "next/navigation"
import { ManageWhatsappWeb } from "@/features/integration-whatsapp-web/manage-whatsapp-web"
import { requireVisibleChannel } from "@/lib/workspace/require-visible-channel"
import { resolveChannelCreatable } from "@/lib/workspace/resolve-channel-creatable"

export default async function SettingChannelWhatsappWebPage(props: { params: Promise<{ workspaceId: string }> }) {
  const workspaceId = getIdFromParams(await props.params, "workspaceId")
  if (!workspaceId) return notFound()
  await requireVisibleChannel(workspaceId, "whatsapp")
  const canCreate = await resolveChannelCreatable(workspaceId, "whatsapp")
  return <ManageWhatsappWeb canCreate={canCreate} workspaceId={workspaceId} />
}
