ALTER TABLE `handoffs` ADD COLUMN `git_branch` text;
--> statement-breakpoint
ALTER TABLE `handoffs` ADD COLUMN `git_head_sha` text;
--> statement-breakpoint
ALTER TABLE `handoffs` ADD COLUMN `dirty_files_json` text;
--> statement-breakpoint
ALTER TABLE `handoffs` ADD COLUMN `open_questions_json` text;
--> statement-breakpoint
ALTER TABLE `handoffs` ADD COLUMN `verification_status` text;
--> statement-breakpoint
ALTER TABLE `handoffs` ADD COLUMN `source_conversation_id` text;
