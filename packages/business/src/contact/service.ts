import { macAnalyticsService } from "@chatbotx.io/analytics"
import {
  and,
  type DatabaseClient,
  db,
  eq,
  findOrFail,
  inArray,
  isNull,
  or,
  sql,
} from "@chatbotx.io/database/client"
import {
  type ContactSource,
  channelTypes,
} from "@chatbotx.io/database/partials"
import {
  buildContactWhere,
  type ContactFilterCriteriaInput,
  contactFilterHasPredicate,
} from "@chatbotx.io/database/queries"
import {
  contactInboxRepository,
  contactRepository,
  phoneAutoFillableSql,
  pipelineActivityRepository,
} from "@chatbotx.io/database/repositories"
import { contactInfoCaptureRepository } from "@chatbotx.io/database/repositories/contact-info-capture"
import {
  contactInboxModel,
  contactModel,
  conversationModel,
  inboxModel,
} from "@chatbotx.io/database/schema"
import type {
  ContactInboxModel,
  ContactModel,
  ConversationModel,
} from "@chatbotx.io/database/types"
import { emit } from "@chatbotx.io/event-bus"
import { emitContactCreated } from "@chatbotx.io/events"
import { uploadFileFromUrl } from "@chatbotx.io/filesystem"
import { invalidateCacheByTags, withCache } from "@chatbotx.io/redis"
import { createId } from "@chatbotx.io/utils"
import { resolveIdentityPhoneNumber } from "@chatbotx.io/utils/contact-identifier"
import { enqueueStoredImageOptimizations } from "@chatbotx.io/worker-config"
import { dispatchAuditRecord } from "../audit/dispatcher"
import { BaseService } from "../base.service"
import { contactActivityService } from "../contact-activity/service"
import { contactInboxPostService } from "../contact-inbox-post/service"
import { ChatbotXException, notFoundException } from "../errors"
import { logger } from "../logger"
import { NO_AVATAR_SENTINEL_KEY } from "../media/no-avatar-sentinel"
import { messageCleanupService } from "../message-cleanup/service"
import { quotaEnforcementService } from "../quota-enforcement/service"
import { userQuotaService } from "../user-quota/service"
import { resolveWorkingHoursTimezone } from "../working-hours/timezone"
import { workspaceService } from "../workspace/service"
import { workspaceUsageService } from "../workspace-usage/service"
import {
  type ContactInfoProvenance,
  emitContactInfoChangeEvents,
  phoneClearMarkerPatch,
} from "./contact-info-changes"
import { createContactWithInbox } from "./create-with-inbox"
import { assertMayWriteEmailAndPhone } from "./email-phone-write-guard"
import {
  type InsertImportedContactBatchInput,
  type InsertImportedContactBatchResult,
  insertImportedContactBatch,
} from "./insert-imported-batch"
import {
  type ContactListScope as ContactListScopeType,
  count as countContacts,
  listByCustomFieldValue,
  list as listContacts,
} from "./list"
import {
  nationalPhoneForms,
  normalizePhoneToE164,
  storedPhoneMatchesE164,
} from "./phone"

/**
 * Explicit opt-out of workspace-member scoping for the workspace-token
 * (public API) surface — see `./list`. Re-exported here so callers get it
 * from the same barrel as `contactService`.
 */
export { type ContactTableListRow, UNSCOPED } from "./list"

import { PROFILE_NAME_BLANK_CHARACTERS } from "./profile-refresh/rules"
import { updateFieldsAndCustomFields } from "./update-fields"
import { parseContactIdentifier } from "./utils"
import { writeContactInfo } from "./write-contact-info"

// One DELETE per chunk keeps each statement's lock scope and cascade work
// bounded (mirrors CONTACT_CHUNK_SIZE in tag/service.ts).
const CONTACT_DELETE_CHUNK_SIZE = 50

const digitsOnly = (value: string): string => value.replace(/\D/g, "")
const LEADING_PLUS = /^\+/

// Only a WhatsApp identity rotation adopts a phone (the callers are the
// `phone_number_changed` webhook and the identity sync of a known wa_id).
const PHONE_ADOPTION_CHANNEL = "whatsapp"

/**
 * The phone to write on a rotation, or `undefined` when there is none to fill.
 * A stored phone keeps its style (`+` or bare digits); an EMPTY phone is filled
 * through the shared identity rule (`+<wa_id>`), like every other automatic fill.
 */
const resolveAdoptedPhone = (
  storedPhone: string | null,
  newPhone: string,
): string | undefined => {
  if (!storedPhone) {
    // Only an optional leading `+` is dropped: stripping every non-digit would
    // turn a BSUID ("US.1349…") or any id with digits into a phone number.
    return resolveIdentityPhoneNumber(PHONE_ADOPTION_CHANNEL, {
      sourceId: newPhone.trim().replace(LEADING_PLUS, ""),
    })
  }
  return storedPhone.trim().startsWith("+")
    ? `+${digitsOnly(newPhone)}`
    : newPhone
}

