import { Type } from 'class-transformer';
import {
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  Min,
} from 'class-validator';

export const MAX_DECLARED_SIZE = 10 * 1024 * 1024 * 1024; // 10 GiB
export const MIN_PART_SIZE = 5 * 1024 * 1024; // 5 MiB
export const MAX_PART_SIZE = 5 * 1024 * 1024 * 1024; // 5 GiB
export const DEFAULT_PART_SIZE = 64 * 1024 * 1024; // 64 MiB
export const MAX_PART_COUNT = 10_000;

export class CreateUploadDto {
  /** Original filename, used for logging and content-type inference. */
  @IsString()
  filename: string;

  /** MIME type of the file to be uploaded. */
  @IsString()
  @Matches(/^video\//, { message: 'content_type must be a video/* MIME type' })
  content_type: string;

  /** Declared size in bytes (max 10 GiB). */
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_DECLARED_SIZE)
  declared_size: number;

  /** Client-chosen part size in bytes (5 MiB–5 GiB, default 64 MiB). */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(MIN_PART_SIZE)
  @Max(MAX_PART_SIZE)
  part_size?: number;

  /** Number of parts (max 10,000). Cross-field rules live in the service. */
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_PART_COUNT)
  part_count: number;
}
