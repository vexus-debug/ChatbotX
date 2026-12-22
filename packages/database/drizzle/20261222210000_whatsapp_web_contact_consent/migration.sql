ALTER TABLE "Contact"
  ADD COLUMN "whatsappWebOptIn" boolean NOT NULL DEFAULT false,
  ADD COLUMN "whatsappWebOptInAt" timestamp,
  ADD COLUMN "whatsappWebOptInSource" text;

-- Consent starts false for every existing contact. SMS and Meta WhatsApp
-- preferences are not copied into this independent WhatsApp Web permission.
