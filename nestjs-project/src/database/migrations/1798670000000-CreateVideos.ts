import { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateVideos1798670000000 implements MigrationInterface {
  name = 'CreateVideos1798670000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TYPE "public"."video_status_enum" AS ENUM('DRAFT', 'PROCESSING', 'READY', 'FAILED')`,
    );
    await queryRunner.query(`
      CREATE TABLE "videos" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "channel_id" uuid NOT NULL,
        "public_id" character varying(16) NOT NULL,
        "title" character varying(200) NOT NULL,
        "original_filename" character varying(255) NOT NULL,
        "mime_type" character varying(100) NOT NULL,
        "file_size" bigint NOT NULL,
        "status" "public"."video_status_enum" NOT NULL DEFAULT 'DRAFT',
        "storage_key" character varying(500) NOT NULL,
        "thumbnail_key" character varying(500),
        "upload_id" character varying(255),
        "duration_seconds" double precision,
        "width" integer,
        "height" integer,
        "codec" character varying(50),
        "bitrate" bigint,
        "metadata" jsonb,
        "processing_error" text,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_videos_id" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_videos_public_id" UNIQUE ("public_id"),
        CONSTRAINT "FK_videos_channel_id" FOREIGN KEY ("channel_id") REFERENCES "channels"("id") ON DELETE CASCADE ON UPDATE NO ACTION
      )
    `);
    await queryRunner.query(
      `CREATE INDEX "IDX_videos_channel_id" ON "videos" ("channel_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_videos_status" ON "videos" ("status")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "public"."IDX_videos_status"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "public"."IDX_videos_channel_id"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "videos"`);
    await queryRunner.query(`DROP TYPE IF EXISTS "public"."video_status_enum"`);
  }
}
