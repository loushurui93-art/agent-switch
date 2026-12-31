CREATE TABLE IF NOT EXISTS `user_memories` (
	`id` text PRIMARY KEY NOT NULL,
	`category` text DEFAULT 'other' NOT NULL,
	`key` text,
	`title` text,
	`content` text NOT NULL,
	`enabled` integer DEFAULT 1 NOT NULL,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
ALTER TABLE `decisions` ADD COLUMN `status` text DEFAULT 'active' NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `user_memories_enabled_idx` ON `user_memories` (`enabled`, `category`, `sort_order`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `decisions_project_status_idx` ON `decisions` (`project_id`, `status`, `decided_at` DESC);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `tasks_project_status_idx` ON `tasks` (`project_id`, `status`, `created_at` DESC);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `handoffs_project_created_idx` ON `handoffs` (`project_id`, `created_at` DESC);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `file_events_project_ts_idx` ON `file_events` (`project_id`, `timestamp` DESC);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `conversations_project_updated_idx` ON `conversations` (`project_id`, `updated_at` DESC);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `conversations_agent_updated_idx` ON `conversations` (`agent_id`, `updated_at` DESC);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `conversations_external_idx` ON `conversations` (`external_id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `messages_conv_seq_idx` ON `messages` (`conversation_id`, `sequence`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `messages_conv_ts_idx` ON `messages` (`conversation_id`, `timestamp`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `sync_states_project_kind_idx` ON `sync_states` (`project_id`, `kind`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `audit_project_created_idx` ON `audit_logs` (`project_id`, `created_at` DESC);
