import { randomUUID } from 'node:crypto';
import { extname } from 'node:path';

import { Injectable, InternalServerErrorException, Logger } from '@nestjs/common';
import { Readable } from 'node:stream';
import { GetObjectCommand, HeadObjectCommand, DeleteObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';

import { env } from '../config/env.config';

@Injectable()
export class R2StorageService {
  private readonly logger = new Logger(R2StorageService.name);

  private readonly s3 = new S3Client({
    region: 'auto',
    endpoint: `https://${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
    credentials: {
      accessKeyId: env.R2_ACCESS_KEY_ID,
      secretAccessKey: env.R2_SECRET_ACCESS_KEY,
    },
  });

  async getObject(key: string): Promise<{ stream: Readable; contentType: string; contentLength: number } | null> {
    try {
      const response = await this.s3.send(new GetObjectCommand({ Bucket: env.R2_BUCKET, Key: key }));
      if (!response.Body) return null;
      return {
        stream: response.Body as Readable,
        contentType: response.ContentType ?? 'application/octet-stream',
        contentLength: response.ContentLength ?? 0,
      };
    } catch (error) {
      const code = (error as { $metadata?: { httpStatusCode?: number } })?.$metadata?.httpStatusCode;
      if (code === 404 || code === 403) return null;
      this.logger.error(`Failed to get object ${key} from R2`, error instanceof Error ? error.stack : `${error}`);
      throw error;
    }
  }

  async putObjectIfMissing(key: string, body: Buffer, contentType: string): Promise<void> {
    if (await this.objectExists(key)) return;

    try {
      await this.s3.send(
        new PutObjectCommand({
          Bucket: env.R2_BUCKET,
          Key: key,
          Body: body,
          ContentType: contentType,
        }),
      );
    } catch (error) {
      this.logger.error(`Failed to upload object ${key} to R2`, error instanceof Error ? error.stack : `${error}`);
      throw new InternalServerErrorException('Image upload failed');
    }
  }

  private async objectExists(key: string): Promise<boolean> {
    try {
      await this.s3.send(new HeadObjectCommand({ Bucket: env.R2_BUCKET, Key: key }));
      return true;
    } catch (error) {
      const code = (error as { $metadata?: { httpStatusCode?: number } })?.$metadata?.httpStatusCode;
      if (code === 404 || code === 403) return false;
      throw error;
    }
  }

  async uploadObject(file: Express.Multer.File, keyPrefix: string): Promise<string> {
    const extension = extname(file.originalname).toLowerCase() || '.bin';
    const key = `${keyPrefix}/${randomUUID()}${extension}`;

    try {
      await this.s3.send(
        new PutObjectCommand({
          Bucket: env.R2_BUCKET,
          Key: key,
          Body: file.buffer,
          ContentType: file.mimetype,
        }),
      );
      return key;
    } catch (error) {
      this.logger.error(`Failed to upload object ${key} to R2`, error instanceof Error ? error.stack : `${error}`);
      throw new InternalServerErrorException('Image upload failed');
    }
  }

  async deleteObject(key: string): Promise<void> {
    try {
      await this.s3.send(new DeleteObjectCommand({ Bucket: env.R2_BUCKET, Key: key }));
    } catch (error) {
      this.logger.warn(`Failed to delete object ${key} from R2: ${error instanceof Error ? error.message : error}`);
    }
  }

  publicUrl(key: string): string;
  publicUrl(key: string | null): string | null;
  publicUrl(key: string | null): string | null {
    return key ? `${env.APP_URL}/api/v1/media/${key}` : null;
  }
}
