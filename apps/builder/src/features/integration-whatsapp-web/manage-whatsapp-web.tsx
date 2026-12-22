"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { PlusCircleIcon, RefreshCwIcon } from "lucide-react"
import { useEffect, useState } from "react"
import { orpc } from "@/lib/orpc/query"
import { WhatsappWebQrDialog } from "./components/whatsapp-web-qr-dialog"

export function ManageWhatsappWeb({ workspaceId, canCreate = true }: { workspaceId: string; canCreate?: boolean }) {
  const [open, setOpen] = useState(false)
  const [accountId, setAccountId] = useState<string | null>(null)
  const queryClient = useQueryClient()
  const accounts = useQuery(orpc.whatsappWebAPI.list.queryOptions({ input: { workspaceId } }))
  const runtime = useQuery(orpc.whatsappWebAPI.runtimeSettings.queryOptions({ input: { workspaceId } }))
  const [startTime, setStartTime] = useState("00:00")
  const [endTime, setEndTime] = useState("23:59")
  const [timezone, setTimezone] = useState("UTC")
  const [runtimeInitialized, setRuntimeInitialized] = useState(false)
  useEffect(() => {
    if (runtime.data && !runtimeInitialized) {
      setStartTime(runtime.data.startTime)
      setEndTime(runtime.data.endTime)
      setTimezone(runtime.data.timezone)
      setRuntimeInitialized(true)
    }
  }, [runtime.data, runtimeInitialized])
  const saveRuntime = useMutation(orpc.whatsappWebAPI.updateRuntimeSettings.mutationOptions({
    onSuccess: async () => { await queryClient.invalidateQueries({ queryKey: orpc.whatsappWebAPI.runtimeSettings.key() }) },
  }))
  return <div className="flex flex-col gap-4">
    <section className="rounded-md border p-4 space-y-3">
      <div><h3 className="font-semibold">Worker operating controls</h3><p className="text-muted-foreground text-sm">Pause disconnects linked WhatsApp Web sessions. Outside operating hours, sessions are closed and reconnect automatically when the window opens.</p></div>
      {runtime.data && <>
        <div className="flex items-center justify-between gap-3"><span className="text-sm">Session processing</span><Button size="sm" variant={runtime.data.paused ? "default" : "outline"} disabled={saveRuntime.isPending} onClick={() => saveRuntime.mutate({ workspaceId, paused: !runtime.data!.paused, startTime, endTime, timezone })}>{runtime.data.paused ? "Resume" : "Pause"}</Button></div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <label className="flex flex-col gap-1 text-sm">Start time<input className="h-9 rounded-md border bg-background px-2" type="time" value={startTime} onChange={(e) => setStartTime(e.target.value)} /></label>
          <label className="flex flex-col gap-1 text-sm">End time<input className="h-9 rounded-md border bg-background px-2" type="time" value={endTime} onChange={(e) => setEndTime(e.target.value)} /></label>
          <label className="flex flex-col gap-1 text-sm">IANA timezone<input className="h-9 rounded-md border bg-background px-2" value={timezone} onChange={(e) => setTimezone(e.target.value)} placeholder="Africa/Lagos" /></label>
        </div>
        <div className="flex justify-end"><Button size="sm" variant="outline" disabled={saveRuntime.isPending || !startTime || !endTime || !timezone.trim()} onClick={() => saveRuntime.mutate({ workspaceId, paused: runtime.data!.paused, startTime, endTime, timezone })}>Save operating hours</Button></div>
        {saveRuntime.isError && <p className="text-destructive text-xs">Could not save WhatsApp Web operating controls.</p>}
      </>}
    </section>
    <div className="flex items-center justify-between gap-3">
      <div><h2 className="text-lg font-semibold">WhatsApp Web accounts</h2><p className="text-muted-foreground text-sm">Connect a WhatsApp account by scanning a QR code from Linked devices.</p></div>
      <Button disabled={!canCreate} onClick={() => { setAccountId(null); setOpen(true) }}><PlusCircleIcon className="size-4" />Connect account</Button>
    </div>
    {accounts.isPending ? <p className="text-muted-foreground text-sm">Loading accounts…</p> : accounts.isError ? <p className="text-destructive text-sm">Could not load WhatsApp Web accounts.</p> : accounts.data.data.length === 0 ? <div className="rounded-md border p-6 text-center text-sm text-muted-foreground">No WhatsApp Web accounts connected yet.</div> : <div className="divide-y rounded-md border">{accounts.data.data.map((account) => <div className="flex items-center justify-between gap-3 p-4" key={account.id}><div className="min-w-0"><p className="truncate font-medium">{account.name}</p><p className="text-muted-foreground text-xs">{account.accountJid} · {account.status}</p>{account.lastError && <p className="text-destructive text-xs">{account.lastError}</p>}</div><Button size="sm" variant="outline" onClick={() => { setAccountId(account.id); setOpen(true) }}><RefreshCwIcon className="size-4" />Re-link</Button></div>)}</div>}
    <WhatsappWebQrDialog workspaceId={workspaceId} accountId={accountId} open={open} onOpenChange={setOpen} onConnected={() => { void queryClient.invalidateQueries({ queryKey: orpc.whatsappWebAPI.list.key() }) }} />
  </div>
}
