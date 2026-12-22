"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { PlusCircleIcon, RefreshCwIcon } from "lucide-react"
import { useState } from "react"
import { orpc } from "@/lib/orpc/query"
import { WhatsappWebQrDialog } from "./components/whatsapp-web-qr-dialog"

export function ManageWhatsappWeb({ workspaceId, canCreate = true }: { workspaceId: string; canCreate?: boolean }) {
  const [open, setOpen] = useState(false)
  const [accountId, setAccountId] = useState<string | null>(null)
  const queryClient = useQueryClient()
  const accounts = useQuery(orpc.whatsappWebAPI.list.queryOptions({ input: { workspaceId } }))
  return <div className="flex flex-col gap-4">
    <div className="flex items-center justify-between gap-3">
      <div><h2 className="text-lg font-semibold">WhatsApp Web accounts</h2><p className="text-muted-foreground text-sm">Connect a WhatsApp account by scanning a QR code from Linked devices.</p></div>
      <Button disabled={!canCreate} onClick={() => { setAccountId(null); setOpen(true) }}><PlusCircleIcon className="size-4" />Connect account</Button>
    </div>
    {accounts.isPending ? <p className="text-muted-foreground text-sm">Loading accounts…</p> : accounts.isError ? <p className="text-destructive text-sm">Could not load WhatsApp Web accounts.</p> : accounts.data.data.length === 0 ? <div className="rounded-md border p-6 text-center text-sm text-muted-foreground">No WhatsApp Web accounts connected yet.</div> : <div className="divide-y rounded-md border">{accounts.data.data.map((account) => <div className="flex items-center justify-between gap-3 p-4" key={account.id}><div className="min-w-0"><p className="truncate font-medium">{account.name}</p><p className="text-muted-foreground text-xs">{account.accountJid} · {account.status}</p>{account.lastError && <p className="text-destructive text-xs">{account.lastError}</p>}</div><Button size="sm" variant="outline" onClick={() => { setAccountId(account.id); setOpen(true) }}><RefreshCwIcon className="size-4" />Re-link</Button></div>)}</div>}
    <WhatsappWebQrDialog workspaceId={workspaceId} accountId={accountId} open={open} onOpenChange={setOpen} onConnected={() => { void queryClient.invalidateQueries({ queryKey: orpc.whatsappWebAPI.list.key() }) }} />
  </div>
}