/** A phone as given, digits only and `+digits`: the formats a contact may store it in. */
const phoneVariants = (phoneNumber: string): string[] => {
  const digits = digitsOnly(phoneNumber)
  return digits
    ? [...new Set([phoneNumber, digits, `+${digits}`])]
    : [phoneNumber].filter(Boolean)
}

/**
 * How to find the contacts that own an inbound phone (an SMS sender, always
 * E.164). A direct SMS texts `normalizePhoneToE164(contact.phoneNumber,
 * targetCountry)`, so a contact storing the national form (`4155550123`,
 * `0912 345 678`) owns the sender too. `candidates` are the exact strings to
 * look up (the index serves an `IN`); `accepts` confirms a row: the literal
 * variants as before, or a stored phone that normalizes to the same E.164 in
 * the workspace's country.
 */
const phoneMatcher = (
  phoneNumber: string,
  targetCountry: string | null | undefined,
): { candidates: string[]; accepts: (stored: string | null) => boolean } => {
  const literal = phoneVariants(phoneNumber)
  const e164 = digitsOnly(phoneNumber)
    ? normalizePhoneToE164(phoneNumber, targetCountry)
    : null
  const candidates = [
    ...new Set([
      ...literal,
      ...(e164 ? [e164, ...nationalPhoneForms(e164)] : []),
    ]),
  ]
  return {
    candidates,
    accepts: (stored) =>
      stored !== null &&
      (literal.includes(stored) ||
        (e164 !== null && storedPhoneMatchesE164(stored, e164, targetCountry))),
  }
}

/**
 * Why `smsOptIn` changed. Only `flowStep`, `keyword` and `publicApi` may write
 * `true`; `carrierOptOut` (Twilio 21610 / STOP) may only write `false`.
 */
export type SmsOptInSource =
  | "flowStep"
  | "keyword"
  | "publicApi"
  | "carrierOptOut"

/** WhatsApp Web consent provenance; explicit opt-in and revocation are independent of SMS. */
export type WhatsappWebOptInSource = "manual" | "publicApi" | "flowStep" | "keyword" | "keywordOptOut"

type ContactWriteData = Partial<
  Pick<
    ContactModel,
    | "firstName"
    | "lastName"
    | "email"
    | "phoneNumber"
    | "gender"
    | "country"
    | "city"
    | "blockedAt"
    | "emailOptIn"
    | "emailVerified"
    | "timezone"
    | "locale"
    | "avatar"
    | "location"
  >
>

/** Registers a callback to run once the caller's transaction has committed. */
type AfterCommit = (callback: () => Promise<void>) => void

/**
 * A profile write: everything but the phone and the email. Those two go through
 * `updateWithInfo`, which asks where the value came from.
 */
type ContactProfileWriteData = Omit<
  ContactWriteData,
  "email" | "phoneNumber"
> & {
  email?: never
  phoneNumber?: never
}

const richSystemContactFields = [
  "phone",
  "phone_number",
  "email",
  "full_name",
  "first_name",
  "last_name",
] as const

const NAME_PARTS_RE = /\s+/

export type RichSystemContactField = (typeof richSystemContactFields)[number]

export function isRichSystemContactField(
  fieldName: string,
): fieldName is RichSystemContactField {
  return richSystemContactFields.includes(fieldName as RichSystemContactField)
}

type ContactWithInboxes = ContactModel & { contactInboxes: ContactInboxModel[] }

export type ContactAccessScope = {
  restrictToAssignedUserId?: string
  restrictToTeamIds?: string[]
}

export type ContactListScope = ContactListScopeType

class ContactService extends BaseService {
  createWithInbox = createContactWithInbox
  updateFieldsAndCustomFields = updateFieldsAndCustomFields
  list = listContacts
  count = countContacts
  listByCustomFieldValue = listByCustomFieldValue
  /**
   * Runs on every contact-addressed public request. Safe to cache: every
   * contact write path (update, delete, custom-field writes, tag writes)
   * invalidates `contacts:{id}`, and `withCache` never caches a negative
   * (undefined) result, so a not-yet-existing contact is never stuck
   * unresolvable.
   */
  async resolveIdByIdentifier(input: {
    workspaceId: string
    identifier: string
  }): Promise<string> {
    const { where } = parseContactIdentifier(input.identifier)
    const key = `contacts:${input.workspaceId}:identity:${input.identifier}`

    const id = await withCache(
      key,
      async () => {
        const contact = await contactRepository.findIdByIdentityWhere({
          workspaceId: input.workspaceId,
          ...where,
        })
        return contact?.id
      },
      {
        dynamicTags: (result) => (result ? [`contacts:${result}`] : undefined),
      },
    )

    if (!id) {
      throw notFoundException("Contact not found")
    }
    return id
  }
  async deleteAndRecord(ctx: {
    triggerSource: string
    workspaceId: string
    ids: string[]
    accessScope?: ContactAccessScope
  }): Promise<{ processedContactIds: string[]; skippedContactIds: string[] }> {
    const contacts = await contactService.delete(ctx)

    if (contacts.length > 0) {
      await dispatchAuditRecord({
        workspaceId: ctx.workspaceId,
        action: "delete",
        detail: `deleted contact${contacts.length > 1 ? "s" : ""} (${contacts.map((contact) => `#${contact.id}`).join(", ")})`,
      })
    }

    const occurredAt = new Date()
    for (const contact of contacts) {
      for (const contactInbox of contact.contactInboxes) {
        emit("analytics:dashboard", {
          eventType: "contact:deleted",
          workspaceId: ctx.workspaceId,
          contactId: contact.id,
          occurredAt,
          source: contactInbox.source,
          channel: contactInbox.channel,
          inboxId: contactInbox.inboxId,
          sourceId: contactInbox.sourceId,
          metadata: {
            triggerContext: {
              triggerSource: ctx.triggerSource,
              triggerHandler: "deleteContact",
              triggerType: "contact_deleted",
            },
          },
        })
      }
    }

    const processedSet = new Set(contacts.map((contact) => contact.id))
    return {
      processedContactIds: [...processedSet],
      skippedContactIds: ctx.ids.filter((id) => !processedSet.has(id)),
    }
  }

