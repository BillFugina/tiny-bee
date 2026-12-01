CREATE TABLE "member_profile" (
	"user_id" text PRIMARY KEY NOT NULL,
	"start_town_id" integer,
	"start_label" text,
	"start_lat" double precision,
	"start_lng" double precision,
	"max_minutes" integer,
	"exact_lat" double precision,
	"exact_lng" double precision,
	"venue_needs" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "member_profile_start_complete" CHECK (num_nonnulls("member_profile"."start_town_id", "member_profile"."start_label", "member_profile"."start_lat", "member_profile"."start_lng", "member_profile"."max_minutes") in (0, 5)),
	CONSTRAINT "member_profile_exact_complete" CHECK (num_nonnulls("member_profile"."exact_lat", "member_profile"."exact_lng") in (0, 2) and ("member_profile"."exact_lat" is null or "member_profile"."start_lat" is not null))
);
--> statement-breakpoint
ALTER TABLE "member_profile" ADD CONSTRAINT "member_profile_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;