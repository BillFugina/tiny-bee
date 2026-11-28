CREATE TABLE "travel_time" (
	"origin" text NOT NULL,
	"destination" text NOT NULL,
	"minutes" double precision,
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "travel_time_origin_destination_pk" PRIMARY KEY("origin","destination")
);