  async blockAndRecord(ctx: {
    workspaceId: string
    id: string
    accessScope?: ContactAccessScope
  }) {
    const contact = await contactService.block(ctx)

    // One event per inbox, like delete, so a channel/inbox filter attributes the
    // block; a contact without inboxes still records one unattributed event.
    // The block is already committed: a failed lookup must not fail it, only
    // leave the event unattributed.
    const contactInboxes = await contactInboxRepository
      .listAnalyticsAttributionByContact({
        workspaceId: ctx.workspaceId,
        contactId: contact.id,
      })
      .catch((err: unknown) => {
        logger.warn(
          { err, contactId: contact.id },
          "Block analytics attribution lookup failed; event stays unattributed",
        )
        return []
      })
    const occurredAt = contact.blockedAt ?? new Date()
    const attributions =
      contactInboxes.length > 0
        ? contactInboxes
        : [{ inboxId: null, channel: null, source: null, sourceId: null }]

    for (const attribution of attributions) {
      emit("analytics:dashboard", {
        eventType: "contact:blocked",
        workspaceId: ctx.workspaceId,
        contactId: contact.id,
        occurredAt,
        country: contact.country,
        channel: attribution.channel,
        inboxId: attribution.inboxId,
        source: attribution.source,
        sourceId: attribution.sourceId,
        metadata: {
          triggerContext: {
            triggerSource: "api",
            triggerHandler: "blockContactAction",
            triggerType: "contact_blocked",
            origin: "manual",
          },
        },
      })
    }
  }

  async unblockAndRecord(ctx: {
    workspaceId: string
    id: string
    accessScope?: ContactAccessScope
  }) {
    await contactService.unblock(ctx)
  }

  // ─── Legacy generic find (preserved for backward compat) ────────────────
  async findBy(props: {
    tx?: DatabaseClient
    where: Partial<{ id: string }>
  }): Promise<ContactModel | undefined> {
    const { tx = db, where } = props
    const key = `contacts:${JSON.stringify(where)}`

    return await withCache(
      key,
      async () => await tx.query.contactModel.findFirst({ where }),
      {
        dynamicTags: (result) =>
          result ? [`contacts:${result.id}`] : undefined,
      },
    )
  }

  // ─── Reads (cached) ──────────────────────────────────────────────────────
  async findById(props: {
    workspaceId: string
    id: string
    accessScope?: ContactAccessScope
    tx?: DatabaseClient
  }): Promise<ContactModel | undefined> {
    const { workspaceId, id, accessScope, tx = db } = props
    return await tx.query.contactModel.findFirst({
      where: withContactAccessScope({ id, workspaceId }, accessScope),
    })
  }

  async findByIdOrFail(props: {
    workspaceId: string
    id: string
    accessScope?: ContactAccessScope
    tx?: DatabaseClient
  }): Promise<ContactModel> {
    const contact = await this.findById(props)
    if (!contact) {
      throw notFoundException("Contact not found")
    }
    return contact
  }

  /**
   * The public-API "get full contact with relations" read — shared by
   * `get`/`create`/`upsert` in `contacts/api/public/crud.ts` so the
   * "findPublicById or 404" pair isn't repeated at each call site.
   */
  async findPublicContactOrFail(props: { workspaceId: string; id: string }) {
    const contact = await contactRepository.findPublicById(props)
    if (!contact) {
      throw notFoundException("Contact not found")
    }
    return contact
  }

  /**
   * The contact-detail read shared by the private `get-contact.query.ts`
   * adapter: applies `restrictToAssignedUserId` against
   * `conversation.assignedUserId` so that rule lives in one place, alongside
   * `withContactAccessScope`.
   */
  async findDetailOrFail(props: {
    workspaceId: string
    id: string
    accessScope?: ContactAccessScope
  }) {
    const { workspaceId, id, accessScope } = props
    const contact = await contactRepository.findDetailById({ workspaceId, id })

    if (!contact) {
      throw notFoundException("Contact not found")
    }

    if (!isContactWithinAccessScope(accessScope, contact.conversation)) {
      throw notFoundException("Contact not found")
    }

    return contact
  }

