import { BullModule } from '@nestjs/bullmq';
import { ConfigModule, ConfigType } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Channel } from '../channels/entities/channel.entity';
import databaseConfig from '../config/database.config';
import queueConfig from '../config/queue.config';
import storageConfig from '../config/storage.config';
import videoConfig from '../config/video.config';
import { User } from '../users/entities/user.entity';
import { Video } from './entities/video.entity';
import { VideoUploadService } from './video-upload.service';
import { VideosController } from './videos.controller';
import { VideosModule } from './videos.module';

describe('VideosModule', () => {
  it('should compile and resolve controller and providers', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          load: [databaseConfig, queueConfig, storageConfig, videoConfig],
        }),
        TypeOrmModule.forRootAsync({
          inject: [databaseConfig.KEY],
          useFactory: (dbConfig: ConfigType<typeof databaseConfig>) => ({
            type: 'postgres',
            host: dbConfig.host,
            port: dbConfig.port,
            username: dbConfig.username,
            password: dbConfig.password,
            database: dbConfig.name,
            entities: [User, Channel, Video],
            synchronize: false,
          }),
        }),
        BullModule.forRootAsync({
          inject: [queueConfig.KEY],
          useFactory: (qConfig: ConfigType<typeof queueConfig>) => ({
            connection: {
              host: qConfig.host,
              port: qConfig.port,
              ...(qConfig.password ? { password: qConfig.password } : {}),
              maxRetriesPerRequest: null,
            },
          }),
        }),
        VideosModule,
      ],
    }).compile();

    expect(moduleRef.get(VideosController)).toBeInstanceOf(VideosController);
    expect(moduleRef.get(VideoUploadService)).toBeInstanceOf(
      VideoUploadService,
    );

    await moduleRef.close();
  });
});
