import PDFRef from '../objects/PDFRef';
import PDFContext from '../PDFContext';
import {
  RasterImage,
  bitsForPaletteSize,
  packSamples,
  paletteCoveringIndices,
} from '../../utils/rasterImage';

/**
 * Writes a decoded [[RasterImage]] as a PDF image XObject.
 *
 * Indexed images keep their palette (`/Indexed` over `DeviceRGB`, packed to
 * the smallest bit depth that holds it) and express a transparent colour as a
 * colour-key `/Mask`. RGB images are written as `DeviceRGB` with an optional
 * `/SMask` for the alpha channel.
 */
abstract class RasterImageEmbedder {
  readonly bitsPerComponent: number;
  readonly height: number;
  readonly width: number;
  readonly colorSpace: 'DeviceRGB' | 'Indexed';

  protected readonly image: RasterImage;

  protected constructor(image: RasterImage) {
    this.image = image;
    this.width = image.width;
    this.height = image.height;
    if (image.kind === 'indexed') {
      const palette = paletteCoveringIndices(image.palette, image.indices);
      this.image = { ...image, palette };
      this.bitsPerComponent = bitsForPaletteSize(palette.length / 3);
      this.colorSpace = 'Indexed';
    } else {
      this.bitsPerComponent = 8;
      this.colorSpace = 'DeviceRGB';
    }
  }

  async embedIntoContext(context: PDFContext, ref?: PDFRef): Promise<PDFRef> {
    const xObject =
      this.image.kind === 'indexed'
        ? this.indexedXObject(context, this.image)
        : this.rgbXObject(context, this.image);

    if (ref) {
      context.assign(ref, xObject);
      return ref;
    } else {
      return context.register(xObject);
    }
  }

  private indexedXObject(
    context: PDFContext,
    image: Extract<RasterImage, { kind: 'indexed' }>,
  ) {
    const bits = this.bitsPerComponent as 1 | 2 | 4 | 8;
    const hival = image.palette.length / 3 - 1;
    const t = image.transparentIndex;
    return context.flateStream(
      packSamples(image.indices, image.width, image.height, bits),
      {
        Type: 'XObject',
        Subtype: 'Image',
        BitsPerComponent: bits,
        Width: image.width,
        Height: image.height,
        ColorSpace: ['Indexed', 'DeviceRGB', hival, image.palette],
        Mask: t !== undefined && t <= hival ? [t, t] : undefined,
      },
    );
  }

  private rgbXObject(
    context: PDFContext,
    image: Extract<RasterImage, { kind: 'rgb' }>,
  ) {
    const SMask = image.alpha
      ? context.register(
          context.flateStream(image.alpha, {
            Type: 'XObject',
            Subtype: 'Image',
            Height: image.height,
            Width: image.width,
            BitsPerComponent: 8,
            ColorSpace: 'DeviceGray',
            Decode: [0, 1],
          }),
        )
      : undefined;

    return context.flateStream(image.rgb, {
      Type: 'XObject',
      Subtype: 'Image',
      BitsPerComponent: 8,
      Width: image.width,
      Height: image.height,
      ColorSpace: 'DeviceRGB',
      SMask,
    });
  }
}

export default RasterImageEmbedder;