  async matchesContactFilter(props: {
    workspaceId: string
    contactId: string
    contactFilter: ContactFilterCriteriaInput
  }): Promise<boolean> {
    const { workspaceId, contactId, contactFilter } = props
    if (
      contactFilter.conditions.length > 0 &&
      !contactFilterHasPredicate(contactFilter, workspaceId)
    ) {
      return false
    }

    const where = buildContactWhere({
      workspaceId,
      contactFilter: await this.withWorkingHoursTimezone(
        workspaceId,
        contactFilter,
      ),
    })
    const match = await db.query.contactModel.findFirst({
      columns: { id: true },
      where: { ...where, id: contactId },
    })

    return Boolean(match)
  }

  /**
   * `isWithinWorkingHours` reads `now()` in the workspace timezone; resolve it
   * here (cached workspace row, same rule as routing) instead of looking the
   * zone up in SQL. Only paid when the filter actually uses the field.
   */
  private async withWorkingHoursTimezone(
    workspaceId: string,
    contactFilter: ContactFilterCriteriaInput,
  ): Promise<ContactFilterCriteriaInput> {
    const usesWorkingHours = contactFilter.conditions.some(
      (condition) =>
        (condition as { field?: string }).field === "isWithinWorkingHours",
    )
    if (!usesWorkingHours) {
      return contactFilter
    }
    const workspace = await workspaceService.find({
      where: { id: workspaceId },
    })
    return {
      ...contactFilter,
      workingHoursTimezone: resolveWorkingHoursTimezone(
        workspace ?? { id: workspaceId },
      ),
    }
  }

  // ─── Reads (NO cache — write-path only) ─────────────────────────────────
  async findManyByIds(props: {
    workspaceId: string
    ids: string[]
    accessScope?: ContactAccessScope
    tx?: DatabaseClient
  }): Promise<{ id: string }[]> {
    const { workspaceId, ids, accessScope, tx = db } = props
    return await tx.query.contactModel.findMany({
      where: withContactAccessScope(
        { workspaceId, id: { in: ids } },
        accessScope,
      ),
      columns: { id: true },
    })
  }

  async findByPhone(props: {
    workspaceId: string
    phoneNumber: string
  }): Promise<ContactModel | undefined> {
    return await db.query.contactModel.findFirst({
      where: { workspaceId: props.workspaceId, phoneNumber: props.phoneNumber },
    })
  }

  /**
   * The contact whose phone is `phoneNumber` in any stored format, preferring
   * the format as given, then digits only, then `+digits`. One query.
   */
  async findByPhoneVariants(props: {
    workspaceId: string
    phoneNumber: string
  }): Promise<ContactModel | undefined> {
    const workspace = await workspaceService.find({
      where: { id: props.workspaceId },
    })
    const { candidates, accepts } = phoneMatcher(
      props.phoneNumber,
      workspace?.targetCountry,
    )
    if (candidates.length === 0) {
      return
    }
    const rows = (
      await db.query.contactModel.findMany({
        where: {
          workspaceId: props.workspaceId,
          phoneNumber: { in: candidates },
        },
      })
    ).filter((row) => accepts(row.phoneNumber))
    // The closest format wins: as given, then digits, `+digits`, then E.164
    // and the national forms.
    for (const candidate of candidates) {
      const match = rows.find((row) => row.phoneNumber === candidate)
      if (match) {
        return match
      }
    }
    return
  }

  // ─── Writes ──────────────────────────────────────────────────────────────
  async insert(props: {
    workspaceId: string
    data: Omit<
      ContactWriteData,
      | "blockedAt"
      | "emailOptIn"
      | "smsOptIn"
    > & Record<string, unknown>
    tx?: DatabaseClient
  }): Promise<ContactModel> {
    const { workspaceId, data, tx = db } = props
    // Channel consent is only writable through its dedicated consent service.
    // Strip it even when it arrives through the untyped Record input.
    const {
      smsOptIn: _smsOptIn,
      whatsappWebOptIn: _whatsappWebOptIn,
      whatsappWebOptInAt: _whatsappWebOptInAt,
      whatsappWebOptInSource: _whatsappWebOptInSource,
      ...safeData
    } = data
    const [contact] = await tx
      .insert(contactModel)
      .values({ id: createId(), workspaceId, ...safeData })
      .returning()
    await this.invalidate({ workspaceId })
    return contact
  }

  async update(
    ctx: { workspaceId: string; id: string; accessScope?: ContactAccessScope },
    data: ContactProfileWriteData,
    tx: DatabaseClient = db,
  ): Promise<ContactModel> {
    return await this.writeContact(ctx, data, null, tx)
  }

