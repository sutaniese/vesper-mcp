import fs from "fs";
import { readFile } from "fs/promises";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { StorageAdapter } from "../types.js";

export class SupabaseAdapter implements StorageAdapter {
    private client: SupabaseClient;

    constructor(
        private bucket: string,
        supabaseUrl?: string,
        supabaseServiceRoleKey?: string,
    ) {
        const resolvedUrl = supabaseUrl || process.env.SUPABASE_URL;
        const resolvedServiceRoleKey = supabaseServiceRoleKey || process.env.SUPABASE_SERVICE_ROLE_KEY;

        if (!resolvedUrl || !resolvedServiceRoleKey) {
            throw new Error("Supabase requires SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY");
        }

        this.client = createClient(resolvedUrl, resolvedServiceRoleKey, {
            auth: {
                persistSession: false,
            },
        });
    }

    async upload(localPath: string, remotePath: string): Promise<string> {
        if (!fs.existsSync(localPath)) {
            throw new Error(`Local file not found: ${localPath}`);
        }

        const fileBuffer = await readFile(localPath);
        const { error } = await this.client.storage
            .from(this.bucket)
            .upload(remotePath, fileBuffer, { upsert: true });

        if (error) {
            throw new Error(`Supabase upload failed: ${error.message}`);
        }

        const { data } = this.client.storage.from(this.bucket).getPublicUrl(remotePath);
        return data.publicUrl;
    }

    async delete(remotePath: string): Promise<void> {
        const { error } = await this.client.storage.from(this.bucket).remove([remotePath]);

        if (error) {
            throw new Error(`Supabase delete failed: ${error.message}`);
        }
    }

    async getSignedUrl(remotePath: string, expiresValue = 3600): Promise<string> {
        const { data, error } = await this.client.storage
            .from(this.bucket)
            .createSignedUrl(remotePath, expiresValue);

        if (error || !data?.signedUrl) {
            throw new Error(`Supabase signed URL failed: ${error?.message || "No signed URL returned"}`);
        }

        return data.signedUrl;
    }
}
