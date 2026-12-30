import { DataSource, QueryFailedError, Repository } from 'typeorm';
import { User } from '../../users/entities/user.entity';
import { Channel } from '../../channels/entities/channel.entity';
import { Video } from './video.entity';
import { VideoStatus } from '../video-status.enum';
import {
  cleanAllTables,
  createTestDataSource,
} from '../../test/create-test-data-source';

describe('Video Entity (integration)', () => {
  let dataSource: DataSource;
  let userRepo: Repository<User>;
  let channelRepo: Repository<Channel>;
  let videoRepo: Repository<Video>;

  beforeAll(async () => {
    dataSource = createTestDataSource([User, Channel, Video], {
      synchronize: false,
    });
    await dataSource.initialize();
    userRepo = dataSource.getRepository(User);
    channelRepo = dataSource.getRepository(Channel);
    videoRepo = dataSource.getRepository(Video);
  });

  afterAll(async () => {
    await dataSource.destroy();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
  });

  async function seedChannel(): Promise<Channel> {
    const user = await userRepo.save(
      userRepo.create({
        email: `owner-${Date.now()}-${Math.random()}@example.com`,
        password: 'hashed-password',
      }),
    );
    return channelRepo.save(
      channelRepo.create({
        name: 'owner_ch',
        nickname: `owner_${Math.random().toString(36).slice(2, 10)}`,
        user_id: user.id,
      }),
    );
  }

  it('should persist with default DRAFT status and timestamps', async () => {
    const channel = await seedChannel();

    const saved = await videoRepo.save(
      videoRepo.create({
        channel_id: channel.id,
        public_id: 'AbCdEf12345',
        title: 'Test Video',
        original_filename: 'test.mp4',
        mime_type: 'video/mp4',
        file_size: 1024,
        storage_key: 'videos/test/original.mp4',
      }),
    );

    const reloaded = await videoRepo.findOneBy({ id: saved.id });
    expect(reloaded).not.toBeNull();
    expect(reloaded!.status).toBe(VideoStatus.DRAFT);
    expect(reloaded!.file_size).toBe(1024);
    expect(reloaded!.bitrate).toBeNull();
    expect(reloaded!.created_at).toBeInstanceOf(Date);
    expect(reloaded!.updated_at).toBeInstanceOf(Date);
  });

  it('should enforce unique public_id constraint (23505)', async () => {
    const channel = await seedChannel();

    await videoRepo.save(
      videoRepo.create({
        channel_id: channel.id,
        public_id: 'SamePubId01',
        title: 'First',
        original_filename: 'a.mp4',
        mime_type: 'video/mp4',
        file_size: 500,
        storage_key: 'videos/1/original.mp4',
      }),
    );

    await expect(
      videoRepo.save(
        videoRepo.create({
          channel_id: channel.id,
          public_id: 'SamePubId01',
          title: 'Second',
          original_filename: 'b.mp4',
          mime_type: 'video/mp4',
          file_size: 600,
          storage_key: 'videos/2/original.mp4',
        }),
      ),
    ).rejects.toThrow(QueryFailedError);
  });

  it('should cascade delete videos when owning channel is deleted', async () => {
    const channel = await seedChannel();
    const video = await videoRepo.save(
      videoRepo.create({
        channel_id: channel.id,
        public_id: 'CascadeId01',
        title: 'To Delete',
        original_filename: 'del.mp4',
        mime_type: 'video/mp4',
        file_size: 2048,
        storage_key: 'videos/del/original.mp4',
      }),
    );

    await channelRepo.delete({ id: channel.id });

    const remaining = await videoRepo.findOneBy({ id: video.id });
    expect(remaining).toBeNull();
  });
});
