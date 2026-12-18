import RasterImageEmbedder from './RasterImageEmbedder';
import { decodeGif } from '../../utils/gif';

/**
 * Embeds the first frame of a GIF image. The palette is kept as an
 * `/Indexed` colour space; the transparent colour becomes a colour-key mask.
 */
class GifEmbedder extends RasterImageEmbedder {
  static async for(imageData: Uint8Array) {
    return new GifEmbedder(imageData);
  }

  private constructor(imageData: Uint8Array) {
    super(decodeGif(imageData));
  }
}

export default GifEmbedder;
