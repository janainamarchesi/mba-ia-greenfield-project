import { BullModule } from '@nestjs/bullmq';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import queueConfig from '../config/queue.config';
import { QueueModule, VIDEO_PROCESSING_QUEUE } from './queue.module';

describe('QueueModule', () => {
  it('should compile with forRootAsync + registerQueue', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, load: [queueConfig] }),
        QueueModule,
      ],
    }).compile();

    expect(moduleRef.get(BullModule)).toBeDefined();
    await moduleRef.close();
  });

  it('should expose the video-processing queue name', () => {
    expect(VIDEO_PROCESSING_QUEUE).toBe('video-processing');
  });
});
