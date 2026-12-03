CREATE TABLE `source_checks` (
	`source_id` text PRIMARY KEY NOT NULL,
	`checked_at` integer NOT NULL,
	`payload` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `source_snapshots` (
	`source_id` text PRIMARY KEY NOT NULL,
	`fetched_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`payload` text NOT NULL
);
