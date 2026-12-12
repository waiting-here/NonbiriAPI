import {
  artworkActivity,
  displayDensity,
  graphicsLimit,
  layerDensity,
  type ArtworkPlayback,
} from '@shared/animation/artwork-playback';
import { expandMomentView, momentReferenceSize, type MomentFrame } from '../moment-frame';
import { blinkAt, PaintCadence, eyelidProfileWidth } from '@shared/animation/illustration';
import { highResolutionArt } from '../art-resolution';
import { amberEyelids } from './eyelids';
import { amberShader, characterShader, foregroundShader } from './shader';
import { characterVertex, createRigMesh, poseAt } from './rig';
import { polishedAmberEyelids } from './polished-eyelids';
import { amberLayout } from './layout';
import { createMaterialPlates, uploadMaterialPlate } from '../romance/material-plates';

type Options = {
  polished?: boolean;
  exportSize?: boolean;
  blink?: number;
  landscape?: boolean;
  dark?: boolean;
  highResolution?: boolean;
  characterOnly?: boolean;
  momentFrame?: MomentFrame;
  backgroundOnly?: boolean;
  frozenTime?: number;
  paused?: () => boolean;
  playback?: ArtworkPlayback;
  signal?: AbortSignal;
  /** Page background: paint less often while the user types or scrolls. */
  ambient?: boolean;
  variant?: 'card' | 'cover' | 'illustration' | 'appearance';
  characterPlate?: boolean;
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

export async function renderAmber(canvas: HTMLCanvasElement, options: Options = {}) {
  const activity = artworkActivity(options.playback);
  const eyelids = options.polished ? polishedAmberEyelids : amberEyelids;
  const base = '/assets/gacha/motion/o-claude/';
  const source = (name: string) => {
    if (options.polished && (name === 'hero-original' || name === 'hero-closed')) {
      return image(
        '/assets/gacha/motion/o-claude/' + (name === 'hero-original' ? 'hero' : 'closed') + '.png',
        options.signal,
      );
    }
    const url = base + name + '.webp';
    return image(options.highResolution ? highResolutionArt(url) : url, options.signal);
  };
  const [background, hero, closed, books, boots, flags, lamps] = await Promise.all([
    options.characterOnly ? null : source(options.dark ? 'background-dark' : 'background-light'),
    source('hero-original'),
    source('hero-closed'),
    options.characterOnly ? null : source('books'),
    image(base + 'boots.webp', options.signal),
    options.characterOnly ? null : source('flags'),
    options.characterOnly ? null : source('lamps'),
  ]);
  if (options.signal?.aborted) return () => {};
  const materials =
    options.polished && !options.backgroundOnly
      ? await createMaterialPlates('o-claude', hero, options.signal)
      : undefined;
  const context = canvas.getContext('2d');
  const layer = document.createElement('canvas');
  const gl = layer.getContext('webgl', {
    alpha: !!options.characterOnly,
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
  const programs: WebGLProgram[] = [],
    buffers: WebGLBuffer[] = [];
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
    buffers.forEach((buffer) => gl.deleteBuffer(buffer));
    programs.forEach((program) => gl.deleteProgram(program));
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    materials?.dispose();
    layer.width = 0;
    layer.height = 0;
  };
  function compile(vertex: string, fragment: string) {
    const program = gl!.createProgram();
    if (!program) throw new Error('renderer-unavailable');
    programs.push(program);
    for (const [type, code] of [
      [gl!.VERTEX_SHADER, vertex],
      [gl!.FRAGMENT_SHADER, fragment],
    ] as const) {
      const shader = gl!.createShader(type);
      if (!shader) throw new Error('renderer-unavailable');
      shaders.push(shader);
      gl!.shaderSource(shader, code);
      gl!.compileShader(shader);
      if (!gl!.getShaderParameter(shader, gl!.COMPILE_STATUS))
        throw new Error('shader-unavailable: ' + gl!.getShaderInfoLog(shader));
      gl!.attachShader(program, shader);
    }
    gl!.linkProgram(program);
    if (!gl!.getProgramParameter(program, gl!.LINK_STATUS))
      throw new Error('shader-unavailable: ' + gl!.getProgramInfoLog(program));
    return program;
  }
  function makeBuffer(data: Float32Array) {
    const buffer = gl!.createBuffer();
    if (!buffer) throw new Error('renderer-unavailable');
    buffers.push(buffer);
    gl!.bindBuffer(gl!.ARRAY_BUFFER, buffer);
    gl!.bufferData(gl!.ARRAY_BUFFER, data, gl!.STATIC_DRAW);
    return buffer;
  }
  let sceneProgram: WebGLProgram, heroProgram: WebGLProgram, foregroundProgram: WebGLProgram;
  let sceneBuffer: WebGLBuffer, heroBuffer: WebGLBuffer;
  let vertexCount: number;
  try {
    sceneProgram = compile(
      'attribute vec2 a;varying vec2 uv;void main(){uv=a;gl_Position=vec4(a.x*2.-1.,1.-a.y*2.,0.,1.);}',
      amberShader,
    );
    heroProgram = compile(characterVertex, characterShader);
    foregroundProgram = compile(
      'attribute vec2 a;varying vec2 uv;void main(){uv=a;gl_Position=vec4(a.x*2.-1.,1.-a.y*2.,0.,1.);}',
      foregroundShader,
    );
    sceneBuffer = makeBuffer(new Float32Array([0, 0, 1, 0, 0, 1, 0, 1, 1, 0, 1, 1]));
    const mesh = createRigMesh();
    heroBuffer = makeBuffer(mesh);
    vertexCount = mesh.length / 10;
    for (const [i, img] of [
      background ?? hero,
      hero,
      closed,
      null,
      books,
      boots,
      flags,
      lamps,
    ].entries()) {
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
      else if (i === 3)
        gl.texImage2D(
          gl.TEXTURE_2D,
          0,
          gl.RGBA,
          eyelidProfileWidth,
          4,
          0,
          gl.RGBA,
          gl.UNSIGNED_BYTE,
          new Uint8Array(eyelids.flatMap((profile) => profile.rows.flat())),
        );
      else
        gl.texImage2D(
          gl.TEXTURE_2D,
          0,
          gl.RGBA,
          1,
          1,
          0,
          gl.RGBA,
          gl.UNSIGNED_BYTE,
          new Uint8Array(4),
        );
      for (const program of programs) {
        gl.useProgram(program);
        gl.uniform1i(
          gl.getUniformLocation(
            program,
            ['scenery', 'art', 'closed', 'lids', 'books', 'boots', 'flags', 'lamps'][i],
          ),
          i,
        );
      }
    }
    for (const program of programs) {
      gl.useProgram(program);
      gl.uniform4f(gl.getUniformLocation(program, 'leftEye'), ...eyelids[0].bounds);
      gl.uniform4f(gl.getUniformLocation(program, 'rightEye'), ...eyelids[1].bounds);
      gl.uniform1f(gl.getUniformLocation(program, 'night'), options.dark ? 1 : 0);
      gl.uniform1f(gl.getUniformLocation(program, 'polish'), options.polished ? 1 : 0);
      gl.uniform1f(gl.getUniformLocation(program, 'landscape'), options.landscape ? 1 : 0);
      gl.uniform1f(gl.getUniformLocation(program, 'characterOnly'), options.characterOnly ? 1 : 0);
      gl.uniform1f(
        gl.getUniformLocation(program, 'characterPlate'),
        options.characterPlate ? 1 : 0,
      );
      gl.uniform1f(
        gl.getUniformLocation(program, 'backgroundOnly'),
        options.backgroundOnly ? 1 : 0,
      );
    }
  } catch (error) {
    dispose();
    throw error;
  }
  const timeUniform = gl.getUniformLocation(sceneProgram, 'time'),
    heroTime = gl.getUniformLocation(heroProgram, 'time'),
    blinkUniform = gl.getUniformLocation(heroProgram, 'blink'),
    bonesUniform = gl.getUniformLocation(heroProgram, 'bones');
  const sceneAttribute = gl.getAttribLocation(sceneProgram, 'a');
  const foregroundAttribute = gl.getAttribLocation(foregroundProgram, 'a');
  const foregroundTime = gl.getUniformLocation(foregroundProgram, 'time');
  const heroAttributes = ['position', 'joints', 'weights'].map((name) =>
    gl.getAttribLocation(heroProgram, name),
  );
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
    const { view, heroBox } = options.characterPlate
      ? { view: [0, 0, 1, 1], heroBox: [0, 0, 1, 1516 / 1560] }
      : amberLayout(
          reference.width,
          reference.height,
          !!options.landscape,
          !!options.polished,
          options.variant === 'appearance',
        );
    const projectedView = expandMomentView(view, momentFrame);
    const native = Math.max(
      layerDensity(background, width / projectedView[2], height / projectedView[3]),
      layerDensity(
        hero,
        (width * heroBox[2]) / projectedView[2],
        (height * heroBox[3]) / projectedView[3],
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

    materials?.setResolution(
      (layer.width * heroBox[2]) / projectedView[2],
      (layer.height * heroBox[3]) / projectedView[3],
    );
    for (const program of programs) {
      gl.useProgram(program);
      gl.uniform4fv(gl.getUniformLocation(program, 'view'), projectedView);
      gl.uniform4fv(gl.getUniformLocation(program, 'heroBox'), heroBox);
      gl.uniform1f(gl.getUniformLocation(program, 'aspect'), width / height);
    }
    cadence.reset();
    if (options.frozenTime !== undefined || activity.hidden || options.paused?.()) {
      paint(options.frozenTime ?? paintedTime);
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
    heroAttributes.forEach((attribute) => gl!.disableVertexAttribArray(attribute));
    gl!.useProgram(sceneProgram);
    gl!.bindBuffer(gl!.ARRAY_BUFFER, sceneBuffer);
    gl!.enableVertexAttribArray(sceneAttribute);
    gl!.vertexAttribPointer(sceneAttribute, 2, gl!.FLOAT, false, 0, 0);
    gl!.disable(gl!.BLEND);
    gl!.uniform1f(timeUniform, t);
    gl!.drawArrays(gl!.TRIANGLES, 0, 6);
    gl!.disableVertexAttribArray(sceneAttribute);
    gl!.useProgram(heroProgram);
    gl!.bindBuffer(gl!.ARRAY_BUFFER, heroBuffer);
    for (const [i, attribute] of heroAttributes.entries()) {
      gl!.enableVertexAttribArray(attribute);
      gl!.vertexAttribPointer(attribute, i === 0 ? 2 : 4, gl!.FLOAT, false, 40, [0, 8, 24][i]);
    }
    gl!.uniform1f(heroTime, t);
    gl!.uniform1f(blinkUniform, options.blink ?? blinkAt(t, 'amber'));
    gl!.uniformMatrix3fv(bonesUniform, false, poseAt(t, !!materials));
    gl!.enable(gl!.BLEND);
    gl!.blendFuncSeparate(gl!.SRC_ALPHA, gl!.ONE_MINUS_SRC_ALPHA, gl!.ONE, gl!.ONE_MINUS_SRC_ALPHA);
    if (!options.backgroundOnly) gl!.drawArrays(gl!.TRIANGLES, 0, vertexCount);
    if (!options.characterOnly) {
      heroAttributes.forEach((attribute) => gl!.disableVertexAttribArray(attribute));
      gl!.useProgram(foregroundProgram);
      gl!.bindBuffer(gl!.ARRAY_BUFFER, sceneBuffer);
      gl!.enableVertexAttribArray(foregroundAttribute);
      gl!.vertexAttribPointer(foregroundAttribute, 2, gl!.FLOAT, false, 0, 0);
      gl!.uniform1f(foregroundTime, t);
      gl!.drawArrays(gl!.TRIANGLES, 0, 6);
      gl!.disableVertexAttribArray(foregroundAttribute);
    }
    paintedTime = t;
    context!.clearRect(0, 0, canvas.width, canvas.height);
    context!.imageSmoothingQuality = 'high';
    context!.drawImage(layer, 0, 0, canvas.width, canvas.height);
    canvas.dataset.ready = 'true';
    canvas.dataset.time = t.toFixed(3);
    canvas.dataset.blink = (options.blink ?? blinkAt(t, 'amber')).toFixed(3);
  }
  function visibility() {
    cancelAnimationFrame(raf);
    if (!activity.hidden && !stopped && options.frozenTime === undefined) {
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
  if (options.frozenTime === undefined && !activity.hidden) frame(last);
  return dispose;
}
