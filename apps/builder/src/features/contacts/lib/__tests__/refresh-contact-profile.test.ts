import { beforeEach, describe, expect, test, vi } from "vitest"

// refreshContactProfile: authorization (findByIdOrFail) gates everything
// else; a missing ContactInbox 404s; otherwise it resolves the channel's
// fetcher factory lazily and forwards whatever
// `contactProfileRefreshService.refresh` decides — including the
// `channelNotCapable` skip, which the service itself now owns.

const mocks = vi.hoisted(() => ({
  findByIdOrFail: vi.fn(),
  findContactInboxByUncached: vi.fn(),
  listContactInboxes: vi.fn(),
  refresh: vi.fn(),
  fetcherFactory: vi.fn(),
}))

vi.mock("@chatbotx.io/business", () => ({
  contactService: { findByIdOrFail: mocks.findByIdOrFail },
  contactInboxService: {
    findByUncached: mocks.findContactInboxByUncached,
    listByContactIdUncached: mocks.listContactInboxes,
  },
  contactProfileRefreshService: { refresh: mocks.refresh },
}))

vi.mock("@chatbotx.io/business/errors", () => ({
  notFoundException: (message: string) => new Error(message),
}))

vi.mock("../profile-fetcher-factories", () => ({
  profileFetcherFactories: {
    messenger: (...args: unknown[]) => mocks.fetcherFactory(...args),
  },
}))

const { refreshContactProfile } = await import("../refresh-contact-profile")

const WORKSPACE_ID = "ws-1"
const CONTACT_ID = "contact-1"
const CONTACT_INBOX_ID = "ci-1"

// A full contact row, as the service returns it (and as `contactResource`
// parses it); the internal columns are set so the tests prove they are dropped.
const contactRow = (overrides: Record<string, unknown> = {}) => ({
  id: CONTACT_ID,
  workspaceId: WORKSPACE_ID,
  createdAt: new Date("2026-01-01T00:00:00Z"),
  updatedAt: new Date("2026-01-02T00:00:00Z"),
  avatar: null,
  phoneNumber: null,
  email: null,
  emailVerified: false,
  emailOptIn: true,
  smsOptIn: false,
  firstName: null,
  lastName: null,
  displayName: null,
  fullName: null,
  gender: "unknown",
  lastReadAt: null,
  ref: null,
  country: null,
  state: null,
  city: null,
  location: null,
  locale: null,
  timezone: null,
  subscribedAt: null,
  broadcastSubscribedAt: null,
  blockedAt: null,
  totalTagged: 0,
  totalNewTagged: 0,
  tagsChangedAt: new Date("2026-01-03T00:00:00Z"),
  phoneNumberClearedAt: new Date("2026-01-04T00:00:00Z"),
  ...overrides,
})

// What a client receives: the row without the internal columns.
const clientView = (row: ReturnType<typeof contactRow>) => {
  const {
    displayName: _displayName,
    tagsChangedAt: _tagsChangedAt,
    phoneNumberClearedAt: _phoneNumberClearedAt,
    ...rest
  } = row
  return rest
}

