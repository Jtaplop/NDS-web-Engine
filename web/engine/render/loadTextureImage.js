// Chunks and sprite sheets can leave the scene while an image is backing off.
export function loadTextureImage(url, { onLoad, onError, fallbackUrl }) {
  let image;
  let timer;
  function attempt(retries) {
    image = new Image();
    image.crossOrigin = 'anonymous';
    image.onload = () => {
      const loaded = image;
      image = null;
      onLoad(loaded);
    };
    image.onerror = () => {
      image = null;
      if (retries < 2) {
        timer = setTimeout(() => attempt(retries + 1), 120 * (retries + 1));
      } else {
        onError?.();
      }
    };
    image.src = retries === 2 && fallbackUrl ? fallbackUrl : url;
  }
  attempt(0);
  return () => {
    clearTimeout(timer);
    if (image) image.onload = image.onerror = null;
    image = null;
  };
}
