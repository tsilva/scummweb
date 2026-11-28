import DecorativeImage from "./decorative-image";
import { getPosterImageProps } from "./poster-images.mjs";
import { useArtworkDelivery } from "./artwork-delivery";

export function GamePoster({ title, image, imagePosition, squarePoster, editionLabel, count }) {
  const artwork = useArtworkDelivery();
  return (
    <>
      <span className="poster-media" data-square-poster={squarePoster || undefined}>
        {image ? (
          <DecorativeImage className="poster-media-image" {...getPosterImageProps(image, false, count, artwork, imagePosition)} />
        ) : (
          <span className="bucket-poster-placeholder" aria-hidden="true">☠</span>
        )}
      </span>
      <span className="poster-overlay"><span className="poster-title">{title}</span>
        {editionLabel && <span className="poster-edition">{editionLabel}</span>}
      </span>
    </>
  );
}
