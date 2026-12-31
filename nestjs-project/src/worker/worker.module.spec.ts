import { Test } from '@nestjs/testing';
import { MediaProcessorService } from './media-processor.service';
import { VideoProcessingProcessor } from './video-processing.processor';
import { WorkerModule } from './worker.module';

describe('WorkerModule', () => {
  it('should compile without HTTP controllers and resolve worker providers', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [WorkerModule],
    }).compile();

    expect(moduleRef.get(MediaProcessorService)).toBeInstanceOf(
      MediaProcessorService,
    );
    expect(moduleRef.get(VideoProcessingProcessor)).toBeInstanceOf(
      VideoProcessingProcessor,
    );

    await moduleRef.close();
  });
});
