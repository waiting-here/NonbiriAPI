import { createTextureUpload } from '../art-texture';

export type Device = ReturnType<typeof device>;
export type Program = ReturnType<Device['program']>;
export type Mesh = ReturnType<Device['mesh']>;

function required<T>(resource: T | null) {
  if (resource === null) throw new Error('renderer-unavailable');
  return resource;
}

/** The canvas is owned by React. Retire our objects without losing a context
 * the next dark/light variant can still use. */
export function device(canvas: HTMLCanvasElement, preserve: boolean) {
  const gl = required(
    canvas.getContext('webgl', {
      alpha: true,
      antialias: false,
      premultipliedAlpha: true,
      preserveDrawingBuffer: preserve,
      depth: false,
      stencil: false,
    }),
  );
  if (gl.isContextLost()) throw new Error('renderer-unavailable');
  const upload = createTextureUpload(gl);
  const pending: Array<() => void> = [];
  const enabled: number[] = [];
  const clearAttributes = () => {
    for (const index of enabled) gl.disableVertexAttribArray(index);
    enabled.length = 0;
  };
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  gl.clearColor(0, 0, 0, 0);

  function program(vertex: string, fragment: string) {
    const output = required(gl.createProgram());
    pending.push(() => gl.deleteProgram(output));
    for (const [kind, source] of [
      [gl.VERTEX_SHADER, vertex],
      [gl.FRAGMENT_SHADER, fragment],
    ] as const) {
      const shader = required(gl.createShader(kind));
      try {
        gl.shaderSource(shader, source);
        gl.compileShader(shader);
        if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS))
          throw new Error(gl.getShaderInfoLog(shader) ?? 'shader-unavailable');
        gl.attachShader(output, shader);
      } finally {
        gl.deleteShader(shader);
      }
    }
    gl.linkProgram(output);
    if (!gl.getProgramParameter(output, gl.LINK_STATUS))
      throw new Error(gl.getProgramInfoLog(output) ?? 'shader-unavailable');
    const uniforms = new Map<string, WebGLUniformLocation | null>();
    const attrs = new Map<string, number>();
    return {
      use() {
        gl.useProgram(output);
      },
      at(name: string) {
        if (!uniforms.has(name)) uniforms.set(name, gl.getUniformLocation(output, name));
        return uniforms.get(name)!;
      },
      bind(buffer: WebGLBuffer, layout: [string, number][]) {
        clearAttributes();
        gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
        const bytes = layout.reduce((sum, [, size]) => sum + size * 4, 0);
        let offset = 0;
        for (const [name, size] of layout) {
          if (!attrs.has(name)) attrs.set(name, gl.getAttribLocation(output, name));
          const index = attrs.get(name)!;
          if (index >= 0) {
            enabled.push(index);
            gl.enableVertexAttribArray(index);
            gl.vertexAttribPointer(index, size, gl.FLOAT, false, bytes, offset);
          }
          offset += size * 4;
        }
      },
    };
  }

  function buffer(target: number, data: Uint16Array | Float32Array, dynamic = false) {
    const handle = required(gl.createBuffer());
    pending.push(() => gl.deleteBuffer(handle));
    gl.bindBuffer(target, handle);
    gl.bufferData(target, data, dynamic ? gl.DYNAMIC_DRAW : gl.STATIC_DRAW);
    return handle;
  }
  function mesh(
    { vertices, indices }: { vertices: Float32Array; indices: Uint16Array },
    dynamic = false,
  ) {
    const vbo = buffer(gl.ARRAY_BUFFER, vertices, dynamic);
    const ibo = buffer(gl.ELEMENT_ARRAY_BUFFER, indices);
    return {
      vbo,
      draw(count = indices.length) {
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
        gl.drawElements(gl.TRIANGLES, count, gl.UNSIGNED_SHORT, 0);
      },
    };
  }
  function texture(image: HTMLImageElement | HTMLCanvasElement) {
    const handle = required(gl.createTexture());
    pending.push(() => gl.deleteTexture(handle));
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, handle);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    if (image instanceof HTMLCanvasElement)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
    else upload(image);
    if (gl.getError() !== gl.NO_ERROR) throw new Error('texture-unavailable');
    return (slot = 0) => {
      gl.activeTexture(gl.TEXTURE0 + slot);
      gl.bindTexture(gl.TEXTURE_2D, handle);
    };
  }

  return {
    gl,
    program,
    mesh,
    texture,
    dispose() {
      clearAttributes();
      gl.useProgram(null);
      for (const release of pending) release();
      pending.length = 0;
    },
  };
}
