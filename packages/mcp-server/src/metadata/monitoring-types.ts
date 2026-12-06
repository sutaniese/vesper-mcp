export type NotificationChannel = "slack" | "discord" | "email" | "webhook";

export interface WebhookConfig {
    id: string;
    name: string;
    channel: NotificationChannel;
    url: string;
    enabled: boolean;
}

export interface DatasetMonitor {
    dataset_id: string;
    enabled: boolean;
    auto_reprocess: boolean;
    last_checked_version?: string; // e.g. last_updated timestamp
    webhook_ids: string[];
    created_at: string;
    updated_at: string;
}

export interface VersionDiff {
    dataset_id: string;
    old_version: string;
    new_version: string;
    changes: {
        field: string;
        old_value: any;
        new_value: any;
    }[];
    impact_score: number; // 0-100 score of how significant the change is
}
