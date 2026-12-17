# Product photo template

Reference spec for every new merch item, so new products slot into the existing
grid and product page looking like they belong to the same shoot — not because
the code enforces it (it already does, see below), but so they look right.

## The code already guarantees this much

Every product photo — grid card and product page alike — renders inside a fixed
**4:5 portrait frame** with `object-fit: cover`. Upload any image at any
dimension and it will crop to fill that frame without distorting or breaking
the layout. Nothing technically "breaks" from a wrong-sized photo. The spec
below is about looking intentional, not about avoiding a layout bug.

## Target spec

- **Aspect ratio: 4:5** (portrait). Crop to this at the source rather than
  uploading a different ratio and hoping the center-crop lands well — per the
  one-sheet: *"Crop images at the source, don't fight `object-position`."*
- **Export size: 1600 × 2000px** (exactly 4:5). This covers the largest size
  the theme requests (1200px wide on the product page) with headroom for
  retina displays, without being so large it slows the page down.
- **File format: JPG**, quality ~80–85%, target under ~400KB per image.
- **Composition safe margin:** keep the product centered with roughly 10%
  breathing room on all four sides. Even at an exact 4:5 export, leaving a
  margin means a later re-crop (different thumbnail size, a focal-point
  adjustment) never cuts into the product itself.

## Background

Dark, not studio-white. The brand is built on near-black (`--void`) and
moody, desaturated photography — a bright white e-commerce background reads
as a different, bolted-on store rather than part of the same world. Shoot
against a dark/neutral backdrop, or plan to composite onto one.

## Colour grade

Apply the same formula already used on every piece of hero/editorial
photography on the site (from the CRY OS one-sheet, §7):

- Desaturate to **~0.52**
- Tint **[0.90, 0.96, 1.06]** (slight cool/blue bias — keeps skin tones from
  going sickly while pulling the overall image cooler)
- Contrast **1.20**, biased dark
- Soft vignette

If you hand me the raw, ungraded photo for a new product, I can run it
through this exact grade (same PIL process used for the hero rotation
images) before it goes live — you don't need Photoshop skills to keep this
consistent, just send me the original file.

## Workflow for adding a new product

1. Shoot or source the photo.
2. Crop to 4:5 at the source (or send it to me raw and I'll crop + grade it).
3. Export at 1600×2000px, JPG, ~80–85% quality.
4. Upload via Shopify admin → Products → add the image as the product's
   featured image.
5. If the upload isn't an exact 4:5 crop, use Shopify's built-in **focal
   point** control on the image (click the image in admin, drag the focus
   point) so the automatic crop favors the product rather than cutting off
   an edge.

No theme code changes needed for a new product — this is purely a content
spec so new items look like they belong.
