import crypto from "crypto";

export interface CacheProvider {
    get(key: string): Promise<string | null>;
    set(key: string, value: string, ttlSeconds?: number): Promise<void>;
    delete(key: string): Promise<void>;
}

/**
 * A simple in-memory cache provider simulating Redis for demonstration.
 */
export class MockRedisProvider implements CacheProvider {
    private store = new Map<string, { value: string; expiry: number | null }>();

    async get(key: string): Promise<string | null> {
        const item = this.store.get(key);
        if (!item) return null;
        if (item.expiry && Date.now() > item.expiry) {
            this.store.delete(key);
            return null;
        }
        return item.value;
    }

    async set(key: string, value: string, ttlSeconds?: number): Promise<void> {
        const expiry = ttlSeconds ? Date.now() + ttlSeconds * 1000 : null;
        this.store.set(key, { value, expiry });
    }

    async delete(key: string): Promise<void> {
        this.store.delete(key);
    }
}

export class CacheService {
    constructor(private provider: CacheProvider) { }

    async getJson<T = any>(key: string): Promise<T | null> {
        const data = await this.provider.get(key);
        return data ? (JSON.parse(data) as T) : null;
    }

    async setJson(key: string, value: any, ttlSeconds?: number): Promise<void> {
        await this.provider.set(key, JSON.stringify(value), ttlSeconds);
    }

    /**
     * Caches quality reports (TTL: 24h)
     */
    async getReport(datasetId: string): Promise<any | null> {
        const key = `report:${datasetId}`;
        const data = await this.provider.get(key);
        return data ? JSON.parse(data) : null;
    }

    async saveReport(datasetId: string, report: any) {
        const key = `report:${datasetId}`;
        await this.provider.set(key, JSON.stringify(report), 86400); // 24 hours
    }

    /**
     * Caches cleaning plans by dataset ID and configuration hash
     */
    async getPlan(datasetId: string, config: any): Promise<any | null> {
        const hash = this.generateHash(config);
        const key = `plan:${datasetId}:${hash}`;
        const data = await this.provider.get(key);
        return data ? JSON.parse(data) : null;
    }

    async savePlan(datasetId: string, config: any, plan: any) {
        const hash = this.generateHash(config);
        const key = `plan:${datasetId}:${hash}`;
        await this.provider.set(key, JSON.stringify(plan), 3600); // 1 hour
    }

    private generateHash(obj: any): string {
        return crypto
            .createHash("sha256")
            .update(JSON.stringify(obj))
            .digest("hex")
            .substring(0, 16);
    }
}
