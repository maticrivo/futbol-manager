CREATE TYPE "public"."guest_candidate_status" AS ENUM('pending', 'approved', 'rejected', 'withdrawn');--> statement-breakpoint
CREATE TABLE "guest_candidates" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "guest_candidates_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"match_id" integer NOT NULL,
	"proposer_member_id" text NOT NULL,
	"guest_name" varchar(120) NOT NULL,
	"status" "guest_candidate_status" DEFAULT 'pending' NOT NULL,
	"entry_id" integer,
	"decided_by" text,
	"decided_at" timestamp (3) with time zone,
	"created_at" timestamp (3) with time zone NOT NULL,
	"updated_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "guest_candidates_entry_id_unique" UNIQUE("entry_id")
);
--> statement-breakpoint
ALTER TABLE "guest_candidates" ADD CONSTRAINT "guest_candidates_match_id_matches_id_fk" FOREIGN KEY ("match_id") REFERENCES "public"."matches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "guest_candidates" ADD CONSTRAINT "guest_candidates_proposer_member_id_user_id_fk" FOREIGN KEY ("proposer_member_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "guest_candidates" ADD CONSTRAINT "guest_candidates_entry_id_entries_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "guest_candidates" ADD CONSTRAINT "guest_candidates_decided_by_user_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "guest_candidates_match_id_status_idx" ON "guest_candidates" USING btree ("match_id","status");--> statement-breakpoint
CREATE INDEX "guest_candidates_proposer_match_idx" ON "guest_candidates" USING btree ("proposer_member_id","match_id");