  /**
   * `update` for a write that may set the phone or the email. `provenance` says
   * where the value came from; a value a customer gave or a member entered is a
   * `contactInfoProvided` occurrence, stored in the same transaction as the write.
   */
  async updateWithInfo(
    ctx: { workspaceId: string; id: string; accessScope?: ContactAccessScope },
    data: ContactWriteData,
    provenance: ContactInfoProvenance,
    tx: DatabaseClient = db,
    afterCommit?: AfterCommit,
  ): Promise<ContactModel> {
    return await this.writeContact(ctx, data, provenance, tx, afterCommit)
  }

  private async writeContact(
    ctx: { workspaceId: string; id: string; accessScope?: ContactAccessScope },
    data: ContactWriteData,
    provenance: ContactInfoProvenance | null,
    tx: DatabaseClient,
    afterCommit?: AfterCommit,
  ): Promise<ContactModel> {
    const ownsTransaction = tx === db
    const existing = await this.findByIdOrFail({
      workspaceId: ctx.workspaceId,
      id: ctx.id,
      accessScope: ctx.accessScope,
      tx,
    })
    const updated = await writeContactInfo({
      workspaceId: ctx.workspaceId,
      contactId: ctx.id,
      before: existing,
      provenance,
      tx,
      afterCommit,
      intended: {
        phoneNumber: data.phoneNumber ?? existing.phoneNumber,
        email: data.email ?? existing.email,
      },
      write: async (client) => {
        const [row] = await client
          .update(contactModel)
          .set({
            ...data,
            ...phoneClearMarkerPatch(data.phoneNumber, provenance),
          })
          .where(eq(contactModel.id, ctx.id))
          .returning()
        return row
      },
    })
    if (!updated) {
      throw notFoundException("Contact not found")
    }
    await this.invalidate({ workspaceId: ctx.workspaceId, ids: [ctx.id] })
    if (data.avatar && data.avatar !== existing.avatar) {
      await scheduleAvatarOptimization({
        workspaceId: ctx.workspaceId,
        contactId: ctx.id,
        avatar: data.avatar,
      })
    }
    if (ownsTransaction) {
      await emitContactInfoChangeEvents(
        ctx.workspaceId,
        ctx.id,
        existing,
        updated,
      )
    }
    return updated
  }

  /**
   * Conditional write closing the TOCTOU race a plain read-then-`update`
   * leaves open: checking `hasEmptyProfileName` and then calling `update`
   * has a window between the two where a concurrent write (an operator
   * edit, or another refresh attempt) can fill the name and get silently
   * overwritten. This folds the "both firstName and lastName are still
   * empty" predicate into the UPDATE's own WHERE clause — matching
   * `hasEmptyProfileName`'s semantics exactly (NULL or whitespace-only
   * counts as empty) — so the write only lands if the row still qualifies
   * at the instant of the write. Returns `undefined` when zero rows matched
   * (the name was filled concurrently) instead of throwing, so callers can
   * distinguish "raced, skip" from "wrote".
   *
   * `accessScope` authorization is handled the same way `update()` handles
   * it: via the `findByIdOrFail` read below, which throws if the contact is
   * outside the caller's scope. Unlike the name predicate, accessScope has
   * no race to close here, so it is not folded into the WHERE.
   */
  async updateIfProfileNameEmpty(
    ctx: { workspaceId: string; id: string; accessScope?: ContactAccessScope },
    data: ContactProfileWriteData,
    tx: DatabaseClient = db,
  ): Promise<ContactModel | undefined> {
    const ownsTransaction = tx === db
    const existing = await this.findByIdOrFail({
      workspaceId: ctx.workspaceId,
      id: ctx.id,
      accessScope: ctx.accessScope,
      tx,
    })

    const [updated] = await tx
      .update(contactModel)
      .set(data)
      .where(
        and(
          eq(contactModel.id, ctx.id),
          eq(contactModel.workspaceId, ctx.workspaceId),
          sql`btrim(coalesce(${contactModel.firstName}, ''), ${PROFILE_NAME_BLANK_CHARACTERS}) = ''`,
          sql`btrim(coalesce(${contactModel.lastName}, ''), ${PROFILE_NAME_BLANK_CHARACTERS}) = ''`,
        ),
      )
      .returning()

    if (!updated) {
      return
    }

    await this.invalidate({ workspaceId: ctx.workspaceId, ids: [ctx.id] })
    if (data.avatar && data.avatar !== existing.avatar) {
      await scheduleAvatarOptimization({
        workspaceId: ctx.workspaceId,
        contactId: ctx.id,
        avatar: data.avatar,
      })
    }
    if (ownsTransaction) {
      await emitContactInfoChangeEvents(
        ctx.workspaceId,
        ctx.id,
        existing,
        updated,
      )
    }
    return updated
  }

  /**
   * Writes the details only while gender, locale and timezone are all still
   * NULL, decided inside the UPDATE so a concurrent operator edit wins.
   * `undefined` when one of them was known by then.
   */
  async fillEmptyProfileDetails(
    ctx: { workspaceId: string; id: string; accessScope?: ContactAccessScope },
    details: Partial<Pick<ContactModel, "gender" | "locale" | "timezone">>,
  ): Promise<ContactModel | undefined> {
    await this.findByIdOrFail(ctx)
    const [updated] = await db
      .update(contactModel)
      .set(details)
      .where(
        and(
          eq(contactModel.id, ctx.id),
          eq(contactModel.workspaceId, ctx.workspaceId),
          isNull(contactModel.gender),
          isNull(contactModel.locale),
          isNull(contactModel.timezone),
        ),
      )
      .returning()
    if (updated) {
      await this.invalidate({ workspaceId: ctx.workspaceId, ids: [ctx.id] })
    }
    return updated
  }

