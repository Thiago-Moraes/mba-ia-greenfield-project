import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import storageConfig from '../config/storage.config';
import { StorageModule } from './storage.module';
import { StorageService } from './storage.service';

async function streamToBuffer(stream: NodeJS.ReadableStream): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

describe('StorageService (integration with MinIO)', () => {
  let service: StorageService;
  const createdKeys: string[] = [];

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, load: [storageConfig] }),
        StorageModule,
      ],
    }).compile();

    service = moduleRef.get(StorageService);
  });

  afterAll(async () => {
    for (const key of createdKeys) {
      await service.deleteObject(key).catch(() => undefined);
    }
    service.onModuleDestroy();
  });

  it('should execute full multipart upload via presigned PUT, headObject, Range getObjectStream, and deleteObject', async () => {
    const key = `test-storage/${randomUUID()}/sample.mp4`;
    const payload = Buffer.from('0123456789abcdefghijklmnopqrstuvwxyz');
    createdKeys.push(key);

    const init = await service.createMultipartUpload(key, 'video/mp4');
    expect(init.uploadId).toBeTruthy();

    const presignedUrl = await service.presignUploadPart(
      key,
      init.uploadId,
      1,
      300,
    );
    const putRes = await fetch(presignedUrl, {
      method: 'PUT',
      body: payload,
    });
    expect(putRes.ok).toBe(true);
    const eTag = putRes.headers.get('etag');
    expect(eTag).toBeTruthy();

    await service.completeMultipartUpload(key, init.uploadId, [
      { partNumber: 1, eTag: eTag! },
    ]);

    const head = await service.headObject(key);
    expect(head.contentLength).toBe(payload.length);
    expect(head.contentType).toBe('video/mp4');

    const ranged = await service.getObjectStream(key, 'bytes=0-9');
    expect(ranged.contentRange).toBe(`bytes 0-9/${payload.length}`);
    const rangeBuffer = await streamToBuffer(ranged.body);
    expect(rangeBuffer.toString()).toBe('0123456789');

    const internalUrl = await service.presignInternalGetObject(key, 60);
    expect(internalUrl).toContain('minio:9000');
    const getRes = await fetch(internalUrl);
    expect(getRes.ok).toBe(true);
    expect(await getRes.text()).toBe(payload.toString());

    await service.deleteObject(key);
    await expect(service.headObject(key)).rejects.toThrow();
  });

  it('should putObject and abortMultipartUpload cleanly', async () => {
    const thumbKey = `test-storage/${randomUUID()}/thumb.jpg`;
    createdKeys.push(thumbKey);
    const jpegBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);

    await service.putObject(thumbKey, jpegBytes, 'image/jpeg');
    const head = await service.headObject(thumbKey);
    expect(head.contentLength).toBe(jpegBytes.length);
    expect(head.contentType).toBe('image/jpeg');

    const abortKey = `test-storage/${randomUUID()}/aborted.mp4`;
    const init = await service.createMultipartUpload(abortKey, 'video/mp4');
    await expect(
      service.abortMultipartUpload(abortKey, init.uploadId),
    ).resolves.toBeUndefined();
  });
});
