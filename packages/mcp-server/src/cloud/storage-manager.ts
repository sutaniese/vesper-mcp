import { StorageAdapter, StorageConfig } from "./types.js";
import { LocalAdapter } from "./adapters/local.js";
import { S3Adapter } from "./adapters/s3.js";
import { SupabaseAdapter } from "./adapters/supabase.js";

export class StorageManager {
    /**
     * Creates an adapter based on configuration
     */
    static createAdapter(config: StorageConfig): StorageAdapter {
        switch (config.type) {
            case "local":
                return new LocalAdapter(config.options.basePath || "./storage_vault");
            case "s3":
                if (!config.options.bucket || !config.options.region) {
                    throw new Error("S3 requires bucket and region");
                }
                return new S3Adapter(config.options.bucket, config.options.region, config.options.credentials);
            case "supabase":
                if (!config.options.bucket) {
                    throw new Error("Supabase requires bucket");
                }
                return new SupabaseAdapter(
                    config.options.bucket,
                    config.options.supabaseUrl,
                    config.options.supabaseServiceRoleKey,
                );
            default:
                throw new Error(`Unsupported storage type: ${config.type}`);
        }
    }
}
