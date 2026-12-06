import fs from "fs";
import path from "path";
import { ImageAnalyzer } from "./image-analyzer.js";
import { MediaAnalyzer } from "./media-analyzer.js";
import { UnifiedQualityReport, ImageQualityReport, AudioQualityReport, VideoQualityReport } from "../metadata/types.js";

export class QualityOrchestrator {
    private imageAnalyzer: ImageAnalyzer;
    private mediaAnalyzer: MediaAnalyzer;

    constructor(projectRoot: string = process.cwd()) {
        this.imageAnalyzer = new ImageAnalyzer(projectRoot);
        this.mediaAnalyzer = new MediaAnalyzer(projectRoot);
    }

    /**
     * Detect modalities present in a dataset directory
     */
    private detectModalities(datasetPath: string): string[] {
        const modalities: string[] = [];

        if (!fs.existsSync(datasetPath)) {
            return modalities;
        }

        const files = fs.readdirSync(datasetPath);

        // Check for text/tabular data
        const hasText = files.some(f => /\.(csv|json|parquet|txt)$/i.test(f));
        if (hasText) modalities.push("text");

        // Check for images
        const hasImages = files.some(f => /\.(jpg|jpeg|png|bmp|webp)$/i.test(f));
        if (hasImages) modalities.push("image");

        // Check for audio
        const hasAudio = files.some(f => /\.(wav|mp3|flac|ogg|m4a)$/i.test(f));
        if (hasAudio) modalities.push("audio");

        // Check for video
        const hasVideo = files.some(f => /\.(mp4|avi|mkv|mov|wmv)$/i.test(f));
        if (hasVideo) modalities.push("video");

        return modalities;
    }

    /**
     * Generate a unified quality report for a dataset
     */
    async generateReport(datasetId: string, datasetPath: string, textQuality?: any): Promise<UnifiedQualityReport> {
        const modalities = this.detectModalities(datasetPath);

        const report: UnifiedQualityReport = {
            dataset_id: datasetId,
            modalities,
            overall_quality_score: 0,
            recommendations: [],
            generated_at: new Date().toISOString()
        };

        let totalScore = 0;
        let scoreCount = 0;

        // Text quality (if provided from existing analysis)
        if (textQuality) {
            report.text_quality = {
                row_count: textQuality.row_count || 0,
                column_count: textQuality.column_count || 0,
                missing_percentage: textQuality.missing_percentage || 0,
                duplicate_percentage: textQuality.duplicate_percentage || 0
            };

            // Calculate text quality score (0-100)
            const textScore = Math.max(0, 100 - (report.text_quality.missing_percentage * 2) - (report.text_quality.duplicate_percentage));
            totalScore += textScore;
            scoreCount++;

            if (report.text_quality.missing_percentage > 20) {
                report.recommendations.push("High missing data detected. Consider imputation or removal.");
            }
            if (report.text_quality.duplicate_percentage > 10) {
                report.recommendations.push("Significant duplicates found. Run deduplication.");
            }
        }

        // Image quality
        if (modalities.includes("image")) {
            try {
                const imageReport: ImageQualityReport = await this.imageAnalyzer.analyze(datasetPath);
                report.image_quality = {
                    total_images: imageReport.total_images,
                    corrupted_count: imageReport.corrupted_count,
                    avg_resolution: `${Math.round(imageReport.average_width)}x${Math.round(imageReport.average_height)}`,
                    blurry_percentage: (imageReport.blurry_count / imageReport.total_images) * 100
                };

                // Calculate image quality score
                const corruptionPenalty = (imageReport.corrupted_count / imageReport.total_images) * 50;
                const blurPenalty = report.image_quality.blurry_percentage * 0.3;
                const imageScore = Math.max(0, 100 - corruptionPenalty - blurPenalty);
                totalScore += imageScore;
                scoreCount++;

                if (report.image_quality.corrupted_count > 0) {
                    report.recommendations.push(`Remove ${imageReport.corrupted_count} corrupted images.`);
                }
                if (report.image_quality.blurry_percentage > 15) {
                    report.recommendations.push("High blur detected. Consider filtering blurry images.");
                }
            } catch (e) {
                console.error("Image analysis failed:", e);
            }
        }

        // Audio quality
        if (modalities.includes("audio")) {
            try {
                const audioReport = await this.mediaAnalyzer.analyze(datasetPath) as AudioQualityReport;
                if ('avg_audio_duration' in audioReport) {
                    const silentFiles = audioReport.details.filter(d => d.status === "ok" && 'is_silent' in d && d.is_silent).length;
                    const avgSampleRate = audioReport.details
                        .filter(d => d.status === "ok" && 'sample_rate' in d)
                        .reduce((sum, d) => sum + (('sample_rate' in d) ? (d.sample_rate || 0) : 0), 0) / audioReport.ok_files;

                    report.audio_quality = {
                        total_files: audioReport.total_files,
                        avg_duration: audioReport.avg_audio_duration || 0,
                        avg_sample_rate: avgSampleRate,
                        silent_percentage: (silentFiles / audioReport.total_files) * 100
                    };

                    // Calculate audio quality score
                    const failurePenalty = (audioReport.failed_files / audioReport.total_files) * 50;
                    const silentPenalty = report.audio_quality.silent_percentage * 0.5;
                    const audioScore = Math.max(0, 100 - failurePenalty - silentPenalty);
                    totalScore += audioScore;
                    scoreCount++;

                    if (report.audio_quality.silent_percentage > 10) {
                        report.recommendations.push("High percentage of silent audio files detected.");
                    }
                }
            } catch (e) {
                console.error("Audio analysis failed:", e);
            }
        }

        // Video quality
        if (modalities.includes("video")) {
            try {
                const videoReport = await this.mediaAnalyzer.analyze(datasetPath) as VideoQualityReport;
                if ('avg_video_duration' in videoReport) {
                    const highRiskFiles = videoReport.details.filter(d => d.status === "ok" && d.corruption_risk === "high").length;

                    report.video_quality = {
                        total_files: videoReport.total_files,
                        avg_duration: videoReport.avg_video_duration || 0,
                        avg_fps: videoReport.avg_fps || 0,
                        corruption_risk_high: highRiskFiles
                    };

                    // Calculate video quality score
                    const failurePenalty = (videoReport.failed_files / videoReport.total_files) * 50;
                    const corruptionPenalty = (highRiskFiles / videoReport.total_files) * 30;
                    const videoScore = Math.max(0, 100 - failurePenalty - corruptionPenalty);
                    totalScore += videoScore;
                    scoreCount++;

                    if (highRiskFiles > 0) {
                        report.recommendations.push(`${highRiskFiles} video files have high corruption risk.`);
                    }
                }
            } catch (e) {
                console.error("Video analysis failed:", e);
            }
        }

        // Calculate overall quality score
        report.overall_quality_score = scoreCount > 0 ? Math.round(totalScore / scoreCount) : 0;

        if (report.recommendations.length === 0) {
            report.recommendations.push("Dataset quality is good. No major issues detected.");
        }

        return report;
    }
}
