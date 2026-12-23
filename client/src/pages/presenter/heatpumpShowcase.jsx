import { useMemo } from 'react';
import { useAuthedUrl } from '../../components/products/authedFile';
import ProductImage from '../../components/products/ProductImage';
import { priceProductFor } from './heatpumpSizing';
import styles from './HeatpumpWizard.module.css';

// What the customer looks at while they choose.
//
// The sizing arithmetic does not need any of this, and that is the point: a
// person sitting at their kitchen table is picking between two brands and
// four boxes on a wall, and a screen of model codes is not how anybody does
// that. The logo and the photo are the part of the quote they can actually
// judge.
//
// Nothing here invents an image. A brand with no logo picked gets its name
// set large, a range with no photographed unit gets nothing — both of which
// are a card that still works, where a broken image is a card that does not.

/**
 * The brand's logo, out of the Marketing Library.
 *
 * Which file is a brand's logo is set in Presenter Setup, because the logo is
 * a marketing asset and the Marketing Library is where marketing assets live.
 * Until one is set the brand's own name stands in, set large.
 */
export function BrandMark({ brand, assetId }) {
  const { url, failed } = useAuthedUrl(assetId ? `/marketing/assets/${assetId}/file` : null);

  if (!assetId || failed) return <Wordmark brand={brand} />;
  // Held open at the logo's own height so the row of brands does not jump
  // when the images arrive.
  if (!url) return <span className={styles.brandMark} />;
  return (
    <span className={styles.brandMark}>
      <img src={url} alt={brand} className={styles.brandImg} />
    </span>
  );
}

/** The brand's name, for a brand with no logo set. */
function Wordmark({ brand }) {
  return (
    <span className={styles.brandMark}>
      <span className={styles.wordmark}>{brand}</span>
    </span>
  );
}

/**
 * A photograph of what this range looks like on a wall.
 *
 * Taken from the Price List, using the first model in the range that has a
 * picture against it. Which one it is does not much matter — within a range
 * the units are the same product in different sizes, which is exactly what
 * the customer is being shown.
 */
export function RangeShot({ models, products }) {
  const shot = useMemo(() => {
    for (const m of models) {
      const p = priceProductFor(m, products);
      if (p?.has_image) return p;
    }
    return null;
  }, [models, products]);

  // The box is there whether or not there is a photo for it, so the kW bars
  // under a row of ranges line up instead of each sitting wherever its own
  // card happens to leave room.
  return (
    <span className={styles.rangeShot}>
      {shot && (
        <ProductImage productId={shot.id} size="full" alt={shot.name} className={styles.rangeImg} />
      )}
    </span>
  );
}
