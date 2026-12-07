import { IsString } from 'class-validator';

export class AbortUploadDto {
  /** The multipart UploadId returned when the session was created. */
  @IsString()
  upload_id: string;
}
