ALTER TABLE "calendar_invite" ADD COLUMN "sent_sequence" integer;--> statement-breakpoint
ALTER TABLE "calendar_invite" ADD COLUMN "claimed_at" timestamp with time zone;--> statement-breakpoint
-- Rows written before claims had a lease were all settled (sent, or refused for good).
UPDATE "calendar_invite" SET "sent_sequence" = "sequence";