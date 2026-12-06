import 'reflect-metadata';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import {
  CreateUploadDto,
  MAX_DECLARED_SIZE,
  MAX_PART_COUNT,
} from './create-upload.dto';

async function errorsFor(payload: Record<string, unknown>) {
  const dto = plainToInstance(CreateUploadDto, payload);
  return validate(dto);
}

const valid = {
  filename: 'clip.mp4',
  content_type: 'video/mp4',
  declared_size: 1024,
  part_count: 1,
};

describe('CreateUploadDto', () => {
  it('should accept a valid payload', async () => {
    const errors = await errorsFor(valid);
    expect(errors).toHaveLength(0);
  });

  it('should require content_type to be video/*', async () => {
    const errors = await errorsFor({ ...valid, content_type: 'image/png' });
    expect(errors.map((e) => e.property)).toContain('content_type');
  });

  it('should reject declared_size above 10 GiB', async () => {
    const errors = await errorsFor({
      ...valid,
      declared_size: MAX_DECLARED_SIZE + 1,
    });
    expect(errors.map((e) => e.property)).toContain('declared_size');
  });

  it('should accept declared_size exactly at the 10 GiB limit', async () => {
    const errors = await errorsFor({
      ...valid,
      declared_size: MAX_DECLARED_SIZE,
      part_count: 160,
    });
    expect(errors).toHaveLength(0);
  });

  it('should reject a non-integer declared_size', async () => {
    const errors = await errorsFor({ ...valid, declared_size: 1.5 });
    expect(errors.map((e) => e.property)).toContain('declared_size');
  });

  it('should reject part_count above 10,000', async () => {
    const errors = await errorsFor({
      ...valid,
      part_count: MAX_PART_COUNT + 1,
    });
    expect(errors.map((e) => e.property)).toContain('part_count');
  });

  it('should reject part_size below 5 MiB', async () => {
    const errors = await errorsFor({ ...valid, part_size: 1024 });
    expect(errors.map((e) => e.property)).toContain('part_size');
  });

  it('should treat part_size as optional', async () => {
    const withoutPartSize = {
      filename: valid.filename,
      content_type: valid.content_type,
      declared_size: valid.declared_size,
      part_count: valid.part_count,
    };
    const errors = await errorsFor(withoutPartSize);
    expect(errors).toHaveLength(0);
  });
});
