import {
  artworkActivity,
  displayDensity,
  graphicsLimit,
  layerDensity,
  type ArtworkPlayback,
} from '@shared/animation/artwork-playback';
import { expandMomentView, momentReferenceSize, type MomentFrame } from './moment-frame';
import { blinkAt, PaintCadence, eyelidProfileWidth } from '@shared/animation/illustration';
import { highResolutionArt } from './art-resolution';
import { mirrorSeaEyelids } from './mirror-sea-eyelids';
import { mirrorSeaShader } from './mirror-sea-shader';
import { mirrorSeaLayout } from './mirror-sea-layout';
import { createMaterialPlates, uploadMaterialPlate } from './romance/material-plates';

type Options = {
  polished?: boolean;
  mirrorFlow?: boolean;
  exportSize?: boolean;
  blink?: number;
  landscape?: boolean;
  dark?: boolean;
  highResolution?: boolean;
  characterOnly?: boolean;
  momentFrame?: MomentFrame;
  characterPlate?: boolean;
  appearanceLayer?: 'reflection' | 'light';
  backgroundOnly?: boolean;
  variant?: 'card' | 'cover' | 'illustration' | 'appearance';
  frozenTime?: number;
  paused?: () => boolean;
  playback?: ArtworkPlayback;
  signal?: AbortSignal;
  /** Page background: paint less often while the user types or scrolls. */
  ambient?: boolean;
};

function image(src: string, signal?: AbortSignal) {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();
    const abort = () => {
      img.src = '';
      reject(new DOMException('Aborted', 'AbortError'));
    };
    const finish = () => signal?.removeEventListener('abort', abort);
    img.onload = () => {
      finish();
      resolve(img);
    };
    img.onerror = () => {
      finish();
      reject(new Error('image-unavailable'));
    };
    if (signal?.aborted) {
      abort();
      return;
    }
    signal?.addEventListener('abort', abort, { once: true });
    img.src = src;
  });
}

