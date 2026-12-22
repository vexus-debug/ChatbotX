"use client"

import { Alert, AlertDescription } from "@chatbotx.io/ui/components/ui/alert"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@chatbotx.io/ui/components/ui/dialog"
import { useMutation, useQuery } from "@tanstack/react-query"
import QRCode from "react-qr-code"
import { Loader2Icon, RefreshCwIcon } from "lucide-react"
import { useCallback, useEffect, useRef, useState } from "react"
import { toast } from "sonner"
import { useInvalidateInboxes } from "@/features/inboxes/provider/inbox-hook"
import { orpc } from "@/lib/orpc/query"

const TERMINAL = new Set(["connected", "expired", "cancelled", "failed"])

export function WhatsappWebQrDialog({
  workspaceId, accountId, open, onOpenChange, onConnected,
}: {
  workspaceId: string
  accountId?: string | null
  open: boolean
  onOpenChange: (open: boolean) => void
  onConnected?: (result: { inboxId: string | null; integrationId: string | null }) => void
}) {
  const [loginId, setLoginId] = useState<string | null>(null)
  const handled = useRef<string | null>(null)
  const invalidateInboxes = useInvalidateInboxes()
  const start = useMutation(orpc.whatsappWebAPI.startQrLogin.mutationOptions({
    onSuccess: (result) => setLoginId(result.id),
    onError: (error) => toast.error(error.message || "Could not start WhatsApp connection"),
  }))
  const cancel = useMutation(orpc.whatsappWebAPI.cancelQrLogin.mutationOptions())
  const query = useQuery(orpc.whatsappWebAPI.getQrLogin.queryOptions({
    input: { workspaceId, id: loginId ?? "" },
    enabled: Boolean(loginId) && open,
    refetchInterval: (q) => q.state.data && TERMINAL.has(q.state.data.status) ? false : 2000,
  }))
  const login = query.data
  const { reset: resetStart } = start
  const close = useCallback(() => {
    setLoginId(null)
    resetStart()
    onOpenChange(false)
  }, [resetStart, onOpenChange])
  const begin = useCallback(() => {
    setLoginId(null)
    start.mutate({ workspaceId, accountId: accountId ?? undefined })
  }, [start, workspaceId, accountId])

  useEffect(() => {
    if (open && !loginId && start.isIdle) begin()
  }, [open, loginId, start.isIdle, begin])
  useEffect(() => {
    if (login?.status !== "connected" || handled.current === login.id) return
    handled.current = login.id
    toast.success("WhatsApp account connected")
    invalidateInboxes()
    onConnected?.({ inboxId: login.inboxId, integrationId: login.integrationId })
    close()
  }, [login, invalidateInboxes, onConnected, close])

  const handleOpenChange = (next: boolean) => {
    if (next) return onOpenChange(true)
    if (loginId && login && !TERMINAL.has(login.status)) cancel.mutate({ workspaceId, id: loginId })
    close()
  }
  const message = login?.status === "failed"
    ? login.error === "qr_not_ready" || login.error === "worker_unavailable"
      ? "The background worker did not produce a QR code. Check that the worker is running, then try again."
      : login.error === "channel_duplicated"
        ? "This WhatsApp account is already connected to another workspace."
        : "WhatsApp could not complete the connection. Start a new QR session."
    : login?.status === "expired" ? "This QR code has expired. Generate a new one."
      : login?.status === "cancelled" ? "Connection cancelled."
        : null

  return <Dialog open={open} onOpenChange={handleOpenChange}>
    <DialogContent className="sm:max-w-md">
      <DialogHeader>
        <DialogTitle>Connect WhatsApp Web</DialogTitle>
        <DialogDescription>Open WhatsApp on your phone, go to Linked devices, choose Link a device, then scan this QR code.</DialogDescription>
      </DialogHeader>
      <div className="flex flex-col items-center gap-4">
        <div className="flex size-64 items-center justify-center rounded-md border bg-white p-3">
          {login?.status === "qr" && login.qr
            ? <QRCode value={login.qr} size={224} />
            : <div className="px-5 text-center text-sm text-neutral-600">
                {login?.status === "pending" || start.isPending
                  ? <><Loader2Icon className="mx-auto mb-2 animate-spin" />Preparing secure QR code…</>
                  : login?.status === "connected" ? "Connected"
                    : message ?? "Waiting for QR code…"}
              </div>}
        </div>
        {login?.status === "qr" && <p className="text-muted-foreground text-xs">QR codes expire after a short time. Scan it only with the WhatsApp account you intend to connect.</p>}
        <Alert><AlertDescription className="text-xs">This uses the unofficial WhatsApp Web protocol, not the Meta WhatsApp Cloud API. It may be affected by WhatsApp policy or service changes and carries account restriction risk. Keep the phone and account under your control.</AlertDescription></Alert>
      </div>
      <DialogFooter>
        {(login?.status === "expired" || login?.status === "cancelled" || login?.status === "failed" || start.isError) && <Button variant="secondary" disabled={start.isPending} onClick={begin}><RefreshCwIcon />Try again</Button>}
        <Button variant="outline" onClick={() => handleOpenChange(false)}>{login && !TERMINAL.has(login.status) ? "Cancel" : "Close"}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
}