describe("refreshContactProfile", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test("throws before any inbox/channel work when the contact is out of scope", async () => {
    mocks.findByIdOrFail.mockRejectedValueOnce(new Error("Contact not found"))

    await expect(
      refreshContactProfile({
        workspaceId: WORKSPACE_ID,
        contactId: CONTACT_ID,
        contactInboxId: CONTACT_INBOX_ID,
        canViewEmailAndPhone: true,
      }),
    ).rejects.toThrow("Contact not found")

    expect(mocks.findContactInboxByUncached).not.toHaveBeenCalled()
    expect(mocks.refresh).not.toHaveBeenCalled()
  })

  test("throws when the contact inbox does not exist", async () => {
    mocks.findByIdOrFail.mockResolvedValueOnce({ id: CONTACT_ID })
    mocks.findContactInboxByUncached.mockResolvedValueOnce(undefined)

    await expect(
      refreshContactProfile({
        workspaceId: WORKSPACE_ID,
        contactId: CONTACT_ID,
        contactInboxId: CONTACT_INBOX_ID,
        canViewEmailAndPhone: true,
      }),
    ).rejects.toThrow("Contact inbox not found")

    expect(mocks.refresh).not.toHaveBeenCalled()
  })

  test("forwards the service's channelNotCapable skip for a non-capable channel without ever invoking a fetcher factory", async () => {
    mocks.findByIdOrFail.mockResolvedValueOnce({ id: CONTACT_ID })
    mocks.findContactInboxByUncached.mockResolvedValueOnce({
      id: CONTACT_INBOX_ID,
      contactId: CONTACT_ID,
      channel: "webchat",
      inboxId: "inbox-1",
      sourceId: "source-1",
      language: "en",
    })
    mocks.refresh.mockResolvedValueOnce({
      status: "skipped",
      reason: "channelNotCapable",
    })

    const result = await refreshContactProfile({
      workspaceId: WORKSPACE_ID,
      contactId: CONTACT_ID,
      contactInboxId: CONTACT_INBOX_ID,
      canViewEmailAndPhone: true,
    })

    expect(result).toEqual({ status: "skipped", reason: "channelNotCapable" })
    expect(mocks.fetcherFactory).not.toHaveBeenCalled()
  })

  test("refreshes via the resolved channel fetcher and forwards the service result", async () => {
    mocks.findByIdOrFail.mockResolvedValueOnce({ id: CONTACT_ID })
    mocks.findContactInboxByUncached.mockResolvedValueOnce({
      id: CONTACT_INBOX_ID,
      contactId: CONTACT_ID,
      channel: "messenger",
      inboxId: "inbox-1",
      sourceId: "source-1",
      language: "en",
    })
    const fetchProfile = vi.fn()
    mocks.fetcherFactory.mockReturnValueOnce(fetchProfile)
    const updatedContact = contactRow({ firstName: "Ada" })
    mocks.refresh.mockResolvedValueOnce({
      status: "updated",
      contact: updatedContact,
      language: "vi",
    })

    const result = await refreshContactProfile({
      workspaceId: WORKSPACE_ID,
      contactId: CONTACT_ID,
      contactInboxId: CONTACT_INBOX_ID,
      canViewEmailAndPhone: true,
    })

    expect(mocks.refresh).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: WORKSPACE_ID,
        contactId: CONTACT_ID,
        source: "channelApi",
        accessScope: undefined,
      }),
    )

    // The fetcher factory is only invoked lazily, when the service's
    // `fetchProfile` callback is actually called.
    const call = mocks.refresh.mock.calls[0]?.[0]
    expect(mocks.fetcherFactory).not.toHaveBeenCalled()
    await call.fetchProfile()
    expect(mocks.fetcherFactory).toHaveBeenCalledWith({
      workspaceId: WORKSPACE_ID,
      inboxId: "inbox-1",
      sourceId: "source-1",
    })

    expect(result).toEqual({
      status: "updated",
      contact: clientView(updatedContact),
      language: "vi",
    })
  })

  test("threads accessScope through to the profile refresh service", async () => {
    mocks.findByIdOrFail.mockResolvedValueOnce({ id: CONTACT_ID })
    mocks.findContactInboxByUncached.mockResolvedValueOnce({
      id: CONTACT_INBOX_ID,
      contactId: CONTACT_ID,
      channel: "messenger",
      inboxId: "inbox-1",
      sourceId: "source-1",
      language: "en",
    })
    mocks.fetcherFactory.mockReturnValueOnce(vi.fn())
    mocks.refresh.mockResolvedValueOnce({ status: "unavailable" })
    const accessScope = { restrictToAssignedUserId: "user-1" }

    const result = await refreshContactProfile({
      workspaceId: WORKSPACE_ID,
      contactId: CONTACT_ID,
      contactInboxId: CONTACT_INBOX_ID,
      canViewEmailAndPhone: true,
      accessScope,
    })

    expect(mocks.findByIdOrFail).toHaveBeenCalledWith({
      workspaceId: WORKSPACE_ID,
      id: CONTACT_ID,
      accessScope,
    })
    expect(mocks.refresh).toHaveBeenCalledWith(
      expect.objectContaining({ accessScope }),
    )
    expect(result).toEqual({ status: "unavailable" })
  })

  test("masks email, phone and phone/email-like inbox ids for a member without emailAndPhone", async () => {
    const refreshed = contactRow({
      firstName: "Ada",
      email: "ada@example.com",
      phoneNumber: "+84900000001",
    })
    const run = async (canViewEmailAndPhone: boolean) => {
      mocks.findByIdOrFail.mockResolvedValueOnce({ id: CONTACT_ID })
      mocks.findContactInboxByUncached.mockResolvedValueOnce({
        id: CONTACT_INBOX_ID,
        contactId: CONTACT_ID,
        channel: "messenger",
        inboxId: "inbox-1",
        sourceId: "source-1",
        language: "en",
      })
      mocks.refresh.mockResolvedValueOnce({
        status: "updated",
        contact: refreshed,
      })
      return await refreshContactProfile({
        workspaceId: WORKSPACE_ID,
        contactId: CONTACT_ID,
        contactInboxId: CONTACT_INBOX_ID,
        canViewEmailAndPhone,
      })
    }

    const restricted = await run(false)
    expect(restricted).toMatchObject({
      status: "updated",
      contact: { firstName: "Ada", email: null, phoneNumber: null },
    })
    expect(JSON.stringify(restricted)).not.toContain("84900000001")
    expect(JSON.stringify(restricted)).not.toContain("ada@example.com")

    expect(await run(true)).toEqual({
      status: "updated",
      contact: clientView(refreshed),
      language: undefined,
    })
  })

  test("never returns the stored full-name text of the refreshed contact", async () => {
    mocks.findByIdOrFail.mockResolvedValueOnce({ id: CONTACT_ID })
    mocks.findContactInboxByUncached.mockResolvedValueOnce({
      id: CONTACT_INBOX_ID,
      contactId: CONTACT_ID,
      channel: "messenger",
      inboxId: "inbox-1",
      sourceId: "source-1",
    })
    mocks.refresh.mockResolvedValueOnce({
      status: "updated",
      contact: contactRow({
        fullName: "Anh Tran Tuan",
        displayName: "Anh Tran Tuan",
      }),
    })

    const result = await refreshContactProfile({
      workspaceId: WORKSPACE_ID,
      contactId: CONTACT_ID,
      contactInboxId: CONTACT_INBOX_ID,
      canViewEmailAndPhone: true,
    })

    expect(result).toMatchObject({
      contact: { fullName: "Anh Tran Tuan" },
    })
    expect(JSON.stringify(result)).not.toContain("displayName")
    expect(JSON.stringify(result)).not.toContain("tagsChangedAt")
    expect(JSON.stringify(result)).not.toContain("phoneNumberClearedAt")
  })

  test("forwards the refresh mode, and defaults to the service's automatic one", async () => {
    mocks.findByIdOrFail.mockResolvedValue({ id: CONTACT_ID })
    mocks.findContactInboxByUncached.mockResolvedValue({
      id: CONTACT_INBOX_ID,
      contactId: CONTACT_ID,
      channel: "messenger",
      inboxId: "inbox-1",
      sourceId: "source-1",
    })
    mocks.refresh.mockResolvedValue({ status: "unavailable" })
    const base = {
      workspaceId: WORKSPACE_ID,
      contactId: CONTACT_ID,
      contactInboxId: CONTACT_INBOX_ID,
      canViewEmailAndPhone: true,
    }

    await refreshContactProfile({ ...base, mode: "explicit" })
    await refreshContactProfile(base)

    expect(mocks.refresh.mock.calls[0]?.[0].mode).toBe("explicit")
    expect(mocks.refresh.mock.calls[1]?.[0].mode).toBeUndefined()
  })

  describe("without a contactInboxId", () => {
    const inboxRow = (
      id: string,
      channel: string,
      lastMessageAt: string | null,
      status: "connected" | "disconnected" = "connected",
    ) => ({
      id,
      contactId: CONTACT_ID,
      channel,
      inboxId: `inbox-${id}`,
      sourceId: `source-${id}`,
      language: null,
      lastMessageAt: lastMessageAt ? new Date(lastMessageAt) : null,
      inbox: { name: `Inbox ${id}`, status },
    })

    test("uses the newest on-demand-capable inbox of the contact, in this workspace", async () => {
      mocks.findByIdOrFail.mockResolvedValueOnce({ id: CONTACT_ID })
      mocks.listContactInboxes.mockResolvedValueOnce([
        inboxRow("ci-old", "messenger", "2026-01-01"),
        inboxRow("ci-web", "webchat", "2026-12-01"),
        inboxRow("ci-new", "messenger", "2026-06-01"),
      ])
      mocks.fetcherFactory.mockReturnValueOnce(vi.fn())
      mocks.refresh.mockResolvedValueOnce({ status: "unavailable" })

      await refreshContactProfile({
        workspaceId: WORKSPACE_ID,
        contactId: CONTACT_ID,
        mode: "explicit",
        canViewEmailAndPhone: true,
      })

      expect(mocks.listContactInboxes).toHaveBeenCalledWith({
        workspaceId: WORKSPACE_ID,
        contactId: CONTACT_ID,
      })
      expect(mocks.findContactInboxByUncached).not.toHaveBeenCalled()
      expect(mocks.refresh.mock.calls[0]?.[0].contactInbox.id).toBe("ci-new")
    })

    test("leaves out a disconnected inbox even when it is the newest", async () => {
      mocks.findByIdOrFail.mockResolvedValueOnce({ id: CONTACT_ID })
      mocks.listContactInboxes.mockResolvedValueOnce([
        inboxRow("ci-connected", "messenger", "2026-01-01"),
        inboxRow("ci-lost", "messenger", "2026-12-01", "disconnected"),
      ])
      mocks.fetcherFactory.mockReturnValueOnce(vi.fn())
      mocks.refresh.mockResolvedValueOnce({ status: "unavailable" })

      await refreshContactProfile({
        workspaceId: WORKSPACE_ID,
        contactId: CONTACT_ID,
        mode: "explicit",
        canViewEmailAndPhone: true,
      })

      expect(mocks.refresh.mock.calls[0]?.[0].contactInbox.id).toBe(
        "ci-connected",
      )
    })

    test("skips with channelNotCapable when every capable inbox is disconnected", async () => {
      mocks.findByIdOrFail.mockResolvedValueOnce({ id: CONTACT_ID })
      mocks.listContactInboxes.mockResolvedValueOnce([
        inboxRow("ci-lost", "messenger", "2026-12-01", "disconnected"),
      ])

      const result = await refreshContactProfile({
        workspaceId: WORKSPACE_ID,
        contactId: CONTACT_ID,
        mode: "explicit",
        canViewEmailAndPhone: true,
      })

      expect(result).toEqual({ status: "skipped", reason: "channelNotCapable" })
      expect(mocks.refresh).not.toHaveBeenCalled()
    })

    test("skips with channelNotCapable when no inbox can look the profile up", async () => {
      mocks.findByIdOrFail.mockResolvedValueOnce({ id: CONTACT_ID })
      mocks.listContactInboxes.mockResolvedValueOnce([
        inboxRow("ci-web", "webchat", "2026-12-01"),
      ])

      const result = await refreshContactProfile({
        workspaceId: WORKSPACE_ID,
        contactId: CONTACT_ID,
        mode: "explicit",
        canViewEmailAndPhone: true,
      })

      expect(result).toEqual({ status: "skipped", reason: "channelNotCapable" })
      expect(mocks.refresh).not.toHaveBeenCalled()
    })

    test("an out-of-scope contact fails before any inbox is read", async () => {
      mocks.findByIdOrFail.mockRejectedValueOnce(new Error("Contact not found"))

      await expect(
        refreshContactProfile({
          workspaceId: WORKSPACE_ID,
          contactId: CONTACT_ID,
          canViewEmailAndPhone: true,
        }),
      ).rejects.toThrow("Contact not found")
      expect(mocks.listContactInboxes).not.toHaveBeenCalled()
    })
  })

  test("an inbox id that is not the contact's is a 404 (the lookup is bound to the contact)", async () => {
    mocks.findByIdOrFail.mockResolvedValueOnce({ id: CONTACT_ID })
    mocks.findContactInboxByUncached.mockResolvedValueOnce(undefined)

    await expect(
      refreshContactProfile({
        workspaceId: WORKSPACE_ID,
        contactId: CONTACT_ID,
        contactInboxId: "ci-of-another-workspace",
        canViewEmailAndPhone: true,
      }),
    ).rejects.toThrow("Contact inbox not found")
    expect(mocks.findContactInboxByUncached).toHaveBeenCalledWith({
      where: { id: "ci-of-another-workspace", contactId: CONTACT_ID },
    })
  })
})
