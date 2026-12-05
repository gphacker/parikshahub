CREATE SCHEMA "scoring";
--> statement-breakpoint
CREATE TABLE "scoring"."inbox" (
	"consumer" text NOT NULL,
	"event_id" uuid NOT NULL,
	"processed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "inbox_consumer_event_id_pk" PRIMARY KEY("consumer","event_id")
);
--> statement-breakpoint
CREATE TABLE "scoring"."key_item" (
	"version" integer NOT NULL,
	"shift" smallint NOT NULL,
	"q_no" smallint NOT NULL,
	"correct" text[] NOT NULL,
	"dropped" boolean NOT NULL,
	CONSTRAINT "key_item_version_shift_q_no_pk" PRIMARY KEY("version","shift","q_no")
);
--> statement-breakpoint
CREATE TABLE "scoring"."key_set_version" (
	"version" integer PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"reason" text NOT NULL,
	"published_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "scoring"."normalisation_version" (
	"version" serial PRIMARY KEY NOT NULL,
	"key_set_version" integer NOT NULL,
	"stats" jsonb NOT NULL,
	"input_count" integer NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "normalisation_version_key_set_version_unique" UNIQUE("key_set_version")
);
--> statement-breakpoint
CREATE TABLE "scoring"."normalised_mark" (
	"candidate_id" text NOT NULL,
	"normalisation_version" integer NOT NULL,
	"key_set_version" integer NOT NULL,
	"sheet_id" text NOT NULL,
	"normalised" numeric(8, 2) NOT NULL,
	CONSTRAINT "normalised_mark_candidate_id_normalisation_version_pk" PRIMARY KEY("candidate_id","normalisation_version")
);
--> statement-breakpoint
CREATE TABLE "scoring"."outbox" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"event_id" uuid NOT NULL,
	"stream" text NOT NULL,
	"envelope" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"published_at" timestamp with time zone,
	CONSTRAINT "outbox_event_id_unique" UNIQUE("event_id")
);
--> statement-breakpoint
CREATE TABLE "scoring"."recompute_chunk" (
	"run_id" uuid NOT NULL,
	"chunk_index" integer NOT NULL,
	"shift" smallint NOT NULL,
	"first_sheet_id" text NOT NULL,
	"last_sheet_id" text NOT NULL,
	"status" text NOT NULL,
	CONSTRAINT "recompute_chunk_run_id_chunk_index_pk" PRIMARY KEY("run_id","chunk_index")
);
--> statement-breakpoint
CREATE TABLE "scoring"."recompute_run" (
	"run_id" uuid PRIMARY KEY NOT NULL,
	"key_set_version" integer NOT NULL,
	"status" text NOT NULL,
	"reason" text,
	"chunk_count" integer,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "recompute_run_key_set_version_unique" UNIQUE("key_set_version")
);
--> statement-breakpoint
CREATE TABLE "scoring"."score" (
	"sheet_id" text NOT NULL,
	"key_set_version" integer NOT NULL,
	"raw_quarters" integer NOT NULL,
	"correct" smallint NOT NULL,
	"wrong" smallint NOT NULL,
	"blank" smallint NOT NULL,
	"image_key" text NOT NULL,
	"image_sha256" text NOT NULL,
	"scored_at" timestamp with time zone NOT NULL,
	CONSTRAINT "score_key_set_version_sheet_id_pk" PRIMARY KEY("key_set_version","sheet_id")
);
--> statement-breakpoint
CREATE TABLE "scoring"."sheet_proj" (
	"sheet_id" text PRIMARY KEY NOT NULL,
	"candidate_id" text NOT NULL,
	"shift" smallint NOT NULL,
	"responses" text NOT NULL,
	"image_key" text NOT NULL,
	"image_sha256" text NOT NULL,
	CONSTRAINT "sheet_proj_candidate_id_unique" UNIQUE("candidate_id")
);
--> statement-breakpoint
CREATE UNIQUE INDEX "key_set_one_final" ON "scoring"."key_set_version" USING btree ("kind") WHERE kind = 'FINAL';--> statement-breakpoint
CREATE INDEX "outbox_unpublished_idx" ON "scoring"."outbox" USING btree ("id") WHERE published_at IS NULL;