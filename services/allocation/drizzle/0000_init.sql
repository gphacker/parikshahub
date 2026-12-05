CREATE SCHEMA "allocation";
--> statement-breakpoint
CREATE TABLE "allocation"."active_allocation" (
	"exam_id" text PRIMARY KEY DEFAULT 'EXAM-2026' NOT NULL,
	"run_id" uuid NOT NULL,
	"allocation_version" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "allocation"."applicant_proj" (
	"applicant_id" text PRIMARY KEY NOT NULL,
	"applied_at" timestamp with time zone,
	"prefs" text[],
	"needs_ground_floor" boolean DEFAULT false NOT NULL,
	"needs_scribe" boolean DEFAULT false NOT NULL,
	"registered" boolean DEFAULT false NOT NULL,
	"fee_ok" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE "allocation"."centre_shift" (
	"centre_id" text NOT NULL,
	"shift" smallint NOT NULL,
	"centre_code" text NOT NULL,
	"district_id" text NOT NULL,
	"capacity" integer NOT NULL,
	"ground_floor_capacity" integer NOT NULL,
	"scribe_capacity" integer NOT NULL,
	CONSTRAINT "centre_shift_centre_id_shift_pk" PRIMARY KEY("centre_id","shift"),
	CONSTRAINT "centre_shift_tiers" CHECK (0 <= scribe_capacity AND scribe_capacity <= ground_floor_capacity AND ground_floor_capacity <= capacity)
);
--> statement-breakpoint
CREATE TABLE "allocation"."district_nearest" (
	"district_id" text PRIMARY KEY NOT NULL,
	"nearest" text[] NOT NULL
);
--> statement-breakpoint
CREATE TABLE "allocation"."inbox" (
	"consumer" text NOT NULL,
	"event_id" uuid NOT NULL,
	"processed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "inbox_consumer_event_id_pk" PRIMARY KEY("consumer","event_id")
);
--> statement-breakpoint
CREATE TABLE "allocation"."outbox" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"event_id" uuid NOT NULL,
	"stream" text NOT NULL,
	"envelope" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"published_at" timestamp with time zone,
	CONSTRAINT "outbox_event_id_unique" UNIQUE("event_id")
);
--> statement-breakpoint
CREATE TABLE "allocation"."run" (
	"run_id" uuid PRIMARY KEY NOT NULL,
	"mode" text NOT NULL,
	"status" text NOT NULL,
	"input_hash" text,
	"output_hash" text,
	"applicant_count" integer,
	"reasons" jsonb,
	"allocation_version" integer,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "allocation"."seat" (
	"run_id" uuid NOT NULL,
	"applicant_id" text NOT NULL,
	"centre_id" text NOT NULL,
	"centre_code" text NOT NULL,
	"district_id" text NOT NULL,
	"shift" smallint NOT NULL,
	"seat_no" integer NOT NULL,
	"capacity" integer NOT NULL,
	"ground_floor_capacity" integer NOT NULL,
	"scribe_capacity" integer NOT NULL,
	"needs_ground_floor" boolean NOT NULL,
	"needs_scribe" boolean NOT NULL,
	"via_fallback" boolean NOT NULL,
	CONSTRAINT "seat_one_per_applicant" UNIQUE("run_id","applicant_id"),
	CONSTRAINT "seat_unique_number" UNIQUE("run_id","centre_id","shift","seat_no"),
	CONSTRAINT "seat_within_capacity" CHECK (seat_no BETWEEN 1 AND capacity),
	CONSTRAINT "seat_ground_floor_need" CHECK (NOT needs_ground_floor OR seat_no <= ground_floor_capacity),
	CONSTRAINT "seat_scribe_need" CHECK (NOT needs_scribe OR seat_no <= scribe_capacity)
);
--> statement-breakpoint
CREATE INDEX "outbox_unpublished_idx" ON "allocation"."outbox" USING btree ("id") WHERE published_at IS NULL;