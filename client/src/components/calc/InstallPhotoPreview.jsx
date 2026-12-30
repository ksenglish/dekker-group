import ProductImage from '../products/ProductImage';

// A small preview of an install photo set up for a calculator (Kyle,
// 31/12/2026), so Presenter Setup shows which photo is in each slot. `local`
// is a photo just uploaded (a data URL), shown until the page is reloaded;
// otherwise the picture product's own image.
const box = { width: 72, height: 54, objectFit: 'cover', borderRadius: 6, border: '1px solid #cbd5e1', display: 'block' };

export default function InstallPhotoPreview({ productId, local = null, label = 'Install photo' }) {
  if (local) return <img src={local} alt={label} style={box} data-testid="install-preview" />;
  if (!productId) return null;
  return <ProductImage productId={productId} size="thumb" alt={label} style={box} fallback={null} />;
}
