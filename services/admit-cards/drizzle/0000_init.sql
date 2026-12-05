CREATE SCHEMA "admitcards";
--> statement-breakpoint
CREATE TABLE "admitcards"."admit_card" (
	"card_id" uuid PRIMARY KEY NOT NULL,
	"applicant_id" text NOT NULL,
	"allocation_version" integer NOT NULL,
	"photo_version" integer NOT NULL,
	"status" text NOT NULL,
	"object_key" text,
	"generated_at" timestamp with time zone,
	CONSTRAINT "admit_card_one_per_version" UNIQUE("applicant_id","allocation_version","photo_version")
);
--> statement-breakpoint
CREATE TABLE "admitcards"."applicant_proj" (
	"applicant_id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"dob" text NOT NULL,
	"photo_key" text NOT NULL,
	"photo_version" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "admitcards"."generation_run" (
	"allocation_version" integer PRIMARY KEY NOT NULL,
	"expected" integer NOT NULL,
	"output_hash" text NOT NULL,
	"status" text NOT NULL,
	"issued_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "admitcards"."inbox" (
	"consumer" text NOT NULL,
	"event_id" uuid NOT NULL,
	"processed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "inbox_consumer_event_id_pk" PRIMARY KEY("consumer","event_id")
);
--> statement-breakpoint
CREATE TABLE "admitcards"."outbox" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"event_id" uuid NOT NULL,
	"stream" text NOT NULL,
	"envelope" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"published_at" timestamp with time zone,
	CONSTRAINT "outbox_event_id_unique" UNIQUE("event_id")
);
--> statement-breakpoint
CREATE TABLE "admitcards"."seat_chunk" (
	"allocation_version" integer NOT NULL,
	"chunk_index" integer NOT NULL,
	"chunk_count" integer NOT NULL,
	"chunk_hash" text NOT NULL,
	CONSTRAINT "seat_chunk_allocation_version_chunk_index_pk" PRIMARY KEY("allocation_version","chunk_index")
);
--> statement-breakpoint
CREATE TABLE "admitcards"."seat_proj" (
	"allocation_version" integer NOT NULL,
	"applicant_id" text NOT NULL,
	"centre_id" text NOT NULL,
	"centre_code" text NOT NULL,
	"district_id" text NOT NULL,
	"shift" smallint NOT NULL,
	"seat_no" integer NOT NULL,
	CONSTRAINT "seat_proj_allocation_version_applicant_id_pk" PRIMARY KEY("allocation_version","applicant_id")
);
--> statement-breakpoint
CREATE INDEX "admit_card_version_status" ON "admitcards"."admit_card" USING btree ("allocation_version","status");--> statement-breakpoint
CREATE INDEX "outbox_unpublished_idx" ON "admitcards"."outbox" USING btree ("id") WHERE published_at IS NULL;