  /**
   * Adopt a channel-reported phone transition without overwriting a concurrent
   * operator or message update. Eligibility uses digit equality, while the
   * write guards the exact stored value observed by this method.
   */
  async adoptPhoneNumberIfSafe(props: {
    workspaceId: string
    id: string
    previousPhone?: string
    newPhone: string
  }): Promise<ContactModel | undefined> {
    const adoption = await this.adoptPhoneNumberIfSafeInTransaction(props, db)
    if (!adoption || "suppressed" in adoption) {
      return
    }
    await this.finalizePhoneNumberAdoption({
      workspaceId: props.workspaceId,
      id: props.id,
      ...adoption,
    })
    return adoption.updated
  }

  async adoptPhoneNumberIfSafeInTransaction(
    props: {
      workspaceId: string
      id: string
      previousPhone?: string
      newPhone: string
    },
    tx: DatabaseClient,
  ): Promise<
    | { existing: ContactModel; updated: ContactModel }
    // The empty profile phone was cleared on purpose: the identity change is
    // fine, only the profile phone stays unwritten.
    | { suppressed: true }
    | undefined
  > {
    const existing = await this.findByIdOrFail({
      workspaceId: props.workspaceId,
      id: props.id,
      tx,
    })
    const storedPhone = existing.phoneNumber
    // An empty phone is filled only by the shared rule (`phoneAutoFillableSql`):
    // `''` is an older member clear, and the marker a recorded one.
    if (!storedPhone && (storedPhone === "" || existing.phoneNumberClearedAt)) {
      return { suppressed: true }
    }
    const canAdopt =
      !storedPhone ||
      (props.previousPhone !== undefined &&
        digitsOnly(storedPhone) === digitsOnly(props.previousPhone))
    if (!canAdopt) {
      return
    }

    const phoneNumber = resolveAdoptedPhone(storedPhone, props.newPhone)
    if (!phoneNumber) {
      // The new identity is not a phone: the identity change stands, the empty
      // profile phone stays unwritten.
      return { suppressed: true }
    }
    const exactStoredPhoneGuard =
      storedPhone === null
        ? isNull(contactModel.phoneNumber)
        : eq(contactModel.phoneNumber, storedPhone)
    const [updated] = await tx
      .update(contactModel)
      .set({ phoneNumber })
      .where(
        and(
          eq(contactModel.id, props.id),
          eq(contactModel.workspaceId, props.workspaceId),
          exactStoredPhoneGuard,
          // Filling an empty phone never overrides a clear made on purpose,
          // nor refills a phone the contact once had (a capture row).
          storedPhone ? undefined : phoneAutoFillableSql("Contact"),
        ),
      )
      .returning()

    if (!updated) {
      if (!storedPhone) {
        // Zero rows because a clear landed after the read above?
        const current = await this.findByIdOrFail({
          workspaceId: props.workspaceId,
          id: props.id,
          tx,
        })
        if (!current.phoneNumber) {
          return { suppressed: true }
        }
      }
      return
    }

    return { existing, updated }
  }

  /**
   * Fills a phone the contact never had (NULL, no clear marker, no phone
   * capture: `phoneAutoFillableSql`, the rule the identity-phone backfill
   * shares; `''` is an older member clear and stays) with one guarded UPDATE and
   * no read: `existing` is the
   * row the caller already holds. A phone written in between (a member's edit,
   * a message) makes the guard miss, so it always wins. The phone is the
   * channel's own identity, not something the customer provided or changed, so
   * this only invalidates the cache and emits nothing (no `contactInfoUpdated`: a
   * Trigger on it with `sendMetaCapiEvent` is the Lead rule's duplicate), as creating a contact with a phone
   * emits only `contactCreated`.
   */
  async fillEmptyPhoneNumber(props: {
    workspaceId: string
    existing: Pick<ContactModel, "id">
    phoneNumber: string
  }): Promise<ContactModel | undefined> {
    const updated = await contactRepository.fillEmptyPhone({
      workspaceId: props.workspaceId,
      id: props.existing.id,
      phoneNumber: props.phoneNumber,
    })
    if (!updated) {
      return
    }
    await this.invalidate({
      workspaceId: props.workspaceId,
      ids: [props.existing.id],
    })
    return updated
  }

  async finalizePhoneNumberAdoption(props: {
    workspaceId: string
    id: string
    existing: ContactModel
    updated: ContactModel
  }): Promise<void> {
    await this.invalidate({ workspaceId: props.workspaceId, ids: [props.id] })
    // Filling an empty phone is the channel's own identity, as in
    // `fillEmptyPhoneNumber`: no `contactInfoUpdated` (it fires fake Meta Lead
    // triggers). Only a change from one phone to another is a real update.
    if (!props.existing.phoneNumber) {
      return
    }
    await emitContactInfoChangeEvents(
      props.workspaceId,
      props.id,
      props.existing,
      props.updated,
    )
  }