export async function renderMirrorSea(canvas: HTMLCanvasElement, options: Options = {}) {
  const activity = artworkActivity(options.playback);
  const frozenTime = options.frozenTime ?? (activity.systemMotion?.matches ? 0 : undefined);
  const base = '/assets/gacha/motion/n-gemini/';
  const source = (name: string) => {
    const url = base + name + '.webp';
    return image(options.highResolution ? highResolutionArt(url) : url, options.signal);
  };
  const [background, hero, closed, shadow] = await Promise.all([
    options.characterOnly || options.characterPlate || options.appearanceLayer
      ? null
      : source(options.dark ? 'background-dark' : 'background-light'),
    source('portrait'),
    source('closed'),
    source('shadow'),
  ]);
  if (options.signal?.aborted) return () => {};
  const materials = options.backgroundOnly
    ? undefined
    : await createMaterialPlates('n-gemini', hero, options.signal);
  const context = canvas.getContext('2d');
  const layer = document.createElement('canvas');
  const gl = layer.getContext('webgl', {
    alpha: !!(options.characterOnly || options.characterPlate || options.appearanceLayer),
    premultipliedAlpha: false,
    antialias: false,
  });
  if (!gl || !context) {
    materials?.dispose();
    throw new Error('renderer-unavailable');
  }
  const limits = options.playback?.highest ? graphicsLimit(gl) : undefined;
  const shaders: WebGLShader[] = [],
    textures: WebGLTexture[] = [];
  const program = gl.createProgram(),
    buffer = gl.createBuffer();
  let raf = 0,
    stopped = false,
    time = 0,
    last = performance.now(),
    paintedTime = 0;
  function lost(event: Event) {
    event.preventDefault();
    options.playback?.setFailed(true);
    dispose();
  }
  const observer = new ResizeObserver(() => resize());
  const cadence = new PaintCadence(undefined, options.ambient, options.playback);
  const dispose = () => {
    if (stopped) return;
    stopped = true;
    cancelAnimationFrame(raf);
    observer.disconnect();
    activity.unlisten(visibility);
    layer.removeEventListener('webglcontextlost', lost);
    options.signal?.removeEventListener('abort', dispose);
    textures.forEach((texture) => gl.deleteTexture(texture));
    shaders.forEach((shader) => gl.deleteShader(shader));
    gl.deleteBuffer(buffer);
    gl.deleteProgram(program);
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    materials?.dispose();
    layer.width = 0;
    layer.height = 0;
  };
  try {
    if (!program || !buffer) throw new Error('renderer-unavailable');
    for (const [type, code] of [
      [
        gl.VERTEX_SHADER,
        'attribute vec2 a;varying vec2 uv;void main(){uv=a;gl_Position=vec4(a.x*2.-1.,1.-a.y*2.,0.,1.);}',
      ],
      [gl.FRAGMENT_SHADER, mirrorSeaShader],
    ] as const) {
      const shader = gl.createShader(type);
      if (!shader) throw new Error('renderer-unavailable');
      shaders.push(shader);
      gl.shaderSource(shader, code);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error('shader-unavailable');
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error('shader-unavailable');
    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([0, 0, 1, 0, 0, 1, 0, 1, 1, 0, 1, 1]),
      gl.STATIC_DRAW,
    );
    const attr = gl.getAttribLocation(program, 'a');
    gl.enableVertexAttribArray(attr);
    gl.vertexAttribPointer(attr, 2, gl.FLOAT, false, 0, 0);
    for (const [i, img] of [background ?? hero, hero, closed, null, shadow].entries()) {
      const texture = gl.createTexture();
      if (!texture) throw new Error('renderer-unavailable');
      textures.push(texture);
      gl.activeTexture(gl.TEXTURE0 + i);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      if (img) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
      else
        gl.texImage2D(
          gl.TEXTURE_2D,
          0,
          gl.RGBA,
          eyelidProfileWidth,
          4,
          0,
          gl.RGBA,
          gl.UNSIGNED_BYTE,
          new Uint8Array(mirrorSeaEyelids.flatMap((profile) => profile.rows.flat())),
        );
      gl.uniform1i(
        gl.getUniformLocation(program, ['scenery', 'art', 'closed', 'lids', 'shadow'][i]),
        i,
      );
    }
    gl.uniform4f(gl.getUniformLocation(program, 'leftEye'), ...mirrorSeaEyelids[0].bounds);
    gl.uniform4f(gl.getUniformLocation(program, 'rightEye'), ...mirrorSeaEyelids[1].bounds);
    gl.uniform1f(gl.getUniformLocation(program, 'night'), options.dark ? 1 : 0);
    gl.uniform1f(gl.getUniformLocation(program, 'polish'), options.polished ? 1 : 0);
    gl.uniform1f(
      gl.getUniformLocation(program, 'mirrorFlow'),
      options.polished && options.mirrorFlow !== false ? 1 : 0,
    );
    gl.uniform1f(gl.getUniformLocation(program, 'characterOnly'), options.characterOnly ? 1 : 0);
    gl.uniform1f(gl.getUniformLocation(program, 'backgroundOnly'), options.backgroundOnly ? 1 : 0);
    gl.uniform1f(gl.getUniformLocation(program, 'characterPlate'), options.characterPlate ? 1 : 0);
    gl.uniform1f(
      gl.getUniformLocation(program, 'reflectionPlate'),
      options.appearanceLayer === 'reflection' ? 1 : 0,
    );
    gl.uniform1f(
      gl.getUniformLocation(program, 'lightPlate'),
      options.appearanceLayer === 'light' ? 1 : 0,
    );
    gl.uniform1f(
      gl.getUniformLocation(program, 'independentBackground'),
      options.backgroundOnly && options.variant === 'appearance' ? 1 : 0,
    );
  } catch (error) {
    dispose();
    throw error;
  }
  const uniform = (name: string) => gl.getUniformLocation(program, name);
  const timeUniform = uniform('time'),
    blinkUniform = uniform('blink');
  const resize = () => {
    const rect = canvas.getBoundingClientRect();
    const width = Math.max(1, rect.width || canvas.width),
      height = options.landscape
        ? Math.max(1, rect.height || canvas.height)
        : width *
          (options.characterOnly && options.momentFrame
            ? options.momentFrame.canvas[1] / options.momentFrame.canvas[0]
            : 1.5);
    const momentFrame = options.characterOnly ? options.momentFrame : undefined;
    const reference = momentReferenceSize(width, height, momentFrame);
    const plate = options.characterPlate || options.appearanceLayer;
    const layout =
      plate || (options.backgroundOnly && options.variant === 'appearance')
        ? { view: [0, 0, 1, 1], heroBox: [0, 0, 1, 1] }
        : mirrorSeaLayout(
            reference.width,
            reference.height,
            !!options.landscape,
            !!options.polished,
            options.variant === 'appearance',
          );
    const view = expandMomentView(layout.view, momentFrame);
    const native = Math.max(
      layerDensity(background, width / view[2], height / view[3]),
      layerDensity(
        hero,
        (width * layout.heroBox[2]) / view[2],
        (height * layout.heroBox[3]) / view[3],
      ),
    );
    const density = options.playback?.highest
      ? displayDensity(width, height, native, limits)
      : options.exportSize
        ? 1
        : Math.min(
            window.devicePixelRatio || 1,
            (options.landscape
              ? 3840
              : momentFrame
                ? (2560 * momentFrame.canvas[0]) / momentFrame.originalRegion.width
                : 2560) / width,
          );
    canvas.width = Math.round(width * density);
    canvas.height = Math.round(height * density);
    const sampleCap =
      2048 * (momentFrame ? momentFrame.canvas[0] / momentFrame.originalRegion.width : 1);
    const sampling = options.playback?.highest
      ? displayDensity(canvas.width, canvas.height, native / density, limits, 2)
      : options.polished && !options.exportSize
        ? Math.min(2, sampleCap / canvas.width)
        : 1;
    layer.width = Math.round(canvas.width * sampling);
    layer.height = Math.round(canvas.height * sampling);
    gl.viewport(0, 0, layer.width, layer.height);

    gl.uniform4fv(uniform('view'), view);
    gl.uniform4fv(uniform('heroBox'), layout.heroBox);
    materials?.setResolution(
      (layer.width * layout.heroBox[2]) / view[2],
      (layer.height * layout.heroBox[3]) / view[3],
    );
    cadence.reset();
    if (frozenTime !== undefined || activity.hidden || options.paused?.()) {
      paint(frozenTime ?? paintedTime);
    }
  };
  function frame(at: number) {
    if (stopped || options.signal?.aborted || activity.hidden) return;
    if (!options.paused?.()) {
      time += Math.min(Math.max(0, at - last), 100) / 1000;
      if (cadence.due(at)) paint(time);
    }
    last = at;
    if (!activity.hidden) raf = requestAnimationFrame(frame);
  }
  // A resize clears the canvas even when playback has no scheduled frame.
  function paint(t: number) {
    if (materials) {
      gl!.activeTexture(gl!.TEXTURE1);
      uploadMaterialPlate(gl!, textures[1], materials.draw(t));
    }
    gl!.uniform1f(timeUniform, t);
    gl!.uniform1f(blinkUniform, options.blink ?? blinkAt(t, 'mirrorsea'));
    gl!.drawArrays(gl!.TRIANGLES, 0, 6);
    paintedTime = t;
    context!.clearRect(0, 0, canvas.width, canvas.height);
    context!.imageSmoothingQuality = 'high';
    context!.drawImage(layer, 0, 0, canvas.width, canvas.height);
    canvas.dataset.ready = 'true';
    canvas.dataset.time = t.toFixed(3);
    canvas.dataset.blink = (options.blink ?? blinkAt(t, 'mirrorsea')).toFixed(3);
  }
  function visibility() {
    cancelAnimationFrame(raf);
    if (!activity.hidden && !stopped && frozenTime === undefined) {
      last = performance.now();
      cadence.reset();
      raf = requestAnimationFrame(frame);
    }
  }
  observer.observe(canvas);
  activity.listen(visibility);
  layer.addEventListener('webglcontextlost', lost);
  options.signal?.addEventListener('abort', dispose, { once: true });
  resize();
  if (frozenTime === undefined && !activity.hidden) frame(last);
  return dispose;
}
