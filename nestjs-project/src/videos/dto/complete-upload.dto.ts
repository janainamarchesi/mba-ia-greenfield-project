import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsInt,
  IsString,
  Min,
  ValidateNested,
} from 'class-validator';

export class UploadPartDto {
  /** 1-based part number. */
  @Type(() => Number)
  @IsInt()
  @Min(1)
  part_number: number;

  /** ETag returned by storage for this part. */
  @IsString()
  etag: string;
}

export class CompleteUploadDto {
  /** The multipart UploadId returned when the session was created. */
  @IsString()
  upload_id: string;

  /** Every uploaded part, ordered ascending from 1. */
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => UploadPartDto)
  parts: UploadPartDto[];
}
