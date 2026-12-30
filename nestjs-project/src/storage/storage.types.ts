import type { Readable } from 'node:stream';

export interface MultipartUploadInit {
  uploadId: string;
  bucket: string;
  key: string;
}

export interface CompletedPartInput {
  partNumber: number;
  eTag: string;
}

export interface ObjectHeadResult {
  contentLength: number;
  contentType: string;
  eTag?: string;
}

export interface ObjectStreamResult {
  body: Readable;
  contentLength?: number;
  contentType?: string;
  contentRange?: string;
  acceptRanges?: string;
}
