import { describe, expect, test } from "vitest"
import {
  createFacebookMarketingMessageAudienceImportIntake,
  FACEBOOK_MARKETING_MESSAGE_AUDIENCE_IMPORT_POLICY,
} from "../src/facebook-marketing-message-audience/staging"

describe("Facebook Marketing Messages audience import staging", () => {
  const intake = createFacebookMarketingMessageAudienceImportIntake()

  test("is workspace-scoped and keeps the existing 20 MiB limit", () => {
    expect(intake.ownerScope).toBe("workspace")
    expect(intake.maxBytes).toBe(20 * 1024 * 1024)
    expect(intake.policy).toEqual(FACEBOOK_MARKETING_MESSAGE_AUDIENCE_IMPORT_POLICY)
  })

  test.each([
    ["contacts.csv", "text/csv"],
    ["contacts.txt", "text/plain"],
    ["contacts.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
  ])("accepts supported file %s", (fileName, mimeType) => {
    const result = intake.validate({ fileName, sizeBytes: 10, mimeType })
    expect(result.destinationName).toMatch(/^[a-zA-Z0-9_-]+\.(csv|txt|xlsx)$/)
    expect(result.mimeType).toBe(mimeType)
  })

  test("rejects unsupported extensions and mismatched MIME types", () => {
    expect(() => intake.validate({
      fileName: "contacts.pdf",
      sizeBytes: 10,
      mimeType: "application/pdf",
    })).toThrow()
    expect(() => intake.validate({
      fileName: "contacts.csv",
      sizeBytes: 10,
      mimeType: "application/pdf",
    })).toThrow()
  })

  test("worker delivery fails closed and never retries customer rows", async () => {
    const destination = (await import("../src/facebook-marketing-message-audience/staging"))
      .createFacebookMarketingMessageAudienceImportDestination()
    expect(destination.classifyFailure(new Error("unknown"))).toBe("maybeApplied")
    await expect(destination.deliver({
      target: { workspaceId: "1" },
      file: {} as never,
      content: Buffer.from(""),
    })).rejects.toThrow("guarded finalize operation")
    await expect(destination.findDeliveredIds({ workspaceId: "1" }, "x")).resolves.toEqual([])
  })
})
