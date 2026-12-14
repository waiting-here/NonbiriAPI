// A wide moment can exceed a phone's texture limit even at normal screen density.
// Keep registered UVs and the original decoded artwork for the static fallback.
export function createTextureUpload(gl: WebGLRenderingContext) {
  const limit = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
  const upload = (source: HTMLImageElement | HTMLCanvasElement) =>
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);

  return (image: HTMLImageElement) => {
    const width = image.naturalWidth;
    const height = image.naturalHeight;
    const longest = Math.max(width, height);
    if (longest <= limit) return upload(image);

    const scaled = document.createElement('canvas');
    scaled.width = Math.max(1, Math.round((width * limit) / longest));
    scaled.height = Math.max(1, Math.round((height * limit) / longest));
    const context = scaled.getContext('2d');
    if (!context) throw new Error('renderer-unavailable');
    context.imageSmoothingQuality = 'high';
    context.drawImage(image, 0, 0, scaled.width, scaled.height);
    upload(scaled);
    scaled.width = scaled.height = 0;
  };
}
