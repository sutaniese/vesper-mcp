export interface StorageAdapter {
    /**
     * Uploads a file to the storage provider
     * @param localPath Path to the local file
     * @param remotePath Target path/key in the storage
     * @returns The public or signed URL of the uploaded file
     */
    upload(localPath: string, remotePath: string): Promise<string>;

    /**
     * Deletes a file from the storage provider
     */
    delete(remotePath: string): Promise<void>;

    /**
     * Generates a signed URL for temporary access
     */
    getSignedUrl(remotePath: string, expiresValue?: number): Promise<string>;
}

export interface StorageConfig {
    type: "local" | "s3" | "gcs" | "supabase";
    options: {
        bucket?: string;
        region?: string;
        basePath?: string; // For local/base directories
        supabaseUrl?: string;
        supabaseServiceRoleKey?: string;
        credentials?: {
            accessKeyId?: string;
            secretAccessKey?: string;
            projectId?: string;
            keyFilename?: string;
        };
    };
}