  /**
   * Conditional write for the flow-step broadcast subscribe/unsubscribe
   * handlers. Subscribing keeps the `isNull(broadcastSubscribedAt)` idempotency
   * guard folded into the WHERE (matches the pre-migration worker behavior);
   * unsubscribing has no such guard since it is always safe to re-clear.
   */
  async setBroadcastSubscription(ctx: {
    workspaceId: string
    id: string
    subscribed: boolean
  }): Promise<ContactModel | undefined> {
    const [updated] = await db
      .update(contactModel)
      .set({ broadcastSubscribedAt: ctx.subscribed ? new Date() : null })
      .where(
        and(
          eq(contactModel.id, ctx.id),
          eq(contactModel.workspaceId, ctx.workspaceId),
          ctx.subscribed
            ? isNull(contactModel.broadcastSubscribedAt)
            : undefined,
        ),
      )
      .returning()

    if (!updated) {
      return
    }

    await this.invalidate({ workspaceId: ctx.workspaceId, ids: [ctx.id] })
    return updated
  }

  async block(ctx: {
    workspaceId: string
    id: string
    accessScope?: ContactAccessScope
  }): Promise<ContactModel> {
    return await this.update(ctx, { blockedAt: new Date() })
  }

  async unblock(ctx: {
    workspaceId: string
    id: string
    accessScope?: ContactAccessScope
  }): Promise<ContactModel> {
    return await this.update(ctx, { blockedAt: null })
  }

  async setRichSystemFieldByKey(input: {
    workspaceId: string
    contactId: string
    fieldName: RichSystemContactField
    value: string
    /** Where the value came from, when the field is the phone or the email. */
    provenance: ContactInfoProvenance
    /**
     * The caller means a blank phone as a deliberate erase (an agent set it to
     * empty): it takes the unset path, so it is recorded as a clear and the
     * identity fill never refills it. Without it a blank value is written as
     * given, like an imported blank.
     */
    blankPhoneClears?: boolean
    tx?: DatabaseClient
    /** Runs the callback after `tx` commits (see `updateWithInfo`). */
    afterCommit?: AfterCommit
  }): Promise<ContactModel> {
    const {
      workspaceId,
      contactId,
      fieldName,
      value,
      provenance,
      tx = db,
      afterCommit,
    } = input
    if (
      input.blankPhoneClears &&
      (fieldName === "phone" || fieldName === "phone_number") &&
      !value.trim()
    ) {
      return await this.unsetRichSystemFieldByKey({
        workspaceId,
        contactId,
        fieldName,
        tx,
      })
    }
    return await this.updateWithInfo(
      { workspaceId, id: contactId },
      richSystemFieldToContactData(fieldName, value),
      provenance,
      tx,
      afterCommit,
    )
  }

  /**
   * Writes several rich system fields in ONE update. Fields are applied in key
   * order and later ones win where they overlap (`full_name` after `first_name`
   * sets both name columns), exactly as sequential `setRichSystemFieldByKey`
   * calls would — but without a read-modify-write and event round trip each.
   */
  async applyRichSystemFields(input: {
    workspaceId: string
    contactId: string
    fields: Partial<Record<RichSystemContactField, string>>
    /** Where the values came from, when they include the phone or the email. */
    provenance: ContactInfoProvenance
    tx?: DatabaseClient
  }): Promise<ContactModel | null> {
    const { workspaceId, contactId, fields, provenance, tx = db } = input
    const data = mergeRichSystemFields(fields)
    if (Object.keys(data).length === 0) {
      return null
    }
    return await this.updateWithInfo(
      { workspaceId, id: contactId },
      data,
      provenance,
      tx,
    )
  }

  async unsetRichSystemFieldByKey(input: {
    workspaceId: string
    contactId: string
    fieldName: RichSystemContactField
    tx?: DatabaseClient
  }): Promise<ContactModel> {
    const { workspaceId, contactId, fieldName, tx = db } = input
    return await this.updateWithInfo(
      { workspaceId, id: contactId },
      richSystemFieldToContactData(fieldName, null),
      "erased",
      tx,
    )
  }

  async unblockIfBlocked(
    ctx: { workspaceId: string; id: string },
    contact?: ContactModel | null,
  ): Promise<ContactModel | null> {
    const current = contact ?? (await this.findById(ctx))
    if (!current?.blockedAt) {
      return null
    }
    return await this.unblock(ctx)
  }

