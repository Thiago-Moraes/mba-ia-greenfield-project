export interface VideoProcessingJobData {
  videoId: string;
  storageKey: string;
}

export interface VideoProbeResult {
  durationSeconds: number;
  width: number | null;
  height: number | null;
  codec: string | null;
  bitrate: number | null;
  metadata: Record<string, unknown>;
}

export interface ParsedByteRange {
  start: number;
  end: number;
  contentLength: number;
  headerValue: string;
}
