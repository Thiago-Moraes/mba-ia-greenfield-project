import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsInt,
  Max,
  Min,
} from 'class-validator';
import {
  MAX_MULTIPART_PARTS,
  MAX_PRESIGN_BATCH_SIZE,
} from '../videos.constants';

export class PresignPartsDto {
  /** Unique 1-based part numbers to generate presigned UploadPart URLs for (max 50 per request). */
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_PRESIGN_BATCH_SIZE)
  @ArrayUnique()
  @IsInt({ each: true })
  @Min(1, { each: true })
  @Max(MAX_MULTIPART_PARTS, { each: true })
  partNumbers: number[];
}
