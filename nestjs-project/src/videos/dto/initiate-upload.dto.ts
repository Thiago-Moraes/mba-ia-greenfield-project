import {
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  Min,
} from 'class-validator';

export class InitiateUploadDto {
  /** Optional video title; defaults to the original filename without extension. */
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  title?: string;

  /** Original filename supplied by the client (used for default title and download filename). */
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  originalFilename: string;

  /** MIME type of the video binary (validated against the supported allowlist). */
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  mimeType: string;

  /** Declared size of the video file in bytes (1 byte up to 10 GB). */
  @IsInt()
  @Min(1)
  fileSize: number;
}
