import { StorageAdapter } from "../types.js";

/**
 * S3Adapter Stub. 
 * Note: Requires @aws-sdk/client-s3 to be installed for full functionality.
 */
export class S3Adapter implements StorageAdapter {
    constructor(private bucket: string, private region: string, private credentials?: any) { }

    async upload(localPath: string, remotePath: string): Promise<string> {
        console.warn("S3Adapter: Full implementation requires @aws-sdk/client-s3. This is a stub.");
        return `https://${this.bucket}.s3.${this.region}.amazonaws.com/${remotePath}`;
    }

    async delete(remotePath: string): Promise<void> {
        console.warn("S3Adapter: Delete stub called.");
    }

    async getSignedUrl(remotePath: string): Promise<string> {
        return `https://${this.bucket}.s3.${this.region}.amazonaws.com/${remotePath}?stub=true`;
    }
}
