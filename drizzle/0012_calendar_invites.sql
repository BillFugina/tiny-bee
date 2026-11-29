CREATE TABLE "calendar_invite" (
	"meetup_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"sequence" integer NOT NULL,
	"sent_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "calendar_invite_meetup_id_user_id_pk" PRIMARY KEY("meetup_id","user_id")
);
--> statement-breakpoint
ALTER TABLE "meetup" ADD COLUMN "starts_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "meetup" ADD COLUMN "time_zone" text;--> statement-breakpoint
ALTER TABLE "meetup" ADD COLUMN "duration_minutes" integer DEFAULT 120 NOT NULL;--> statement-breakpoint
ALTER TABLE "meetup" ADD COLUMN "calendar_sequence" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "calendar_invite" ADD CONSTRAINT "calendar_invite_member_fk" FOREIGN KEY ("meetup_id","user_id") REFERENCES "public"."meetup_member"("meetup_id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meetup" ADD CONSTRAINT "meetup_time_complete" CHECK (num_nonnulls("meetup"."starts_at", "meetup"."time_zone") in (0, 2));