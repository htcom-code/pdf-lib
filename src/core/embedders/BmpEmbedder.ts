import RasterImageEmbedder from './RasterImageEmbedder';
import { decodeBmp } from '../../utils/bmp';

/**
 * Embeds a BMP image. 1 to 8-bit images keep their palette as an `/Indexed`
 * colour space; 16, 24 and 32-bit images are written as `DeviceRGB`, with a
 * soft mask when the image has a real alpha channel.
 */
class BmpEmbedder extends RasterImageEmbedder {
  static async for(imageData: Uint8Array) {
    return new BmpEmbedder(imageData);
  }

  private constructor(imageData: Uint8Array) {
    super(decodeBmp(imageData));
  }
}

export default BmpEmbedder;
