ALTER TABLE user_data ADD COLUMN custom_titles_json TEXT NOT NULL DEFAULT '{}';
--> statement-breakpoint
PRAGMA optimize;
