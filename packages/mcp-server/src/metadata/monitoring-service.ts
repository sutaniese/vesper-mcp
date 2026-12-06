import { DatasetMetadata } from "./types.js";
import { DatasetMonitor, VersionDiff, WebhookConfig } from "./monitoring-types.js";
import { MonitoringStore } from "./monitoring-store.js";
import { MetadataStore } from "./store.js";

export class MonitoringService {
    constructor(
        private monitorStore: MonitoringStore,
        private metadataStore: MetadataStore
    ) { }

    /**
     * Checks all active monitors for updates.
     * @param fetchLatest A function that fetches the latest metadata from the source (HF/Kaggle)
     */
    async checkUpdates(fetchLatest: (id: string, source: string) => Promise<DatasetMetadata | null>) {
        const monitors = this.monitorStore.getActiveMonitors();
        const results: VersionDiff[] = [];

        for (const monitor of monitors) {
            const current = this.metadataStore.getDataset(monitor.dataset_id);
            if (!current) continue;

            const latest = await fetchLatest(monitor.dataset_id, current.source);
            if (!latest) continue;

            if (latest.last_updated !== monitor.last_checked_version) {
                const diff = this.compareVersions(current, latest);
                if (diff.changes.length > 0) {
                    results.push(diff);
                    await this.notify(monitor, diff);

                    // Update monitor
                    monitor.last_checked_version = latest.last_updated;
                    monitor.updated_at = new Date().toISOString();
                    this.monitorStore.saveMonitor(monitor);

                    // Update store
                    this.metadataStore.saveDataset(latest);

                    if (monitor.auto_reprocess) {
                        await this.triggerReprocess(monitor.dataset_id);
                    }
                }
            }
        }

        return results;
    }

    private compareVersions(oldVer: DatasetMetadata, newVer: DatasetMetadata): VersionDiff {
        const changes: VersionDiff["changes"] = [];

        // Check for significant field changes
        const fieldsToTrack: (keyof DatasetMetadata)[] = ["downloads", "likes", "total_examples", "total_size_mb", "quality_score"];

        for (const field of fieldsToTrack) {
            if (oldVer[field] !== newVer[field]) {
                changes.push({
                    field: String(field),
                    old_value: oldVer[field],
                    new_value: newVer[field]
                });
            }
        }

        // Check for split changes
        if (JSON.stringify(oldVer.splits) !== JSON.stringify(newVer.splits)) {
            changes.push({
                field: "splits",
                old_value: oldVer.splits,
                new_value: newVer.splits
            });
        }

        return {
            dataset_id: oldVer.id,
            old_version: oldVer.last_updated,
            new_version: newVer.last_updated,
            changes,
            impact_score: this.calculateImpact(changes)
        };
    }

    private calculateImpact(changes: VersionDiff["changes"]): number {
        let score = 0;
        for (const change of changes) {
            if (change.field === "total_examples") score += 40;
            if (change.field === "splits") score += 30;
            if (change.field === "quality_score") score += 20;
            if (change.field === "total_size_mb") score += 10;
        }
        return Math.min(score, 100);
    }

    private async notify(monitor: DatasetMonitor, diff: VersionDiff) {
        for (const webhookId of monitor.webhook_ids) {
            const webhook = this.monitorStore.getWebhook(webhookId);
            if (webhook && webhook.enabled) {
                await this.sendToWebhook(webhook, diff);
            }
        }
    }

    private async sendToWebhook(webhook: WebhookConfig, diff: VersionDiff) {
        console.error(`[MonitoringService] Sending notification to ${webhook.name} (${webhook.channel}) for dataset ${diff.dataset_id}`);
        // In a real implementation, this would be an HTTP POST
        // For now, we simulate the payload
        const payload = {
            text: `Dataset ${diff.dataset_id} updated!`,
            changes: diff.changes,
            impact: diff.impact_score
        };
        // await axios.post(webhook.url, payload);
    }

    private async triggerReprocess(datasetId: string) {
        console.error(`[MonitoringService] Auto-reprocessing dataset ${datasetId}...`);
        // This would call IngestionService or similar
    }
}
