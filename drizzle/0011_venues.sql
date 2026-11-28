CREATE TYPE "public"."shortlist_kind" AS ENUM('town', 'venue');--> statement-breakpoint
ALTER TABLE "shortlist_item" DROP CONSTRAINT "shortlist_item_meetup_town_uq";--> statement-breakpoint
ALTER TABLE "meetup" ADD COLUMN "shortlist_kind" "shortlist_kind";--> statement-breakpoint
ALTER TABLE "meetup_member" ADD COLUMN "venue_needs" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "shortlist_item" ADD COLUMN "kind" "shortlist_kind" DEFAULT 'town' NOT NULL;--> statement-breakpoint
ALTER TABLE "shortlist_item" ADD COLUMN "venue_name" text;--> statement-breakpoint
ALTER TABLE "shortlist_item" ADD COLUMN "venue_town" text;--> statement-breakpoint
ALTER TABLE "shortlist_item" ADD COLUMN "venue_address" text;--> statement-breakpoint
ALTER TABLE "shortlist_item" ADD COLUMN "venue_category" text;--> statement-breakpoint
ALTER TABLE "shortlist_item" ADD COLUMN "venue_place_id" text;--> statement-breakpoint
ALTER TABLE "shortlist_item" ADD COLUMN "venue_facts" jsonb;--> statement-breakpoint
CREATE UNIQUE INDEX "shortlist_item_meetup_town_uq" ON "shortlist_item" USING btree ("meetup_id","town_id") WHERE "shortlist_item"."kind" = 'town';--> statement-breakpoint
CREATE UNIQUE INDEX "shortlist_item_meetup_place_uq" ON "shortlist_item" USING btree ("meetup_id","venue_place_id") WHERE "shortlist_item"."venue_place_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "shortlist_item_meetup_venue_name_uq" ON "shortlist_item" USING btree ("meetup_id","town_id",lower("venue_name")) WHERE "shortlist_item"."kind" = 'venue';--> statement-breakpoint
ALTER TABLE "shortlist_item" ADD CONSTRAINT "shortlist_item_venue_named" CHECK ("shortlist_item"."kind" = 'town' or ("shortlist_item"."venue_name" is not null and "shortlist_item"."venue_town" is not null));--> statement-breakpoint
-- Shortlists made before venues hold towns.
UPDATE "meetup" SET "shortlist_kind" = 'town' WHERE "shortlist_count" > 0;
