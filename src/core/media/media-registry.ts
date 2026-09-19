import { isPrivateMediaKey } from '../../common/utils/private-object.util';
import { env } from '../config/env.config';

export type PublicImageVariant = 'thumb' | 'map';

export const PUBLIC_IMAGE_VARIANTS = ['thumb', 'map'] as const;

export const VARIANT_REV = 1;

export const VARIANT_CACHE_CONTROL = 'public, max-age=31536000, immutable';

export type EncodeSpec = {
  format: 'webp';
  quality: number;
  nearLossless: boolean;
};

export type VariantSpec = {
  name: PublicImageVariant;
  maxEdge: number;
  encode: EncodeSpec;
};

const PROPERTY_THUMB: VariantSpec = {
  name: 'thumb',
  maxEdge: 240,
  encode: { format: 'webp', quality: 72, nearLossless: false },
};

const FLOOR_THUMB: VariantSpec = {
  name: 'thumb',
  maxEdge: 240,
  encode: { format: 'webp', quality: 80, nearLossless: false },
};

const FLOOR_MAP: VariantSpec = {
  name: 'map',
  maxEdge: 2048,
  encode: { format: 'webp', quality: 90, nearLossless: true },
};

const CLASS_VARIANTS: Record<string, readonly VariantSpec[]> = {
  'properties/': [PROPERTY_THUMB],
  'floor-plans/': [FLOOR_THUMB, FLOOR_MAP],
};

export type MediaTarget =
  | { kind: 'original'; key: string }
  | { kind: 'variant'; sourceKey: string; derivedKey: string; spec: VariantSpec }
  | { kind: 'not-found' }
  | { kind: 'bad-request'; reason: 'unknown-variant' | 'variant-not-allowed' };

export function derivedKeyFor(sourceKey: string, variant: PublicImageVariant): string {
  const slash = sourceKey.lastIndexOf('/');
  const dir = slash === -1 ? '' : sourceKey.slice(0, slash + 1);
  const filename = slash === -1 ? sourceKey : sourceKey.slice(slash + 1);
  const dot = filename.lastIndexOf('.');
  const stem = dot > 0 ? filename.slice(0, dot) : filename;
  return `${dir}${stem}.${variant}.r${VARIANT_REV}.webp`;
}

function specsForKey(key: string): readonly VariantSpec[] | undefined {
  for (const prefix of Object.keys(CLASS_VARIANTS)) {
    if (key.startsWith(prefix)) return CLASS_VARIANTS[prefix];
  }
  return undefined;
}

export function resolveMediaTarget(key: string, variant?: string): MediaTarget {
  if (isPrivateMediaKey(key)) return { kind: 'not-found' };
  if (variant === undefined || variant === '') return { kind: 'original', key };
  if (variant !== 'thumb' && variant !== 'map') return { kind: 'bad-request', reason: 'unknown-variant' };
  const spec = specsForKey(key)?.find((entry) => entry.name === variant);
  if (!spec) return { kind: 'bad-request', reason: 'variant-not-allowed' };
  return { kind: 'variant', sourceKey: key, derivedKey: derivedKeyFor(key, variant), spec };
}

export function publicMediaUrl(key: string | null, variant: PublicImageVariant): string | null {
  if (!key) return null;
  // `r` is part of the cache key when VARIANT_REV bumps. The server ignores it on read.
  return `${env.APP_URL}/api/v1/media/${key}?v=${variant}&r=${VARIANT_REV}`;
}
