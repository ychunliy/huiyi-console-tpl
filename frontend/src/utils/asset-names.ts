// Keep this module identical in the ERP integration so previews and saved names agree.
export const ASSET_NAME_FIELDS = [
  'sourceType',
  'type',
  'series',
  'model',
  'sku',
  'platform',
  'theme',
  'source',
  'aspectRatio',
  'vehicleBrand',
  'vehicleBrandModel',
  'commercialUseStatus',
] as const;

type NameField = (typeof ASSET_NAME_FIELDS)[number];
export type AssetNameInput = Partial<
  Record<NameField | `${NameField}Tags` | 'name' | 'originalName' | 'filename' | 'mime', unknown>
>;

const mediaExtension = /\.(?:jpe?g|png|gif|webp|mp4|mov|webm)$/i;
const mimeExtensions: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'video/mp4': '.mp4',
  'video/quicktime': '.mov',
  'video/webm': '.webm',
};

function safePart(value: string, field?: NameField) {
  return (field === 'aspectRatio' ? value.replace(/[:：]/g, 'x') : value)
    .trim()
    .replace(/[\\/<>:"|?*\u0000-\u001f\u007f-\u009f]/g, '-')
    .replace(/\s+/g, '-')
    .replace(/^[. -]+|[. -]+$/g, '');
}

function valuesFor(input: AssetNameInput, field: NameField): string[] {
  let tags = input[`${field}Tags`];
  if (typeof tags === 'string') {
    try {
      tags = JSON.parse(tags);
    } catch {
      tags = undefined;
    }
  }
  const values = Array.isArray(tags) ? tags : [input[field]];
  const used = new Set<string>();
  return values.flatMap((value) => {
    if (typeof value !== 'string') return [];
    const part = safePart(value, field);
    const key = part.toLowerCase();
    if (!part || used.has(key)) return [];
    used.add(key);
    return [part];
  });
}

export function assetDisplayName(input: AssetNameInput, fallback = ''): string {
  return (
    ASSET_NAME_FIELDS.map((field) => valuesFor(input, field).join('+'))
      .filter(Boolean)
      .join('_') || fallback
  );
}

function withoutMediaExtension(value: string) {
  let stem = value;
  while (mediaExtension.test(stem)) stem = stem.replace(mediaExtension, '');
  return stem;
}

export function originalAssetStem(originalName: string): string {
  return safePart(withoutMediaExtension(originalName)) || 'asset';
}

function shortHash(value: string) {
  let hash = 2166136261;
  for (const point of value) hash = Math.imul(hash ^ point.codePointAt(0)!, 16777619);
  return (hash >>> 0).toString(16).padStart(8, '0');
}

export function assetDownloadName(input: AssetNameInput): string {
  const original = typeof input.originalName === 'string' ? input.originalName : '';
  const stored = typeof input.filename === 'string' ? input.filename : '';
  const fallback = typeof input.name === 'string' && input.name ? input.name : original;
  const mimeExtension = mimeExtensions[String(input.mime || '')];
  const originalExtension = original.match(mediaExtension)?.[0].toLowerCase();
  const extension =
    (originalExtension &&
    (!mimeExtension ||
      originalExtension === mimeExtension ||
      (mimeExtension === '.jpg' && originalExtension === '.jpeg'))
      ? originalExtension
      : mimeExtension) ||
    stored.match(mediaExtension)?.[0].toLowerCase() ||
    '';
  let stem = safePart(withoutMediaExtension(assetDisplayName(input, fallback))) || 'asset';
  if (/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(stem)) stem = `_${stem}`;
  // Download names must fit both OSS response headers and common filesystem byte limits.
  const encoder = new TextEncoder();
  if (encoder.encode(stem + extension).length > 220) {
    const suffix = `~${shortHash(stem)}${extension}`;
    const budget = 220 - encoder.encode(suffix).length;
    let shortened = '';
    for (const point of stem) {
      if (encoder.encode(shortened + point).length > budget) break;
      shortened += point;
    }
    return shortened.replace(/[. ]+$/g, '') + suffix;
  }
  return stem + extension;
}
