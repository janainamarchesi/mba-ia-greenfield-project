import { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateVideos1796558677371 implements MigrationInterface {
  name = 'CreateVideos1796558677371';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "video_uploads" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "video_id" uuid NOT NULL, "upload_id" character varying NOT NULL, "object_key" character varying NOT NULL, "declared_size" bigint NOT NULL, "part_size" integer NOT NULL, "part_count" integer NOT NULL, "expires_at" TIMESTAMP NOT NULL, "completed_at" TIMESTAMP, "aborted_at" TIMESTAMP, "created_at" TIMESTAMP NOT NULL DEFAULT now(), CONSTRAINT "PK_c3def71eaaba3a49539786ef82a" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_06a943c51e95702c3e84693180" ON "video_uploads" ("video_id") `,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_8971babf3d7f180aabcf639c53" ON "video_uploads" ("upload_id") `,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_a6af1a0f10374e1f4d5e6018c6" ON "video_uploads" ("expires_at") `,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."videos_status_enum" AS ENUM('draft', 'processing', 'ready', 'failed')`,
    );
    await queryRunner.query(
      `CREATE TABLE "videos" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "public_id" character varying(16) NOT NULL, "channel_id" uuid NOT NULL, "title" character varying(100), "description" text, "status" "public"."videos_status_enum" NOT NULL DEFAULT 'draft', "storage_key" character varying NOT NULL, "duration_seconds" integer, "width" integer, "height" integer, "thumbnail_key" character varying, "processing_error" character varying, "metadata" jsonb, "created_at" TIMESTAMP NOT NULL DEFAULT now(), "updated_at" TIMESTAMP NOT NULL DEFAULT now(), CONSTRAINT "PK_e4c86c0cf95aff16e9fb8220f6b" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "IDX_39a1f0fe7991162aace659078e" ON "videos" ("public_id") `,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_023a8e4f3f1a34ff3d8ca04a4c" ON "videos" ("channel_id") `,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_ece1558efc6efd53eb530479db" ON "videos" ("status") `,
    );
    await queryRunner.query(
      `ALTER TABLE "video_uploads" ADD CONSTRAINT "FK_06a943c51e95702c3e84693180f" FOREIGN KEY ("video_id") REFERENCES "videos"("id") ON DELETE NO ACTION ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "videos" ADD CONSTRAINT "FK_023a8e4f3f1a34ff3d8ca04a4cc" FOREIGN KEY ("channel_id") REFERENCES "channels"("id") ON DELETE NO ACTION ON UPDATE NO ACTION`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "videos" DROP CONSTRAINT "FK_023a8e4f3f1a34ff3d8ca04a4cc"`,
    );
    await queryRunner.query(
      `ALTER TABLE "video_uploads" DROP CONSTRAINT "FK_06a943c51e95702c3e84693180f"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_ece1558efc6efd53eb530479db"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_023a8e4f3f1a34ff3d8ca04a4c"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_39a1f0fe7991162aace659078e"`,
    );
    await queryRunner.query(`DROP TABLE "videos"`);
    await queryRunner.query(`DROP TYPE "public"."videos_status_enum"`);
    await queryRunner.query(
      `DROP INDEX "public"."IDX_a6af1a0f10374e1f4d5e6018c6"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_8971babf3d7f180aabcf639c53"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_06a943c51e95702c3e84693180"`,
    );
    await queryRunner.query(`DROP TABLE "video_uploads"`);
  }
}
