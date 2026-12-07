// S3-compatible object storage. The bucket is private; browsers only ever
// get short-lived presigned URLs scoped to one key.
import {
  S3Client, CreateMultipartUploadCommand, UploadPartCommand, CompleteMultipartUploadCommand,
  AbortMultipartUploadCommand, HeadObjectCommand, GetObjectCommand, PutObjectCommand,
  DeleteObjectCommand, CreateBucketCommand, HeadBucketCommand, PutBucketCorsCommand,
} from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'

export const URL_TTL_SECONDS = 15 * 60
export const PART_SIZE = 64 * 1024 * 1024

export function createStorage(cfg) {
  const base = {
    region: cfg.S3_REGION,
    forcePathStyle: cfg.S3_FORCE_PATH_STYLE,
    credentials: { accessKeyId: cfg.S3_ACCESS_KEY_ID, secretAccessKey: cfg.S3_SECRET_ACCESS_KEY },
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
  }
  const s3 = new S3Client({ ...base, endpoint: cfg.S3_ENDPOINT })
  // Signs URLs against the address browsers can reach.
  const signer = new S3Client({ ...base, endpoint: cfg.S3_PUBLIC_ENDPOINT })
  const Bucket = cfg.S3_BUCKET

  return {
    bucket: Bucket,
    publicOrigin: new URL(cfg.S3_PUBLIC_ENDPOINT).origin,

    async startMultipart(Key) {
      const r = await s3.send(new CreateMultipartUploadCommand({ Bucket, Key, ContentType: 'application/octet-stream' }))
      return r.UploadId
    },

    // Each URL is bound to one key, one part number and an exact length.
    presignPart(Key, UploadId, PartNumber, ContentLength) {
      return getSignedUrl(signer, new UploadPartCommand({ Bucket, Key, UploadId, PartNumber, ContentLength }),
        { expiresIn: URL_TTL_SECONDS, signableHeaders: new Set(['content-length']) })
    },

    completeMultipart(Key, UploadId, parts) {
      return s3.send(new CompleteMultipartUploadCommand({
        Bucket, Key, UploadId, MultipartUpload: { Parts: parts.map(p => ({ PartNumber: p.partNumber, ETag: p.etag })) },
      }))
    },

    abortMultipart: (Key, UploadId) => s3.send(new AbortMultipartUploadCommand({ Bucket, Key, UploadId })).catch(() => {}),
    head: Key => s3.send(new HeadObjectCommand({ Bucket, Key })),
    async read(Key) { return (await s3.send(new GetObjectCommand({ Bucket, Key }))).Body },
    put: (Key, Body, ContentLength, ContentType) => s3.send(new PutObjectCommand({ Bucket, Key, Body, ContentLength, ContentType })),
    remove: Key => s3.send(new DeleteObjectCommand({ Bucket, Key })).catch(() => {}),

    presignGet(Key, fileName) {
      return getSignedUrl(signer, new GetObjectCommand({
        Bucket, Key, ResponseContentDisposition: `attachment; filename="${fileName}"`,
      }), { expiresIn: URL_TTL_SECONDS })
    },

    // Creates the private bucket if needed and allows browser part uploads
    // from the admin page's origin only.
    async ensureBucket(allowedOrigin) {
      try { await s3.send(new HeadBucketCommand({ Bucket })) } catch { await s3.send(new CreateBucketCommand({ Bucket })) }
      await s3.send(new PutBucketCorsCommand({
        Bucket,
        CORSConfiguration: { CORSRules: [{ AllowedOrigins: [allowedOrigin], AllowedMethods: ['PUT'], AllowedHeaders: ['*'], ExposeHeaders: ['ETag'], MaxAgeSeconds: 600 }] },
      })).catch(err => console.warn(`bucket CORS not applied (${err.name}); configure CORS on the storage server`))
    },
  }
}
