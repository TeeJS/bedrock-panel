'use strict';
// The macOS menu-bar icon. macOS draws a menu-bar image as a plain shape (it uses only each pixel's
// opacity, so the icon suits light and dark bars), and the app logo is a blue B on a SOLID green disc:
// used as is, it came out as a blank circle. So the B is cut out of the disc.
const SIZE = 18;   // points

// bmp: the logo as BGRA, premultiplied (nativeImage.toBitmap). Returns the same picture as a black
// shape: the disc stays, the B turns transparent, edges in between. Green tells them apart: the disc's
// is 250, the B's 92 (app/icon.png).
const DISC_G = 250, B_G = 92;
function cutOut(bmp) {
  const out = Buffer.alloc(bmp.length);   // black, transparent
  for (let i = 0; i + 3 < bmp.length; i += 4) {
    const alpha = bmp[i + 3];
    const shape = (bmp[i + 1] - B_G * alpha / 255) / (DISC_G - B_G) * 255;
    out[i + 3] = Math.max(0, Math.min(alpha, Math.round(shape)));
  }
  return out;
}

// The ready menu-bar image from the logo, sharp on Retina (a 2x picture) too.
function macTrayIcon(nativeImage, logo) {
  const { width, height } = logo.getSize();
  const shape = nativeImage.createFromBitmap(cutOut(logo.toBitmap()), { width, height });
  const at = scale => shape.resize({ width: SIZE * scale, height: SIZE * scale, quality: 'best' }).toPNG();
  const img = nativeImage.createEmpty();
  for (const scaleFactor of [1, 2]) img.addRepresentation({ scaleFactor, width: SIZE, height: SIZE, buffer: at(scaleFactor) });
  img.setTemplateImage(true);
  return img;
}

module.exports = { macTrayIcon, cutOut, SIZE };
