import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { Video } from './video.entity';

@Entity('video_uploads')
export class VideoUpload {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Index()
  @Column({ type: 'uuid' })
  video_id: string;

  @Index()
  @Column({ type: 'varchar' })
  upload_id: string;

  @Column({ type: 'varchar' })
  object_key: string;

  @Column({ type: 'bigint' })
  declared_size: string;

  @Column({ type: 'integer' })
  part_size: number;

  @Column({ type: 'integer' })
  part_count: number;

  @Index()
  @Column({ type: 'timestamp' })
  expires_at: Date;

  @Column({ type: 'timestamp', nullable: true })
  completed_at: Date | null;

  @Column({ type: 'timestamp', nullable: true })
  aborted_at: Date | null;

  @CreateDateColumn()
  created_at: Date;

  @ManyToOne(() => Video, (video) => video.uploads)
  @JoinColumn({ name: 'video_id' })
  video: Video;
}