  async delete(props: {
    workspaceId: string
    ids: string[]
    accessScope?: ContactAccessScope
  }): Promise<ContactWithInboxes[]> {
    const { workspaceId, ids, accessScope } = props
    const contacts = await db.query.contactModel.findMany({
      where: withContactAccessScope(
        { workspaceId, id: { in: ids } },
        accessScope,
      ),
      with: { contactInboxes: true },
    })

    if (contacts.length === 0) {
      return []
    }

    // Fetched directly (not via the `conversation` "one" relation) because a
    // contact can own multiple Conversation rows.
    const conversations = await db
      .select({
        id: conversationModel.id,
        contactId: conversationModel.contactId,
      })
      .from(conversationModel)
      .where(
        inArray(
          conversationModel.contactId,
          contacts.map((c) => c.id),
        ),
      )
    const conversationIdsByContact = new Map<string, string[]>()
    for (const conversation of conversations) {
      const list = conversationIdsByContact.get(conversation.contactId) ?? []
      list.push(conversation.id)
      conversationIdsByContact.set(conversation.contactId, list)
    }

    // Message/Attachment no longer cascade from Contact (compressed TimescaleDB
    // hypertables), so each chunk atomically records tombstones in
    // MessageCleanup before deleting the contacts. Chunks are deliberately NOT
    // wrapped in one outer transaction: each chunk stays bounded, and a
    // mid-batch failure leaves every committed chunk with its tombstones.
    for (let i = 0; i < contacts.length; i += CONTACT_DELETE_CHUNK_SIZE) {
      const chunk = contacts.slice(i, i + CONTACT_DELETE_CHUNK_SIZE)
      const entries = chunk.flatMap((contact) =>
        contact.contactInboxes.map((contactInbox) => ({
          contactId: contact.id,
          contactInboxId: contactInbox.id,
          inboxId: contactInbox.inboxId,
          sourceId: contactInbox.sourceId,
          conversationIds: conversationIdsByContact.get(contact.id) ?? [],
        })),
      )

      await db.transaction(async (tx) => {
        const contactIds = chunk.map((contact) => contact.id)
        await contactInboxPostService.deleteForContacts({
          contactIds,
          tx,
          workspaceId,
        })
        await contactActivityService.deleteForContacts({
          contactIds,
          tx,
          workspaceId,
        })
        // The contacts are already locked FOR UPDATE and the workspace fence is
        // held (taken by the activity delete above), so no lock is re-taken.
        await contactInfoCaptureRepository.deleteByContactIds(
          { contactIds, workspaceId },
          tx,
        )
        await messageCleanupService.record({ workspaceId, entries, tx })
        await tx
          .delete(contactModel)
          .where(inArray(contactModel.id, contactIds))
        // Pipeline history outlives the contact (it has no FK) for analytics;
        // only the item titles that may name the contact are cleared. After
        // the delete: its item cascade waited for any writer holding an item
        // lock, so history that writer added is cleared too.
        await pipelineActivityRepository.scrubContactTitles(
          { workspaceId, contactIds: chunk.map((contact) => contact.id) },
          tx,
        )
      })
    }

    await this.invalidate({
      workspaceId,
      ids: contacts.map((c) => c.id),
    })

    await this.releaseQuotaForDeletedContacts({ workspaceId, contacts })

    return contacts
  }

  /**
   * Best-effort quota release for contacts just deleted. `contacts` is
   * released for every deleted contact; `mac` is released only for a contact
   * that has a `ContactActiveMonthly` row for the CURRENT billing period —
   * releasing `mac` for a contact that was never MAC-active this period would
   * over-release the pool. Never blocks/rolls back the delete: the nightly
   * reconcile self-heals if this fails.
   */
  private async releaseQuotaForDeletedContacts(props: {
    workspaceId: string
    contacts: ContactWithInboxes[]
  }): Promise<void> {
    const { workspaceId, contacts } = props
    try {
      const workspace = await workspaceService.find({
        where: { id: workspaceId },
      })
      if (!workspace) {
        return
      }

      const quota = await userQuotaService.getForUser(workspace.ownerId)
      const periodStart = quota?.periodStart ?? null

      let macActiveContactCount = 0
      if (periodStart) {
        const contactInboxIds = contacts.flatMap((contact) =>
          contact.contactInboxes.map((contactInbox) => contactInbox.id),
        )
        const activeContactInboxIds =
          await macAnalyticsService.getActiveContactInboxIds({
            workspaceId,
            periodStart,
            contactInboxIds,
          })
        macActiveContactCount = contacts.filter((contact) =>
          contact.contactInboxes.some((contactInbox) =>
            activeContactInboxIds.has(contactInbox.id),
          ),
        ).length
      }

      await quotaEnforcementService.releaseBy({
        userId: workspace.ownerId,
        metric: "contacts",
        count: contacts.length,
      })
      // Display-only breakdown, mirroring the `contacts`/`mac` release above.
      // Never let a failure here affect the authoritative counters.
      await workspaceUsageService
        .decrement(workspaceId, "contacts", contacts.length)
    
... (output truncated, full output saved to: /mnt/files/.composio/output/bash_move_stdout.txt)
Run 'cat /mnt/files/.composio/output/bash_move_stdout.txt' to view the full output, or use 'head -n 100 /mnt/files/.composio/output/bash_move_stdout.txt' / 'tail -n 100 /mnt/files/.composio/output/bash_move_stdout.txt' to view parts of it.