import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createSweetScene } from './scene';
import { createSweetEnvironment } from './environment';

vi.mock('./environment', () => ({
  createSweetEnvironment: vi.fn(() => ({ paint: vi.fn(), dispose: vi.fn() })),
}));

let imageMode: 'load' | 'pending' | 'fail-half';
let images: MockImage[];
let textureLimit: number;
let imageSize: [number, number];
class MockImage {
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  naturalWidth = imageSize[0];
  naturalHeight = imageSize[1];
  url = '';
  requested = '';
  constructor() {
    images.push(this);
  }
  set src(value: string) {
    this.url = value;
    if (!value) return;
    this.requested = value;
    queueMicrotask(() => {
      if (imageMode === 'load') this.onload?.();
      else if (imageMode === 'fail-half' && value.endsWith('/half.webp')) this.onerror?.();
    });
  }
  get src() {
    return this.url;
  }
}

let gl: WebGLRenderingContext;
let uploads: { source?: string; width?: number; height?: number }[];
let context: CanvasRenderingContext2D;
let lose: ReturnType<typeof vi.fn>;
const cleanups: (() => void)[] = [];
beforeEach(() => {
  imageMode = 'load';
  textureLimit = 8192;
  imageSize = [2560, 3840];
  images = [];
  uploads = [];
  vi.stubGlobal('Image', MockImage);
  lose = vi.fn();
  const api: Record<string, unknown> = { getExtension: vi.fn(() => ({ loseContext: lose })) };
  [
    'VERTEX_SHADER',
    'FRAGMENT_SHADER',
    'COMPILE_STATUS',
    'LINK_STATUS',
    'ARRAY_BUFFER',
    'ELEMENT_ARRAY_BUFFER',
    'UNSIGNED_SHORT',
    'COLOR_BUFFER_BIT',
    'STATIC_DRAW',
    'FLOAT',
    'TEXTURE0',
    'TEXTURE4',
    'TEXTURE_2D',
    'TEXTURE_MIN_FILTER',
    'TEXTURE_MAG_FILTER',
    'LINEAR',
    'TEXTURE_WRAP_S',
    'TEXTURE_WRAP_T',
    'CLAMP_TO_EDGE',
    'RGBA',
    'UNSIGNED_BYTE',
    'UNPACK_ALIGNMENT',
    'UNPACK_PREMULTIPLY_ALPHA_WEBGL',
    'BLEND',
    'ONE',
    'ONE_MINUS_SRC_ALPHA',
    'LUMINANCE',
    'TRIANGLES',
  ].forEach((name, i) => {
    api[name] = i + 1;
  });
  ['createProgram', 'createBuffer', 'createShader', 'createTexture', 'getUniformLocation'].forEach(
    (name) => {
      api[name] = vi.fn(() => ({}));
    },
  );
  [
    'shaderSource',
    'compileShader',
    'attachShader',
    'linkProgram',
    'useProgram',
    'bindBuffer',
    'bufferData',
    'enableVertexAttribArray',
    'vertexAttribPointer',
    'activeTexture',
    'bindTexture',
    'texParameteri',
    'uniform1i',
    'uniform4f',
    'uniform2f',
    'uniform1f',
    'pixelStorei',
    'viewport',
    'drawElements',
    'clear',
    'enable',
    'blendFunc',
    'deleteTexture',
    'deleteShader',
    'deleteBuffer',
    'deleteProgram',
  ].forEach((name) => {
    api[name] = vi.fn();
  });
  api.getParameter = vi.fn(() => textureLimit);
  api.getShaderParameter = vi.fn(() => true);
  api.getProgramParameter = vi.fn(() => true);
  api.getAttribLocation = vi.fn(() => 0);
  api.texImage2D = vi.fn((...args: unknown[]) => {
    const source = args[5];
    if (source instanceof MockImage) uploads.push({ source: source.requested });
    else if (source instanceof HTMLCanvasElement)
      uploads.push({ width: source.width, height: source.height });
    else uploads.push({ width: Number(args[3]), height: Number(args[4]) });
  });
  gl = api as unknown as WebGLRenderingContext;
  context = { drawImage: vi.fn(), clearRect: vi.fn() } as unknown as CanvasRenderingContext2D;
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
    this: HTMLCanvasElement,
    type: string,
  ) {
    if (type === 'webgl') {
      return gl;
    }
    return context;
  } as typeof HTMLCanvasElement.prototype.getContext);
});
afterEach(() => {
  cleanups.splice(0).forEach((dispose) => dispose());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('fits the wide portrait to the device texture limit without stretching it', async () => {
  textureLimit = 4096;
  imageSize = [4480, 3840];
  const scene = await createSweetScene(document.createElement('canvas'), 's-chatgpt', {
    characterOnly: true,
    highResolution: true,
  });
  cleanups.push(scene.dispose);
  expect(uploads[0]).toEqual({ width: 4096, height: 3511 });
});

it('uploads independent material plates and a cropped eye atlas, then releases every allocation', async () => {
  const canvas = document.createElement('canvas');
  const scene = await createSweetScene(canvas, 's-chatgpt', {
    characterOnly: true,
    highResolution: true,
  });
  cleanups.push(scene.dispose);
  expect(images.slice(0, 3).map((image) => image.requested)).toEqual(
    ['hero', 'half', 'closed'].map((name) => `/assets/gacha/hires/motion/s-chatgpt/${name}.webp`),
  );
  const plates = images.slice(3);
  expect(plates.length).toBeGreaterThan(1);
  expect(plates.every((image) => image.requested.includes('/hires/motion/s-chatgpt/parts/'))).toBe(
    true,
  );
  expect(uploads).toHaveLength(4 + plates.length);
  expect(uploads[0].source).toContain('/hero.webp');
  expect(uploads[1]).toEqual({ width: 900, height: 1800 });
  expect(images.slice(1).every((image) => image.src === '')).toBe(true);
  scene.resize();
  scene.paint(2.35, 1, true);
  expect(gl.drawElements).toHaveBeenCalledTimes(plates.length);
  expect(gl.blendFunc).toHaveBeenCalledWith(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  expect(gl.clear).toHaveBeenCalledWith(gl.COLOR_BUFFER_BIT);
  const uploadsBeforePaint = vi.mocked(gl.bufferData).mock.calls.length;
  scene.paint(4.7, 0, true);
  expect(gl.bufferData).toHaveBeenCalledTimes(uploadsBeforePaint);
  scene.dispose();
  scene.dispose();
  expect(vi.mocked(gl.deleteTexture).mock.calls.map(([value]) => value)).toEqual(
    vi.mocked(gl.createTexture).mock.results.map(({ value }) => value),
  );
  expect(gl.deleteShader).toHaveBeenCalledTimes(2);
  expect(gl.deleteProgram).toHaveBeenCalledOnce();
  expect(vi.mocked(gl.deleteBuffer).mock.calls.map(([value]) => value)).toEqual(
    vi.mocked(gl.createBuffer).mock.results.map(({ value }) => value),
  );
  expect(lose).toHaveBeenCalledOnce();
  expect(images.every((image) => image.src === '')).toBe(true);
});

it('cancels pending sibling loads when one eye state fails, leaving the outer canvas untouched', async () => {
  imageMode = 'fail-half';
  await expect(createSweetScene(document.createElement('canvas'), 's-claude')).rejects.toThrow(
    'image-unavailable',
  );
  expect(
    images
      .filter((image) => !image.requested.endsWith('/half.webp'))
      .every((image) => image.src === ''),
  ).toBe(true);
  expect(HTMLCanvasElement.prototype.getContext).not.toHaveBeenCalled();
});

it('aborts all image requests before constructing a canvas or GL context', async () => {
  imageMode = 'pending';
  const controller = new AbortController();
  const result = createSweetScene(document.createElement('canvas'), 's-claude', {
    signal: controller.signal,
  });
  controller.abort();
  await expect(result).rejects.toMatchObject({ name: 'AbortError' });
  expect(images.every((image) => image.src === '')).toBe(true);
  expect(HTMLCanvasElement.prototype.getContext).not.toHaveBeenCalled();
});

it('cleans partially compiled scenes on shader failure', async () => {
  vi.mocked(gl.getShaderParameter).mockReturnValueOnce(false);
  await expect(createSweetScene(document.createElement('canvas'), 's-claude')).rejects.toThrow(
    'shader-unavailable',
  );
  expect(gl.deleteShader).toHaveBeenCalledOnce();
  expect(gl.deleteProgram).toHaveBeenCalledOnce();
  expect(gl.deleteBuffer).toHaveBeenCalledTimes(2);
  expect(lose).toHaveBeenCalledOnce();
});

it('clears the animation and stops its owner when the WebGL context is lost', async () => {
  const canvas = document.createElement('canvas'),
    failed = vi.fn();
  const scene = await createSweetScene(canvas, 's-claude', {}, failed);
  cleanups.push(scene.dispose);
  const mock = vi.mocked(HTMLCanvasElement.prototype.getContext).mock;
  const layer = mock.contexts[
    mock.calls.findIndex((args) => args[0] === 'webgl')
  ] as HTMLCanvasElement;
  layer.dispatchEvent(new Event('webglcontextlost'));
  expect(context.clearRect).toHaveBeenCalledWith(0, 0, canvas.width, canvas.height);
  expect(failed).toHaveBeenCalledOnce();
  expect(canvas.dataset.ready).toBe('false');
  expect(canvas.style.visibility).toBe('hidden');
  expect(gl.deleteTexture).toHaveBeenCalledTimes(vi.mocked(gl.createTexture).mock.calls.length);
});

it('samples expanded eye states at translated canonical coordinates without moving the rig', async () => {
  imageSize = [3840, 4480];
  const frame = {
    mode: 'expanded-layer' as const,
    canvas: [1536, 1792] as [number, number],
    originalRegion: { x: 256, y: 256, width: 1024, height: 1536 },
    hero: 'moment/s-chatgpt/hero.webp',
    half: 'moment/s-chatgpt/half.webp',
    closed: 'moment/s-chatgpt/closed.webp',
  };
  const scene = await createSweetScene(document.createElement('canvas'), 's-chatgpt', {
    characterOnly: true,
    highResolution: true,
    momentFrame: frame,
  });
  cleanups.push(scene.dispose);
  expect(images.slice(0, 3).map((image) => image.requested)).toEqual(
    ['hero', 'half', 'closed'].map(
      (name) => '/assets/gacha/hires/moment/s-chatgpt/' + name + '.webp',
    ),
  );
  expect(
    images.slice(3).every((image) => image.requested.includes('/hires/moment/s-chatgpt/parts/')),
  ).toBe(true);
  expect(uploads[1]).toEqual({ width: 900, height: 1800 });
  expect(context.drawImage).toHaveBeenNthCalledWith(
    1,
    images[1],
    1390,
    1115,
    900,
    900,
    0,
    0,
    900,
    900,
  );
  expect(context.drawImage).toHaveBeenNthCalledWith(
    2,
    images[2],
    1390,
    1115,
    900,
    900,
    0,
    900,
    900,
    900,
  );
  expect(gl.uniform4f).toHaveBeenCalledWith(expect.anything(), 300, 190, 360, 360);
  expect(gl.uniform2f).toHaveBeenCalledWith(expect.anything(), 256, 256);
  expect(gl.uniform2f).toHaveBeenCalledWith(expect.anything(), 1536, 1792);
});

it('releases allocated graphics resources when environment setup fails', async () => {
  vi.mocked(createSweetEnvironment).mockImplementationOnce(() => {
    throw new Error('environment-unavailable');
  });
  await expect(createSweetScene(document.createElement('canvas'), 's-claude')).rejects.toThrow(
    'environment-unavailable',
  );
  expect(gl.deleteBuffer).toHaveBeenCalledTimes(2);
  expect(gl.deleteProgram).toHaveBeenCalledOnce();
  expect(lose).toHaveBeenCalledOnce();
  expect(images.every((image) => image.src === '')).toBe(true);
});

it('releases a partially allocated material mesh when its index buffer fails', async () => {
  vi.mocked(gl.createBuffer)
    .mockReturnValueOnce({} as WebGLBuffer)
    .mockReturnValueOnce({} as WebGLBuffer)
    .mockReturnValueOnce({} as WebGLBuffer)
    .mockReturnValueOnce(null as unknown as WebGLBuffer);
  await expect(
    createSweetScene(document.createElement('canvas'), 's-chatgpt', { characterOnly: true }),
  ).rejects.toThrow('renderer-unavailable');
  expect(gl.deleteBuffer).toHaveBeenCalledTimes(3);
  expect(lose).toHaveBeenCalledOnce();
  expect(images.every((image) => image.src === '')).toBe(true);
});

it('rejects incomplete expanded eye registration before requesting assets', async () => {
  await expect(
    createSweetScene(document.createElement('canvas'), 's-chatgpt', {
      characterOnly: true,
      momentFrame: {
        mode: 'expanded-layer',
        canvas: [1536, 1792],
        originalRegion: { x: 256, y: 256, width: 1024, height: 1536 },
        hero: 'moment/s-chatgpt/hero.webp',
      },
    }),
  ).rejects.toThrow('eye-registration-unavailable');
  expect(images).toHaveLength(0);
  expect(HTMLCanvasElement.prototype.getContext).not.toHaveBeenCalled();
});
