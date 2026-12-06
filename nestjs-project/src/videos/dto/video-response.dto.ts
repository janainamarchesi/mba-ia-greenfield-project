import { ApiProperty } from '@nestjs/swagger';
import { VideoStatus } from '../entities/video.entity';

export class VideoResponseDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty()
  public_id: string;

  @ApiProperty({ format: 'uuid' })
  channel_id: string;

  @ApiProperty({ nullable: true, required: false })
  title: string | null;

  @ApiProperty({ nullable: true, required: false })
  description: string | null;

  @ApiProperty({ enum: VideoStatus })
  status: VideoStatus;

  @ApiProperty({
    nullable: true,
    required: false,
    description: 'Duration in seconds',
  })
  duration_seconds: number | null;

  @ApiProperty({ nullable: true, required: false })
  width: number | null;

  @ApiProperty({ nullable: true, required: false })
  height: number | null;

  @ApiProperty({
    nullable: true,
    required: false,
    description: 'Storage key of the thumbnail',
  })
  thumbnail_key: string | null;

  @ApiProperty({
    nullable: true,
    required: false,
    description: 'Reason of the last failed processing run',
  })
  processing_error: string | null;

  @ApiProperty({ format: 'date-time' })
  created_at: Date;
}
